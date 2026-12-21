# Ranch

UOS 测试机农场管理桌面端（Tauri 2 + React + Rust）。

## 定位

管理**一群测试机**而非一台：多宿主机统一视图（amd64/arm64 × 桥接/NAT/macvtap）、
模板驱动流水线（pull → create → getip → SSH）、内嵌 libghostty 终端、AI 助手。

与 virt-manager 的区别：virt-manager 管一台机器，Ranch 管测试机农场。

## 技术栈

| 层 | 技术 |
|---|---|
| 前端 | React 19 + TypeScript + Vite，lucide 图标，5 套主题 |
| 桌面壳 | Tauri 2（Rust） |
| 终端 | libghostty-vt（C ABI）+ russh PTY，SSH/串口同一 VT 管线 |
| 后端逻辑 | 全 Rust 重写（宿主机定义 / virsh 列表聚合 / virt-install 创建 / 访问层） |

## 开发

```sh
pnpm install
pnpm dev          # 前端 dev server（http://localhost:5199）
cargo tauri dev   # 完整桌面应用（需 Rust 工具链）
```

## 结构

```
src/          React 前端
src-tauri/    Rust 后端（hosts/lister/creator/access/term 模块骨架见 main.rs 注释）
```

## 配置

`~/.config/ranch/hosts.yaml`：宿主机定义（继承 vm-cli 格式）。
