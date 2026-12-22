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
    // 单次 SSH exec 完成全部采集（42 台 = 44 次串行往返 4s+ → 1 次 ~0.7s）
    // 输出格式：===VM <name>\nState: ...\nCPU(s): N\nMax memory: N KiB
    // locale 二分：VM 名行用原 locale（UTF-8；LC_ALL=C 会把 awk 输出的中文变 \xff 字面文本），
    // 仅 dominfo 字段行 LANG=C（强制英文 State/CPU(s)/Max memory，避免中文 locale 全 miss）
    let script = "for n in $(virsh list --all | awk 'NR>2{print $2}'); do \
echo \"===VM $n\"; LANG=C virsh dominfo $n | grep -E '^State|^CPU|^Max memory'; done";
    let out = s.run(script).await?;
    let mut vms = Vec::new();
    let mut cur: Option<(String, String, u32, u32)> = None; // name, state, vcpus, mem_kib
    for line in out.lines() {
        if let Some(name) = line.strip_prefix("===VM ") {
            if let Some((n, st, vc, mk)) = cur.take() {
                push_vm(&mut vms, n, st, vc, mk, host);
            }
            cur = Some((name.trim().to_string(), String::new(), 0, 0));
        } else if cur.is_some() {
            let c = cur.as_mut().unwrap();
            if let Some(st) = line.strip_prefix("State:") { c.1 = st.trim().to_string(); }
            else if let Some(v) = line.strip_prefix("CPU(s):") { c.2 = v.trim().parse().unwrap_or(0); }
            else if let Some(v) = line.strip_prefix("Max memory:") {
                c.3 = v.trim().split_whitespace().next().and_then(|s| s.parse().ok()).unwrap_or(0);
            }
        }
    }
    if let Some((n, st, vc, mk)) = cur.take() {
        push_vm(&mut vms, n, st, vc, mk, host);
    }
    Ok(vms)
}

fn push_vm(vms: &mut Vec<Vm>, name: String, state: String, vcpus: u32, mem_kib: u32, host: &Host) {
    let managed = !name.starts_with("tpl-") && !name.starts_with("vms-");
    vms.push(Vm {
        name, state, host: host.id.clone(), ip: None, managed,
        vcpus, mem_gib: mem_kib / 1024 / 1024, disk_gib: 0,
    });
}

/// 并发拉全部宿主机（合并采集后单台 ~0.7s，4 台并发 ~1s）。
/// 单台失败不拖垮整体，错误进 errs 给前端提示。
pub async fn list_all(hosts: &[Host]) -> (Vec<Vm>, Vec<String>) {
    let mut tasks = tokio::task::JoinSet::new();
    for h in hosts {
        let h = h.clone();
        tasks.spawn(async move { (h.id.clone(), list_on_host(&h).await) });
    }
    let mut vms = Vec::new();
    let mut errs = Vec::new();
    while let Some(res) = tasks.join_next().await {
        match res {
            Ok((_, Ok(list))) => vms.extend(list),
            Ok((id, Err(e))) => errs.push(format!("{}: {}", id, e)),
            Err(e) => errs.push(format!("join: {}", e)),
        }
    }
    vms.sort_by(|a, b| a.host.cmp(&b.host).then(a.name.cmp(&b.name)));
    (vms, errs)
}

