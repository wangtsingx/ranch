import { useEffect, useRef, useState } from "react"
import { Maximize2, Minimize2 } from "lucide-react"
import { Terminal } from "@xterm/xterm"
import { FitAddon } from "@xterm/addon-fit"
import "@xterm/xterm/css/xterm.css"
import type { VM } from "./data"

export type SessionKind = "ssh" | "spice" | "console"

export interface Session {
  id: string
  kind: SessionKind
  vm: VM
}

const KIND_META: Record<SessionKind, { label: string; icon: string }> = {
  ssh: { label: "SSH 终端", icon: "⌨" },
  spice: { label: "图形控制台", icon: "🖥" },
  console: { label: "串口", icon: "🔌" },
}

// ---- mock 会话流：真实实现替换点 ----
// SSH:  Rust 侧 russh PTY → libghostty-vt GhosttyTerminal → render-state 快照推送前端画格
// SPICE: virt-viewer 嵌入窗口 或 websockify+spice-html5
// 串口:  Tauri serialport 插件 → 同一 VT 管线
function mockSsh(term: Terminal, vm: VM) {
  const user = vm.name.split("-")[0] || "user"
  term.writeln(`\x1b[90mConnecting to ${vm.ip ?? vm.host} (via ${vm.host}) ...\x1b[0m`)
  term.writeln(`\x1b[90m[原型] 真实实现：libghostty-vt + russh PTY，此处为 mock 流\x1b[0m`)
  term.writeln("")
  const prompt = `\x1b[32m${user}@${vm.name}\x1b[0m:\x1b[34m~\x1b[0m$ `
  term.write(prompt)
  let line = ""
  term.onData((d) => {
    if (d === "\r") {
      term.write("\r\n")
      const cmd = line.trim()
      line = ""
      if (cmd === "exit" || cmd === "logout") {
        term.writeln("\x1b[90mlogout\x1b[0m")
        term.writeln("\x1b[90m[原型] 会话已断开\x1b[0m")
        return
      }
      if (cmd === "uname -a") term.writeln("Linux " + vm.name + " 6.6.0-amd64-desktop #1 SMP " + (vm.host) + " UOS")
      else if (cmd === "ls") term.writeln("Desktop  Documents  Downloads  vm-log.txt")
      else if (cmd === "help") term.writeln("原型命令: uname -a / ls / help / exit")
      else if (cmd) term.writeln(cmd + ": command not found")
      term.write(prompt)
    } else if (d === "\x7f") {
      if (line.length > 0) { line = line.slice(0, -1); term.write("\b \b") }
    } else {
      line += d
      term.write(d)
    }
  })
}

function mockConsole(term: Terminal, vm: VM) {
  const lines = [
    "[    0.000000] Linux version 6.6.0-amd64-desktop (uos@builder)",
    "[    0.412331] virtio_blk virtio2: [vda] detected",
    "[    1.028341] EXT4-fs (vda2): mounted filesystem",
    "[    1.934112] systemd[1]: Detected virtualization kvm.",
    "[    2.100482] systemd[1]: Reached target Basic System.",
    "",
    "UOS Server 20 1070e ttyS0",
    "",
    `${vm.name} login: _`,
  ]
  let i = 0
  term.writeln(`\x1b[90m[原型] 串口 ttyS0 · ${vm.name}@${vm.host} · mock 流\x1b[0m`)
  const t = setInterval(() => {
    if (i >= lines.length) { clearInterval(t); return }
    term.writeln(lines[i++])
  }, 350)
  return () => clearInterval(t)
}

function TermSession({ session }: { session: Session }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!ref.current) return
    const term = new Terminal({ fontSize: 13, fontFamily: "JetBrains Mono, Consolas, monospace", convertEol: true })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(ref.current)
    fit.fit()
    // Dock 拖拽调高 / 最大化时重排
    const ro = new ResizeObserver(() => fit.fit())
    ro.observe(ref.current)
    let cleanup: (() => void) | undefined
    if (session.kind === "console") cleanup = mockConsole(term, session.vm) ?? undefined
    else mockSsh(term, session.vm)
    return () => { cleanup?.(); ro.disconnect(); term.dispose() }
  }, [session.id])
  return <div ref={ref} className="termhost" />
}

function SpiceSession({ vm }: { vm: VM }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const ctx = c.getContext("2d")!
    ctx.fillStyle = "#101216"
    ctx.fillRect(0, 0, c.width, c.height)
    // mock 桌面：底栏 + 窗口示意
    ctx.fillStyle = "#1e2330"
    ctx.fillRect(0, c.height - 34, c.width, 34)
    ctx.fillStyle = "#2a3040"
    ctx.fillRect(60, 40, c.width - 120, c.height - 110)
    ctx.fillStyle = "#8b93a7"
    ctx.font = "13px sans-serif"
    ctx.fillText(`${vm.name} · spice://${vm.host}:5900`, 80, 66)
    ctx.fillText("[原型] 真实实现：virt-viewer 嵌入 或 spice-html5 + websockify", 80, 90)
  }, [vm.name])
  return <canvas ref={ref} width={800} height={440} className="spicehost" />
}

export function SessionDock({ sessions, active, setActive, onClose }:
  { sessions: Session[]; active: string | null; setActive: (id: string) => void; onClose: (id: string) => void }) {
  const [height, setHeight] = useState(320)
  const [maxed, setMaxed] = useState(false)
  const dragRef = useRef<{ startY: number; startH: number } | null>(null)

  if (sessions.length === 0) return null
  const cur = sessions.find((s) => s.id === active) ?? sessions[0]

  const onDragStart = (e: React.MouseEvent) => {
    dragRef.current = { startY: e.clientY, startH: height }
    const move = (ev: MouseEvent) => {
      if (!dragRef.current) return
      const next = dragRef.current.startH + (dragRef.current.startY - ev.clientY)
      setHeight(Math.max(160, Math.min(next, window.innerHeight - 160)))
    }
    const up = () => { dragRef.current = null; window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up) }
    window.addEventListener("mousemove", move)
    window.addEventListener("mouseup", up)
  }

  return (
    <div className={`dock${maxed ? " maxed" : ""}`} style={maxed ? undefined : { height }}>
      {!maxed && <div className="dock-resize" onMouseDown={onDragStart} />}
      <div className="dock-tabs">
        {sessions.map((s) => (
          <button key={s.id} className={s.id === cur.id ? "docktab on" : "docktab"} onClick={() => setActive(s.id)}>
            <span aria-hidden>{KIND_META[s.kind].icon}</span> {s.vm.name}
            <i className="dockclose" onClick={(e) => { e.stopPropagation(); onClose(s.id) }}>✕</i>
          </button>
        ))}
        <span className="spacer" />
        <button className="mini icon dockctl" title={maxed ? "还原" : "最大化"} onClick={() => setMaxed(!maxed)}>
          {maxed ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
      </div>
      <div className="dock-body">
        {cur.kind === "spice" ? <SpiceSession vm={cur.vm} /> : <TermSession key={cur.id} session={cur} />}
      </div>
    </div>
  )
}
