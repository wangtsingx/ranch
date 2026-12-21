// lister 模块：russh SSH 到各宿主机跑 virsh list --all，聚合全部 VM
use crate::hosts::Host;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tokio::sync::Mutex;

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Vm {
    pub name: String,
    pub state: String,
    pub host: String,
    pub ip: Option<String>,
    pub managed: bool,
    pub vcpus: u32,
    #[serde(rename = "memGib")]
    pub mem_gib: u32,
    #[serde(rename = "diskGib")]
    pub disk_gib: u32,
}

/// virsh list --all 的一行：Id | Name | State
#[derive(Deserialize)]
struct VirshRow {
    #[serde(rename = "Id")]
    _id: String,
    #[serde(rename = "Name")]
    name: String,
    #[serde(rename = "State")]
    state: String,
}

/// 进程级 SSH 连接池：host_key → 已认证连接
static POOL: std::sync::LazyLock<Arc<Mutex<std::collections::HashMap<String, crate::ssh::SshSession>>>> =
    std::sync::LazyLock::new(|| Arc::new(Mutex::new(std::collections::HashMap::new())));

fn pool() -> Arc<Mutex<std::collections::HashMap<String, crate::ssh::SshSession>>> {
    POOL.clone()
}

async fn session_for(host: &Host) -> Result<crate::ssh::SshSession, String> {
    let key = format!("{}@{}", host.ssh_user, host.ssh_host);
    let pool = pool().clone();
    let mut pool = pool.lock().await;
    if let Some(s) = pool.get(&key) {
        if s.is_alive().await {
            return Ok(s.clone());
        }
    }
    let s = crate::ssh::SshSession::connect(&host.ssh_user, &host.ssh_host).await?;
    pool.insert(key, s.clone());
    Ok(s)
}

/// 拉一台宿主机的 VM 列表。virsh list --table 输出解析成 Vm。
/// 资源字段（vcpus/mem/disk）virsh list 不给，需要 dominfo——原型阶段先批量跑。
pub async fn list_on_host(host: &Host) -> Result<Vec<Vm>, String> {
    let s = session_for(host).await?;
    let out = s.run("virsh list --all").await?;

    let mut vms = Vec::new();
    // 跳过表头两行（标题 + 分隔线）
    for line in out.lines().skip(2) {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.len() < 3 { continue; }
        // Id Name State...（State 可能含空格，如 "shut off"）
        let state = fields[2..].join(" ");
        let name = fields[1].to_string();

        // dominfo 拿 vcpu/内存；disk 用 vol-list 太重，先记 0（前端显示为空）
        let info = s.run(&format!("virsh dominfo {}", shell_quote(&name))).await.unwrap_or_default();
        let vcpus = info.lines().find_map(|l| {
            l.strip_prefix("CPU(s):").map(|v| v.trim().parse().unwrap_or(0))
        }).unwrap_or(0);
        let mem_kib: u32 = info.lines().find_map(|l| {
            l.strip_prefix("Max memory:").and_then(|v| v.trim().split_whitespace().next())
                .and_then(|v| v.parse().ok())
        }).unwrap_or(0);
        // 前缀 tpl- 开头 = 模板机，不算 managed
        let managed = !name.starts_with("tpl-") && !name.starts_with("vms-");

        vms.push(Vm {
            name,
            state,
            host: host.id.clone(),
            ip: None,
            managed,
            vcpus,
            mem_gib: mem_kib / 1024 / 1024,
            disk_gib: 0,
        });
    }
    Ok(vms)
}

/// 只拉第一台宿主机（全量并发太慢，切换宿主机时前端带 host 参数单独拉）。
/// 单台失败返回 errs 给前端 toast。
pub async fn list_all(hosts: &[Host]) -> (Vec<Vm>, Vec<String>) {
    let Some(h) = hosts.first() else { return (vec![], vec!["hosts.yaml 无宿主机".into()]) };
    match list_on_host(h).await {
        Ok(vms) => (vms, vec![]),
        Err(e) => (vec![], vec![format!("{}: {}", h.id, e)]),
    }
}

fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', r"'\''"))
}
