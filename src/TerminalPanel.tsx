import { useEffect, useRef, useState } from "react"
import { Maximize2, Minimize2 } from "lucide-react"
import { Terminal } from "@xterm/xterm"
import { FitAddon } from "@xterm/addon-fit"
import "@xterm/xterm/css/xterm.css"
import { invoke } from "@tauri-apps/api/core"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import { isTauri } from "./tauriApi"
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

// ---- 终端帧结构（对齐 src-tauri/src/term.rs TermFrame）----
interface TermFrame {
  rows: Array<{ y: number; cells: string[] }>
  cursor: [number, number] | null
  full: boolean
}

// 会话状态（每会话独立）：libghostty 管线打开标志
const sessionState = new Map<string, { opened: boolean; error?: string }>()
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

// 把 libghostty 帧写进 xterm：整帧行缓冲替换式渲染（快照语义，非流式 write）
function applyFrame(term: Terminal, frame: TermFrame, cols: number) {
  for (const row of frame.rows) {
    // 回到行首，整行覆盖写
    term.write(`\r\x1b[${row.y + 1};1H`)
    // 快照是裸文本——真实终端样式（颜色/粗体）在 cell style 里，
    // ponytail: 第一版先白字，样式渲染后续接 RenderStateRowCellsData_FG_COLOR
    term.write(row.cells.join("").padEnd(cols, " ").slice(0, cols))
  }
  if (frame.cursor) {
    term.write(`\x1b[${frame.cursor[1] + 1};${frame.cursor[0] + 1}H`)
  }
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
    const ro = new ResizeObserver(() => {
      fit.fit()
      if (isTauri && state?.opened) {
        invoke("term_resize", { id: session.id, cols: term.cols, rows: term.rows }).catch(() => {})
      }
    })
    ro.observe(ref.current)

    const state = sessionState.get(session.id) ?? { opened: false }
    sessionState.set(session.id, state)
    let unlisten: UnlistenFn | undefined
    let cancelled = false

    const setup = async () => {
      if (isTauri && !state.opened && !state.error) {
        try {
          await invoke("term_open", {
            id: session.id, host: session.vm.host,
            cols: term.cols, rows: term.rows,
          })
          state.opened = true
        } catch (e) {
          state.error = String(e)
          term.writeln(`\x1b[31m终端打开失败: ${String(e)}\x1b[0m`)
          return
        }
      }
      if (cancelled) return
      // 订阅该会话的帧事件
      unlisten = await listen<TermFrame>(`term://${session.id}`, (ev) => {
        applyFrame(term, ev.payload, term.cols)
      })
      // 键盘 → PTY（byte 序列）
      term.onData((d) => {
        const bytes = Array.from(new TextEncoder().encode(d))
        invoke("term_key", { id: session.id, bytes }).catch(() => {})
      })
    }

    if (isTauri) {
      setup()
    } else {
      // 浏览器 dev：mock 降级
      if (session.kind === "console") mockConsole(term, session.vm)
      else mockSsh(term, session.vm)
    }

    return () => {
      cancelled = true
      unlisten?.()
      ro.disconnect()
      term.dispose()
      // 关标签时同步关 Rust 会话
      if (isTauri && state.opened) {
        sessionState.delete(session.id)
        invoke("term_close", { id: session.id }).catch(() => {})
      }
    }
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
