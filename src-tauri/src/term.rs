// term 模块：libghostty-vt 终端管线（russh PTY → vt_write → render-state 快照 → 前端）
//
// 数据流：
//   russh request_pty + request_shell → ChannelStream
//   → Terminal::vt_write(bytes)（mnml-libghostty-vt 安全封装）
//   → RenderState::update(&terminal) → 脏行 Cell::graphemes 快照
//   → Tauri event "term://<sessionId>" 推给前端画格
//   前端按键 → invoke("term_write", { id, bytes }) → mpsc → channel 回写 PTY
//
// 线程模型：libghostty 句柄是裸指针（非 Send），所以 Terminal/RenderState 全部
// 关在一个专用线程（std::thread + channel），SSH 泵线程只转发字节。PTY 回写走
// mpsc 双向通道——这是绕开 !Send 的标准做法（libghostty 官方示例同款结构）。
use libghostty_vt::{CellIterator, Dirty, RenderState, RowIterator, Terminal, TerminalOptions};
use tauri::Emitter;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::mpsc::{Receiver, Sender};
use std::sync::{Arc, LazyLock, Mutex};

#[derive(Serialize, Clone)]
pub struct TermFrame {
    pub rows: Vec<RowFrame>,
    pub cursor: Option<(u16, u16)>,
    pub full: bool,
}

#[derive(Serialize, Clone)]
pub struct RowFrame {
    pub y: u16,
    pub cells: Vec<String>,
}

/// 会话控制通道（Rust 侧句柄，前端经 invoke 使用）
pub struct TermHandle {
    pub to_term: Sender<TermCmd>,
}

pub enum TermCmd {
    /// PTY 出来的字节（SSH 泵线程 → 终端线程）
    Feed(Vec<u8>),
    /// 前端按键（invoke → 终端线程 → SSH 写）
    Key(Vec<u8>),
    /// 前端 resize
    Resize(u16, u16),
    /// 关闭
    Close,
}

/// 会话注册表：session_id → 控制发送端
static SESSIONS: LazyLock<Arc<Mutex<HashMap<String, TermHandle>>>> =
    LazyLock::new(|| Arc::new(Mutex::new(HashMap::new())));

/// 启动会话：SSH PTY 泵线程 + 终端线程（libghostty 状态机独占）
pub fn spawn_session(
    app: tauri::AppHandle,
    id: String,
    user: String,
    host: String,
    cols: u16,
    rows: u16,
    ssh_pool: Arc<Mutex<HashMap<String, crate::ssh::SshSession>>>,
) -> Result<(), String> {
    // 终端线程两端
    let (cmd_tx, cmd_rx) = std::sync::mpsc::channel::<TermCmd>();

    // 注册句柄（invoke 侧用）
    SESSIONS.lock().unwrap().insert(id.clone(), TermHandle { to_term: cmd_tx.clone() });

    let sid = id.clone();
    let app2 = app.clone();
    // 终端线程：持有全部 libghostty 状态
    std::thread::spawn(move || {
        if let Err(e) = terminal_thread(sid, app2, user, host, cols, rows, ssh_pool, cmd_rx) {
            eprintln!("[term] {e}");
        }
    });
    Ok(())
}

async fn open_ssh_pty(
    user: &str,
    host: &str,
    cols: u16,
    rows: u16,
    pool: Arc<Mutex<HashMap<String, crate::ssh::SshSession>>>,
) -> Result<crate::ssh::PtyChannel, String> {
    let key = format!("{user}@{host}");
    // 池里取连接（std Mutex 临界区不跨 await：is_alive 在锁外跑）
    let sess = {
        let pool = pool.lock().unwrap();
        pool.get(&key).cloned()
    };
    let sess = match sess {
        Some(s) if s.is_alive().await => s,
        _ => {
            let s = crate::ssh::SshSession::connect(user, host).await?;
            pool.lock().unwrap().insert(key, s.clone());
            s
        }
    };
    sess.open_pty(cols, rows).await
}

fn terminal_thread(
    id: String,
    app: tauri::AppHandle,
    user: String,
    host: String,
    cols: u16,
    rows: u16,
    ssh_pool: Arc<Mutex<HashMap<String, crate::ssh::SshSession>>>,
    cmd_rx: Receiver<TermCmd>,
) -> Result<(), String> {
    // SSH 连接需要 tokio runtime——本线程自建一个
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("tokio rt: {e}"))?;

    let mut chan = rt.block_on(async {
        open_ssh_pty(&user, &host, cols, rows, ssh_pool)
            .await
            .map_err(|e| format!("SSH PTY: {e}"))
    })?;

    let mut terminal = Terminal::new(TerminalOptions { cols, rows, max_scrollback: 5000 })
        .map_err(|e| format!("ghostty terminal_new: {e}"))?;
    let mut render = RenderState::new().map_err(|e| format!("render_state_new: {e}"))?;

    loop {
        // 1. 短超时读一批 PTY → vt_write（100ms，保证键盘响应的同时持续吃输出）
        let chunk = rt.block_on(tokio::time::timeout(
            std::time::Duration::from_millis(100),
            chan.read(),
        ));
        let mut got = false;
        if let Ok(Ok(Some(bytes))) = chunk {
            if !bytes.is_empty() {
                terminal.vt_write(&bytes).map_err(|e| format!("vt_write: {e}"))?;
                got = true;
            }
        }
        // 2. 快照推帧（有新数据或被命令唤醒才推）
        if got {
            push_frame(&id, &app, &mut render, &mut terminal)?;
        }
        // 3. 控制命令（非阻塞收一次，按键立即生效）
        while let Ok(cmd) = cmd_rx.try_recv() {
            match cmd {
                TermCmd::Feed(bytes) => {
                    terminal.vt_write(&bytes).map_err(|e| format!("vt_write: {e}"))?;
                    got = true;
                }
                TermCmd::Key(bytes) => {
                    let _ = rt.block_on(chan.write_all(&bytes));
                }
                TermCmd::Resize(c, r) => {
                    terminal.resize(c, r, 8, 16).map_err(|e| format!("resize: {e}"))?;
                    let _ = rt.block_on(chan.resize(c as u32, r as u32));
                }
                TermCmd::Close => {
                    SESSIONS.lock().unwrap().remove(&id);
                    return Ok(());
                }
            }
        }
        if got {
            push_frame(&id, &app, &mut render, &mut terminal)?;
        }
    }
    SESSIONS.lock().unwrap().remove(&id);
    Ok(())
}

fn push_frame(
    id: &str,
    app: &tauri::AppHandle,
    render: &mut RenderState,
    terminal: &mut Terminal<'static, 'static>,
) -> Result<(), String> {
    let snapshot = render.update(terminal).map_err(|e| format!("render update: {e}"))?;
    let dirty = snapshot.dirty().map_err(|e| format!("dirty: {e}"))?;
    if dirty == Dirty::Clean {
        return Ok(());
    }
    let cursor = snapshot.cursor_viewport().ok().flatten();

    let (mut rows_h, mut cells_h) = (
        RowIterator::new().map_err(|e| format!("row_iter: {e}"))?,
        CellIterator::new().map_err(|e| format!("cell_iter: {e}"))?,
    );
    let mut row_iter = rows_h.update(&snapshot).map_err(|e| format!("row update: {e}"))?;
    let mut rows = Vec::new();
    let mut y: u16 = 0;
    while let Some(row) = row_iter.next() {
        if dirty == Dirty::Partial && !row.dirty().unwrap_or(true) {
            y += 1;
            continue;
        }
        let mut cell_iter = cells_h.update(&row).map_err(|e| format!("cell update: {e}"))?;
        let mut cells = Vec::new();
        while let Some(cell) = cell_iter.next() {
            let text = match cell.graphemes() {
                Ok(g) if !g.is_empty() => g.into_iter().collect::<String>(),
                _ => " ".to_string(),
            };
            cells.push(text);
        }
        rows.push(RowFrame { y, cells });
        let _ = row.set_dirty(false);
        y += 1;
    }

    let frame = TermFrame { rows, cursor: cursor.map(|c| (c.x, c.y)), full: dirty == Dirty::Full };
    app.emit(&format!("term://{id}"), &frame).map_err(|e| format!("emit: {e}"))?;
    Ok(())
}

/// invoke 入口：写按键
pub fn send_key(id: &str, bytes: Vec<u8>) -> Result<(), String> {
    let map = SESSIONS.lock().unwrap();
    let h = map.get(id).ok_or("会话不存在")?;
    h.to_term.send(TermCmd::Key(bytes)).map_err(|e| format!("会话已关闭: {e}"))
}

/// invoke 入口：resize
pub fn send_resize(id: &str, cols: u16, rows: u16) -> Result<(), String> {
    let map = SESSIONS.lock().unwrap();
    let h = map.get(id).ok_or("会话不存在")?;
    h.to_term.send(TermCmd::Resize(cols, rows)).map_err(|e| format!("会话已关闭: {e}"))
}

/// invoke 入口：关闭会话
pub fn close_session(id: &str) -> Result<(), String> {
    let map = SESSIONS.lock().unwrap();
    if let Some(h) = map.get(id) {
        let _ = h.to_term.send(TermCmd::Close);
    }
    Ok(())
}
