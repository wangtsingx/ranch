// Ranch Tauri 后端（Rust 重写，抛弃 Go）
//
// 模块划分（对应原 vm-cli 的 go/internal/*，全部用 Rust 重写）：
// - hosts:  宿主机定义（~/.config/ranch/hosts.yaml），ssh/label/arch/net
// - lister: virsh list 经 SSH 拉取，聚合多宿主机
// - creator: virt-install 模板渲染 + 创建 + 等 IP
// - access: getip/ssh/view/console
// - term:   libghostty-vt FFI + russh PTY → render-state 快照推前端
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Vm {
    name: String,
    state: String,
    host: String,
    ip: Option<String>,
    managed: bool,
    vcpus: u32,
    mem_gib: u32,
    disk_gib: u32,
}

/// 原型阶段：返回 mock 列表，签名与前端 apiList() 对齐。
/// 真实实现：SSH 到各宿主机 virsh list --all，聚合。
#[tauri::command]
fn list() -> Vec<Vm> {
    vec![
        Vm { name: "tpl-1050e".into(), state: "shut off".into(), host: "199".into(), ip: None, managed: false, vcpus: 4, mem_gib: 8, disk_gib: 80 },
        Vm { name: "wangqing-1050a-ztgd2026092400015".into(), state: "running".into(), host: "199".into(), ip: Some("10.7.61.23".into()), managed: true, vcpus: 4, mem_gib: 8, disk_gib: 100 },
    ]
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .invoke_handler(tauri::generate_handler![list])
        .run(tauri::generate_context!())
        .expect("error while running ranch");
}
