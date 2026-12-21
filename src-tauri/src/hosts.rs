// hosts 模块：解析 ~/.config/vm-cli/hosts.yaml（兼容 vm-cli 配置格式）
use serde::Deserialize;
use std::collections::BTreeMap;

#[derive(Deserialize, Debug, Clone)]
pub struct HostYaml {
    pub arch: String,
    pub ssh: String,
    /// 模板存放根目录；建机/模板页会用
    #[allow(dead_code)]
    pub base_dir: String,
    pub network: String,
    pub graphics: String,
}

#[derive(Debug, Clone)]
pub struct Host {
    pub id: String,
    /// 架构分池 amd64/arm64；建机表单与宿主机卡片用
    #[allow(dead_code)]
    pub arch: String,
    pub ssh_user: String,
    pub ssh_host: String,
    /// 桥接/NAT/macvtap；SSH 跳板逻辑用
    #[allow(dead_code)]
    pub network: String,
    /// SPICE/VNC；图形控制台用
    #[allow(dead_code)]
    pub graphics: String,
}

/// hosts.yaml 顶层结构：default_* 标量 + 数字键 host 表
#[derive(Deserialize)]
struct HostsFile {
    #[serde(flatten)]
    hosts: BTreeMap<String, serde_yaml::Value>,
}

pub fn load() -> Result<Vec<Host>, String> {
    let path = dirs_home().join(".config/vm-cli/hosts.yaml");
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("读 {}: {}", path.display(), e))?;
    let file: HostsFile = serde_yaml::from_str(&raw).map_err(|e| format!("解析 hosts.yaml: {}", e))?;

    let mut out = Vec::new();
    for (id, val) in file.hosts {
        // 跳过 default_* 标量键
        let Ok(h) = serde_yaml::from_value::<HostYaml>(val.clone()) else { continue };
        let (user, host) = match h.ssh.split_once('@') {
            Some((u, h)) => (u.to_string(), h.to_string()),
            None => ("root".to_string(), h.ssh.clone()),
        };
        out.push(Host { id, arch: h.arch, ssh_user: user, ssh_host: host, network: h.network, graphics: h.graphics });
    }
    Ok(out)
}

fn dirs_home() -> std::path::PathBuf {
    std::env::var("HOME").map(std::path::PathBuf::from).unwrap_or_else(|_| std::path::PathBuf::from("/"))
}
