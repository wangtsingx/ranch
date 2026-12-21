import { StrictMode, Component, type ReactNode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import App from "./App"

// 渲染崩溃兜底：WebKitGTK 里 React 抛异常会整窗黑屏，这里接住显示错误
class Boundary extends Component<{ children: ReactNode }, { err: string }> {
  state = { err: "" }
  static getDerivedStateFromError(e: unknown) { return { err: String(e) } }
  render() {
    if (this.state.err) {
      return (
        <div style={{ padding: 40, color: "#ff6b6b", fontFamily: "monospace" }}>
          <h2>渲染崩溃</h2>
          <pre style={{ whiteSpace: "pre-wrap" }}>{this.state.err}</pre>
        </div>
      )
    }
    return this.props.children
  }
}

createRoot(document.getElementById("app")!).render(
  <StrictMode>
    <Boundary>
      <App />
    </Boundary>
  </StrictMode>,
)
