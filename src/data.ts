// 原型 mock 数据：字段与 go/internal/lister/lister.go vmEntry 对齐
export type Arch = "amd64" | "arm64"
export type NetMode = "bridge" | "nat" | "macvtap"

export interface Host {
  id: string
  arch: Arch
  label: string
  net: NetMode
}

export interface VM {
  name: string
  state: "running" | "shut off" | "paused"
  host: string // host id
  ip?: string
  managed: boolean
  vcpus: number
  memGib: number
  diskGib: number
}

export interface Tpl {
  version: string
  arch: Arch
  sizeGib: number
  local: boolean // 已 pull 到本地
}

export const hosts: Host[] = [
  { id: "199", arch: "amd64", label: "199", net: "bridge" },
  { id: "198", arch: "arm64", label: "198", net: "bridge" },
  { id: "113", arch: "amd64", label: "113", net: "nat" },
  { id: "230", arch: "amd64", label: "230", net: "macvtap" },
]

export const vms: VM[] = [
  { name: "tpl-1050e", state: "shut off", host: "199", managed: false, vcpus: 4, memGib: 8, diskGib: 80 },
  { name: "tpl-1070a", state: "shut off", host: "198", managed: false, vcpus: 4, memGib: 8, diskGib: 80 },
  { name: "wangqing-1050a-ztgd2026092400015", state: "running", host: "199", ip: "10.7.61.23", managed: true, vcpus: 4, memGib: 8, diskGib: 100 },
  { name: "test-1050e-cve-2026-17106", state: "running", host: "199", ip: "10.7.61.45", managed: true, vcpus: 8, memGib: 16, diskGib: 120 },
  { name: "rpmbuild-a419", state: "running", host: "113", ip: "192.168.122.87", managed: true, vcpus: 16, memGib: 32, diskGib: 200 },
  { name: "vm-cli-arm-smoke", state: "shut off", host: "198", managed: true, vcpus: 4, memGib: 8, diskGib: 80 },
  { name: "macvtap-net-check", state: "running", host: "230", managed: true, vcpus: 2, memGib: 4, diskGib: 40 },
  { name: "kdump-repro-1050e", state: "paused", host: "199", ip: "10.7.61.51", managed: true, vcpus: 4, memGib: 8, diskGib: 80 },
]

export const templates: Tpl[] = [
  { version: "1050e", arch: "amd64", sizeGib: 12, local: true },
  { version: "1070a", arch: "arm64", sizeGib: 11, local: true },
  { version: "1050a", arch: "arm64", sizeGib: 13, local: false },
  { version: "1070e", arch: "amd64", sizeGib: 12, local: false },
]

export const isos: Tpl[] = [
  { version: "1050e-iso", arch: "amd64", sizeGib: 4.2, local: true },
  { version: "1070a-iso", arch: "arm64", sizeGib: 3.9, local: true },
]
