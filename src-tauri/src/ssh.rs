// ssh 模块：russh 连接池 + 命令执行（复用 ~/.ssh 密钥认证）
// API 对齐 russh 0.45：authenticate_publickey(user, Arc<KeyPair>)，check_server_key(&key::PublicKey)
use russh::client::{self, Handle};
use russh::keys::decode_secret_key;
use russh::ChannelMsg;
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Clone)]
pub struct SshSession {
    handle: Arc<tokio::sync::Mutex<Handle<ClientHandler>>>,
}

impl SshSession {
    pub async fn connect(user: &str, host: &str) -> Result<Self, String> {
        let config = Arc::new(client::Config::default());
        let addr = (host, 22);
        let mut handle = client::connect(config, addr, ClientHandler)
            .await
            .map_err(|e| format!("连接 {host}: {e}"))?;

        // 用 ~/.ssh/id_ed25519 / id_rsa 认证（无口令密钥；口令密钥后续加 agent 支持）
        let key_path = find_key()?;
        let secret = std::fs::read_to_string(&key_path)
            .map_err(|e| format!("读 {}: {}", key_path.display(), e))?;
        let key = decode_secret_key(&secret, None).map_err(|e| format!("解析密钥: {e}"))?;
        let auth = handle
            .authenticate_publickey(user, Arc::new(key))
            .await
            .map_err(|e| format!("认证请求失败: {e}"))?;
        if !auth {
            return Err(format!("{user}@{host}: 公钥认证失败（检查 ~/.ssh 密钥与 authorized_keys）"));
        }
        Ok(Self { handle: Arc::new(tokio::sync::Mutex::new(handle)) })
    }

    /// 执行命令，返回 stdout+stderr 合并文本
    pub async fn run(&self, cmd: &str) -> Result<String, String> {
        let handle = self.handle.lock().await;
        let mut channel = handle
            .channel_open_session()
            .await
            .map_err(|e| format!("开通道: {e}"))?;
        channel.exec(true, cmd).await.map_err(|e| format!("exec: {e}"))?;

        // 修：Eof 只表示对端写关闭，之后仍有排队的 Data——继续收直到通道关闭（None）。
        // 之前 Eof 立即 break，大输出（199 2781/40KB、166）尾部丢失，dominfo 字段错位成空值
        let mut out = Vec::new();
        loop {
            match channel.wait().await {
                Some(ChannelMsg::Data { ref data }) => out.extend_from_slice(data),
                Some(ChannelMsg::ExitStatus { .. }) => {}
                Some(ChannelMsg::Eof) => {} // 标记而已，不退出
                None => break,              // 通道真正关闭 = 数据收完
                _ => {}
            }
        }
        Ok(String::from_utf8_lossy(&out).into_owned())
    }

    /// 连接存活探测（失败让上层重连）
    pub async fn is_alive(&self) -> bool {
        self.run("true").await.is_ok()
    }

    /// 开 PTY + shell 通道（终端会话用）
    pub async fn open_pty(&self, cols: u16, rows: u16) -> Result<PtyChannel, String> {
        let handle = self.handle.lock().await;
        let channel = handle
            .channel_open_session()
            .await
            .map_err(|e| format!("开通道: {e}"))?;
        channel
            .request_pty(true, "xterm-256color", cols as u32, rows as u32, 0, 0, &[])
            .await
            .map_err(|e| format!("request_pty: {e}"))?;
        channel
            .request_shell(true)
            .await
            .map_err(|e| format!("request_shell: {e}"))?;
        Ok(PtyChannel { channel })
    }
}

/// PTY 通道：直接持 Channel（wait 读 Data + data 写 + window_change resize）
pub struct PtyChannel {
    channel: russh::Channel<russh::client::Msg>,
}

impl PtyChannel {
    /// 异步读一批 PTY 数据（None = EOF）
    pub async fn read(&mut self) -> Result<Option<Vec<u8>>, String> {
        Ok(match self.channel.wait().await {
            Some(ChannelMsg::Data { ref data }) => Some(data.to_vec()),
            Some(ChannelMsg::Eof) | None => None,
            _ => Some(vec![]),
        })
    }

    pub async fn write_all(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.channel.data(bytes).await.map_err(|e| format!("pty write: {e}"))
    }

    pub async fn resize(&mut self, cols: u32, rows: u32) -> Result<(), String> {
        self.channel
            .window_change(cols, rows, 0, 0)
            .await
            .map_err(|e| format!("window-change: {e}"))
    }
}

fn find_key() -> Result<PathBuf, String> {
    let home = std::env::var("HOME").map_err(|_| "无 HOME")?;
    for name in ["id_ed25519", "id_rsa", "id_ecdsa"] {
        let p = PathBuf::from(&home).join(".ssh").join(name);
        if p.exists() {
            return Ok(p);
        }
    }
    Err("~/.ssh 下无可用私钥（id_ed25519/id_rsa/id_ecdsa）".into())
}

struct ClientHandler;

// russh 0.45 的 Handler 是 #[async_trait] trait，impl 侧也要挂宏
#[async_trait::async_trait]
impl client::Handler for ClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &russh::keys::key::PublicKey,
    ) -> Result<bool, Self::Error> {
        // ponytail: 不做 known_hosts 校验（内网测试机），生产前补 StrictHostKeyChecking
        Ok(true)
    }
}
