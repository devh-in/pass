import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import App from "@/App"
import { ExtensionPage } from "@/extension-page"
import { ThemeProvider } from "@/components/theme-provider"
import "./index.css"

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      {location.pathname.replace(/\/$/, "") === "/extension" ? <ExtensionPage /> : <App />}
    </ThemeProvider>
  </StrictMode>
)
