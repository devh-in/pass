import * as React from "react"
import ReactDOM from "react-dom/client"
import "@/assets/style.css"

/** Pages of ours shown inside websites: they tell the page's content script how tall they are. */
export function mountFrame(App: React.FC<{ token: string }>) {
  const token = location.hash.slice(1)
  const root = document.getElementById("root")!
  new ResizeObserver(() => parent.postMessage({ devhPass: "size", h: Math.ceil(root.getBoundingClientRect().height) }, "*")).observe(root)
  ReactDOM.createRoot(root).render(<App token={token} />)
}

export const closeFrame = () => parent.postMessage({ devhPass: "close" }, "*")
