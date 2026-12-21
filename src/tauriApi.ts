// Tauri invoke 封装：桌面壳内走 Rust 后端，浏览器（pnpm dev）自动降级 mock。
// @tauri-apps/api 静态导入：模块在浏览器 dev 也可加载（invoke 调用才需要 Tauri 运行时）
import { invoke } from "@tauri-apps/api/core"
import type { VM } from "./data"

export const isTauri = "__TAURI_INTERNALS__" in window

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

// mock 数据只在浏览器 dev 时用；桌面壳内走真实后端
const mockVms: VM[] = [
  { name: "tpl-1050e", state: "shut off", host: "199", managed: false, vcpus: 4, memGib: 8, diskGib: 80 },
  { name: "wangqing-1050a-ztgd2026092400015", state: "running", host: "199", ip: "10.7.61.23", managed: true, vcpus: 4, memGib: 8, diskGib: 100 },
]

// API 层：命令名与 src-tauri/src/main.rs 的 #[tauri::command] 一一对应
export const invokeApi = {
  list: (): Promise<VM[]> =>
    isTauri ? invoke<VM[]>("list") : delay(300).then(() => mockVms),
}
