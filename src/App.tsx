import { useEffect, useMemo, useState } from "react"
import {
  Play, Square, Terminal, Monitor, Cable, RefreshCw, Trash2, MoreHorizontal, Sparkles, X, Plus,
} from "lucide-react"
// Sparkles: AI 浮钮/抽屉标题; X: 抽屉关闭; Plus: 创建按钮
import { hosts, templates, isos, type VM, type Tpl, type Arch } from "./data"
import { SessionDock, type Session, type SessionKind } from "./TerminalPanel"
import { invokeApi } from "./tauriApi"

type Tab = "vms" | "templates" | "hosts"
type Dialog = null | "create" | "action"
type StateFilter = "all" | "running" | "shut off" | "paused"
type NetMode = "bridge" | "nat" | "macvtap"

const themes = [
  { id: "midnight", label: "Midnight" },
  { id: "dracula", label: "Dracula" },
  { id: "nord", label: "Nord" },
  { id: "solar-light", label: "Solarized 亮" },
  { id: "mocha", label: "Mocha" },
]

const netLabel: Record<NetMode, string> = { bridge: "桥接", nat: "NAT", macvtap: "macvtap" }
const stateLabel: Record<VM["state"], string> = { running: "运行中", "shut off": "已关机", paused: "已暂停" }


function StateBadge({ state }: { state: VM["state"] }) {
  return <span className={`badge ${state.replace(" ", "-")}`}><i />{stateLabel[state]}</span>
}

function ArchTag({ arch }: { arch: Arch }) {
  return <span className="arch">{arch === "amd64" ? "x86_64" : "aarch64"}</span>
}

function CreateDialog({ arch, onClose, onCreate }: { arch: Arch; onClose: () => void; onCreate: (v: string, h: string) => void }) {
  const [version, setVersion] = useState("1050e")
  const [host, setHost] = useState("199")
  const [diskSize, setDiskSize] = useState(80)
  const [vcpus, setVcpus] = useState(4)
  const [timeout_, setTimeout_] = useState(300)
  const [noKs, setNoKs] = useState(false)
  const cands = [...templates, ...isos].filter((t) => t.arch === arch)
  return (
    <div className="overlay" onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <header><h3>创建虚拟机</h3><span className="muted">{arch === "amd64" ? "x86_64" : "aarch64"}</span></header>
        <div className="form-grid">
          <label>模板版本<select value={version} onChange={(e) => setVersion(e.target.value)}>
            {cands.map((t) => <option key={t.version}>{t.version}{t.local ? "" : "（需 pull）"}</option>)}
          </select></label>
          <label>宿主机<select value={host} onChange={(e) => setHost(e.target.value)}>
            {hosts.filter((h) => h.arch === arch).map((h) => <option key={h.id}>{h.id}</option>)}
          </select></label>
          <label>vCPU<input type="number" value={vcpus} min={1} onChange={(e) => setVcpus(+e.target.value)} /></label>
          <label>磁盘 (GiB)<input type="number" value={diskSize} min={10} onChange={(e) => setDiskSize(+e.target.value)} /></label>
          <label>超时 (s)<input type="number" value={timeout_} min={60} onChange={(e) => setTimeout_(+e.target.value)} /></label>
        </div>
        <label className="check"><input type="checkbox" checked={noKs} onChange={(e) => setNoKs(e.target.checked)} />ISO 手动安装（--no-ks，SPICE/VNC 看画面）</label>
        <footer className="row-end">
          <button className="ghost" onClick={onClose}>取消</button>
          <button className="primary" onClick={() => { onCreate(version, host); onClose() }}>创建</button>
        </footer>
      </div>
    </div>
  )
}

type Act = { id: string; label: string; icon: React.ReactNode; danger?: boolean }

function vmActs(v: VM): Act[] {
  return v.state === "running"
    ? [
      { id: "stop", label: "关机", icon: <Square size={14} /> },
      { id: "ssh", label: "SSH 终端", icon: <Terminal size={14} /> },
      { id: "view", label: "图形控制台", icon: <Monitor size={14} /> },
      { id: "console", label: "串口", icon: <Cable size={14} /> },
      { id: "getip", label: "刷新 IP", icon: <RefreshCw size={14} /> },
    ]
    : [{ id: "start", label: "开机", icon: <Play size={14} /> }]
}

function ContextMenu({ vm, x, y, onClose, onAct }: { vm: VM; x: number; y: number; onClose: () => void; onAct: (a: string) => void }) {
  const acts = [...vmActs(vm), { id: "destroy", label: "删除虚拟机", icon: <Trash2 size={14} />, danger: true }]
  // 视口边缘防溢出
  const w = 190, h = acts.length * 36 + 58
  const left = Math.min(x, window.innerWidth - w - 8)
  const top = Math.min(y, window.innerHeight - h - 8)
  return (
    <div className="ctx-overlay" onClick={onClose} onContextMenu={(e) => { e.preventDefault(); onClose() }}>
      <div className="ctx-menu" style={{ left, top }} onClick={(e) => e.stopPropagation()}>
        <header><span className="wrap mono">{vm.name}</span><span className="muted small">{stateLabel[vm.state]} · {vm.host}</span></header>
        {acts.map((a) => (
          <button key={a.id} className={`act${a.danger ? " danger" : ""}`} onClick={() => { onAct(a.id); onClose() }}>
            {a.icon}{a.label}
          </button>
        ))}
      </div>
    </div>
  )
}

function VmRow({ v, onCtx }: { v: VM; onCtx: (x: number, y: number) => void }) {
  const quick = v.state === "running"
    ? [
      { id: "stop", title: "关机", icon: <Square size={13} /> },
      { id: "ssh", title: "SSH 终端", icon: <Terminal size={13} /> },
      { id: "view", title: "图形控制台", icon: <Monitor size={13} /> },
    ]
    : [{ id: "start", title: "开机", icon: <Play size={13} /> }]
  const openCtx = (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); onCtx(e.clientX, e.clientY) }
  return (
    <tr className="vmrow" onClick={(e) => onCtx(e.clientX, e.clientY)} onContextMenu={openCtx}>
      <td className="name mono" title={v.name}>{v.name}</td>
      <td><StateBadge state={v.state} /></td>
      <td>{v.host}</td>
      <td className="mono">{v.ip ?? "—"}</td>
      <td>{v.vcpus}</td>
      <td>{v.memGib} GiB</td>
      <td>{v.diskGib} GiB</td>
      <td className="right quick">
        {quick.map((a) => (
          <button key={a.id} className="mini icon" title={a.title} onClick={openCtx}>{a.icon}</button>
        ))}
        <button className="mini icon" title="更多" onClick={openCtx}><MoreHorizontal size={13} /></button>
      </td>
    </tr>
  )
}

export default function App() {
  const [tab, setTab] = useState<Tab>("vms")
  const [theme, setTheme] = useState("midnight")
  const [activeHost, setActiveHost] = useState<string | "all">("all")
  const [filter, setFilter] = useState("")
  const [stateFilter, setStateFilter] = useState<StateFilter>("all")
  const [vmList, setVmList] = useState<VM[]>([])
  const [loading, setLoading] = useState(true)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null)
  const [sel, setSel] = useState<VM | null>(null)
  const [toast, setToast] = useState("")
  const [aiOpen, setAiOpen] = useState(false)
  const [sessions, setSessions] = useState<Session[]>([])
  const [activeSession, setActiveSession] = useState<string | null>(null)

  // 打开/聚焦会话：同 VM 同 kind 复用
  const openSession = (vm: VM, kind: SessionKind) => {
    const id = `${kind}:${vm.name}`
    if (!sessions.find((s) => s.id === id)) setSessions((prev) => [...prev, { id, kind, vm }])
    setActiveSession(id)
    setCtx(null)
  }

  const [listError, setListError] = useState("")
  const refresh = () => {
    setLoading(true); setListError("")
    invokeApi.list((errs) => setListError(errs.join("; ")))
      .then((v) => { setVmList(v); setLoading(false) })
      .catch((e) => { setListError(String(e)); setLoading(false) })
  }
  useEffect(refresh, [])
  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])

  const filtered = useMemo(() => {
    let r = activeHost === "all" ? vmList : vmList.filter((v) => v.host === activeHost)
    if (filter) r = r.filter((v) => v.name.toLowerCase().includes(filter.toLowerCase()))
    if (stateFilter !== "all") r = r.filter((v) => v.state === stateFilter)
    return r
  }, [vmList, activeHost, filter, stateFilter])

  const running = filtered.filter((v) => v.state === "running").length

  const notify = (msg: string) => { setToast(msg); setTimeout(() => setToast(""), 2500) }
  const act = (a: string) => {
    if (!sel) return
    if (a === "ssh" || a === "view" || a === "console") {
      openSession(sel, a === "view" ? "spice" : a)
      return
    }
    notify(`[原型] ${a} ${sel.name} → Tauri invoke`)
  }

  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand"><span className="logo-dot" />Ranch</div>
        <nav className="tabs">
          <button className={tab === "vms" ? "tab on" : "tab"} onClick={() => setTab("vms")}>虚拟机</button>
          <button className={tab === "templates" ? "tab on" : "tab"} onClick={() => setTab("templates")}>模板与镜像</button>
          <button className={tab === "hosts" ? "tab on" : "tab"} onClick={() => setTab("hosts")}>宿主机</button>
        </nav>
        {tab === "vms" && (
          <select className="search" value={stateFilter} onChange={(e) => setStateFilter(e.target.value as StateFilter)} aria-label="状态筛选">
            <option value="all">全部状态</option>
            <option value="running">运行中</option>
            <option value="shut off">已关机</option>
            <option value="paused">已暂停</option>
          </select>
        )}
        <input className="search" placeholder="搜索虚拟机名称…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <select className="themeSel" value={theme} onChange={(e) => setTheme(e.target.value)} aria-label="主题">
          {themes.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
        </select>
        <button className="primary" onClick={() => setDialog("create")}><Plus size={15} /> 创建虚拟机</button>
      </header>

      {tab === "vms" && (
        <div className="hoststrip">
          <button className={activeHost === "all" ? "hostchip on" : "hostchip"} onClick={() => setActiveHost("all")}>
            全部 <b>{vmList.length}</b>
          </button>
          {hosts.map((h) => (
            <button key={h.id} className={activeHost === h.id ? `hostchip on ${h.arch}` : `hostchip ${h.arch}`} onClick={() => setActiveHost(h.id)}>
              <i className={`dot ${h.arch}`} />{h.arch} · {h.label}
              <span className="muted small">{netLabel[h.net]}</span>
              <b>{vmList.filter((v) => v.host === h.id).length}</b>
            </button>
          ))}
          <span className="spacer" />
          <button className="ghost" onClick={refresh}>刷新</button>
        </div>
      )}

      <main className="content">
        {tab === "vms" && (
          <>
            <div className="stats-row">
              <div className="stat"><b>{running}</b><span>运行中</span></div>
              <div className="stat"><b>{filtered.length}</b><span>当前筛选</span></div>
              <div className="stat"><b>{hosts.length}</b><span>宿主机</span></div>
              <div className="stat"><b>{templates.length}</b><span>本地模板</span></div>
            </div>
            {loading && <div className="empty muted">加载中…</div>}
            {!loading && listError && filtered.length === 0 && <div className="empty" style={{ color: "var(--danger)" }}>列表获取失败：{listError}（点「刷新」重试）</div>}
            {!loading && listError && filtered.length > 0 && <div style={{ color: "var(--warn)", fontSize: 12 }}>部分宿主机失败：{listError}</div>}
            {!loading && !listError && filtered.length === 0 && <div className="empty muted">无匹配虚拟机，调整筛选或点「刷新」</div>}
            <div className="card scrolltable">
              <table>
                <thead><tr><th>名称</th><th>状态</th><th>宿主机</th><th>IP 地址</th><th>vCPU</th><th>内存</th><th>磁盘</th><th /></tr></thead>
                <tbody>
                  {filtered.map((v) => (
                    <VmRow key={v.name} v={v} onCtx={(x, y) => { setSel(v); setCtx({ x, y }) }} />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}

        {tab === "templates" && (
          <div className="grid2">
            <section>
              <h4>qcow2 模板</h4>
              <div className="card list">
                {templates.map((t: Tpl) => (
                  <div key={t.version} className="item">
                    <span className="mono">{t.version}</span><ArchTag arch={t.arch} />
                    <span className="muted">{t.sizeGib} GiB</span>
                    {t.local ? <span className="ok">本地</span> : <button className="mini" onClick={() => act("pull " + t.version)}>pull</button>}
                  </div>
                ))}
              </div>
            </section>
            <section>
              <h4>ISO 镜像</h4>
              <div className="card list">
                {isos.map((t: Tpl) => (
                  <div key={t.version} className="item">
                    <span className="mono">{t.version}</span><ArchTag arch={t.arch} />
                    <span className="muted">{t.sizeGib} GiB</span>
                    {t.local ? <span className="ok">本地</span> : <button className="mini" onClick={() => act("pull " + t.version)}>pull</button>}
                  </div>
                ))}
                <button className="ghost block" onClick={() => act("crawl-iso")}>同步远端镜像库（crawl-iso）</button>
              </div>
            </section>
          </div>
        )}

        {tab === "hosts" && (
          <div className="grid3">
            {hosts.map((h) => (
              <div key={h.id} className="card hostcard">
                <header><b>{h.label}</b><ArchTag arch={h.arch} /></header>
                <dl><dt>网络</dt><dd>{netLabel[h.net]}</dd><dt>虚拟机</dt><dd>{vmList.filter((v) => v.host === h.id).length} 台</dd><dt>运行中</dt><dd>{vmList.filter((v) => v.host === h.id && v.state === "running").length} 台</dd></dl>
                <button className="ghost block" onClick={() => act(`crawl ${h.id}`)}>同步模板库</button>
              </div>
            ))}
          </div>
        )}
      </main>

      {sessions.length > 0 && (
        <SessionDock
          sessions={sessions}
          active={activeSession}
          setActive={setActiveSession}
          onClose={(id) => {
            setSessions((prev) => prev.filter((s) => s.id !== id))
            if (activeSession === id) setActiveSession(sessions.find((s) => s.id !== id)?.id ?? null)
          }}
        />
      )}

      <footer className="statusbar muted">
        <span>{running} 运行中 · {vmList.length} 台</span>
        <span>原型 · mock 数据 · Tauri 接入后所有操作经宿主机 SSH 执行</span>
      </footer>

      {/* AI 抽屉：右下浮窗，后续接 LLM */}
      {aiOpen && (
        <div className="aidrawer">
          <header>
            <Sparkles size={18} className="ai-spark" /><b>AI 助手</b>
            <button className="mini icon" onClick={() => setAiOpen(false)} title="关闭"><X size={13} /></button>
          </header>
          <div className="ai-body">
            <div className="ai-msg muted">接入后可自然语言操作虚拟机。试试：</div>
            <button className="ghost" onClick={() => notify("[原型] AI: 帮我在 199 上建一台 1050e")}>“在 199 上建一台 1050e”</button>
            <button className="ghost" onClick={() => notify("[原型] AI: 哪些虚拟机还开着机")}>“哪些虚拟机还开着机”</button>
            <button className="ghost" onClick={() => notify("[原型] AI: 这台虚拟机为什么变慢了")}>“这台虚拟机为什么变慢了”</button>
          </div>
          <div className="ai-input">
            <input placeholder="问点什么…（原型占位）" />
            <button className="primary">发送</button>
          </div>
        </div>
      )}
      {!aiOpen && <button className="aidock" onClick={() => setAiOpen(true)} title="AI 助手"><Sparkles size={18} className="ai-spark" />AI</button>}

      {dialog === "create" && <CreateDialog arch={activeHost === "all" ? "amd64" : hosts.find((h) => h.id === activeHost)!.arch} onClose={() => setDialog(null)} onCreate={(v, h) => notify(`[原型] create ${v} on ${h}`)} />}
      {ctx && sel && <ContextMenu vm={sel} x={ctx.x} y={ctx.y} onClose={() => setCtx(null)} onAct={act} />}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
