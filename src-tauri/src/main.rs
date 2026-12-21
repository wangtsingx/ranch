// Ranch Tauri 后端（Rust 重写，抛弃 Go）
//
// 模块划分（对应原 vm-cli 的 go/internal/*，全部用 Rust 重写）：
// - hosts:  宿主机定义（~/.config/vm-cli/hosts.yaml），ssh/label/arch/net
// - ssh:    russh 连接池 + 命令执行（~/.ssh 密钥认证）
// - lister: virsh list --all 经 SSH 拉取，聚合多宿主机
// - term:   libghostty-vt FFI + russh PTY → render-state 快照推前端
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod hosts;
mod lister;
mod ssh;
mod term;

use lister::Vm;
use serde::Serialize;

#[derive(Serialize)]
pub struct ListResult {
    vms: Vec<Vm>,
    errors: Vec<String>,
}

/// 真实实现：读 hosts.yaml，SSH 到宿主机 virsh list 聚合。
#[tauri::command]
async fn list() -> Result<ListResult, String> {
    let hs = hosts::load()?;
    let (vms, errors) = lister::list_all(&hs).await;
    Ok(ListResult { vms, errors })
}

/// 打开终端会话：VM 名 → 宿主机 SSH PTY → libghostty-vt 管线
#[tauri::command]
async fn term_open(
    app: tauri::AppHandle,
    id: String,
    vm: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    use std::sync::{Arc, Mutex};
    static POOL: std::sync::LazyLock<Arc<Mutex<std::collections::HashMap<String, ssh::SshSession>>>> =
        std::sync::LazyLock::new(|| Arc::new(Mutex::new(std::collections::HashMap::new())));

    // vm 名 → 找它所在宿主机（从 hosts.yaml 顺序试，virsh domstate 确认）
    let hs = hosts::load()?;
    let mut found = None;
    for h in &hs {
        if let Ok(s) = ssh::SshSession::connect(&h.ssh_user, &h.ssh_host).await {
            let state = s.run(&format!("virsh domstate {}", vm)).await.unwrap_or_default();
            if !state.contains("error") {
                found = Some((h.clone(), s));
                break;
            }
        }
    }
    let (h, _s) = found.ok_or_else(|| format!("找不到运行 {vm} 的宿主机"))?;

    // 专用连接（终端会话独占 PTY，不进池）
    let sess = ssh::SshSession::connect(&h.ssh_user, &h.ssh_host).await?;
    let _pty = sess.open_pty(cols, rows).await?;
    term::spawn_session(app, id, h.ssh_user, h.ssh_host, cols, rows, Arc::clone(&*POOL))
}

#[tauri::command]
fn term_key(id: String, bytes: Vec<u8>) -> Result<(), String> {
    term::send_key(&id, bytes)
}

#[tauri::command]
fn term_resize(id: String, cols: u16, rows: u16) -> Result<(), String> {
    term::send_resize(&id, cols, rows)
}

#[tauri::command]
fn term_close(id: String) -> Result<(), String> {
    term::close_session(&id)
}

fn main() {
    // BISECT-3: 去 plugin_shell（BISECT-2 确认它导致黑屏，且 Ranch 未用其功能）
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![list, term_open, term_key, term_resize, term_close])
        .run(tauri::generate_context!())
        .expect("error while running ranch");
}
