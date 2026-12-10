// Chrome's background can't touch the clipboard; this offscreen page does it for it.
import { browser } from "wxt/browser"

browser.runtime.onMessage.addListener((m: { t?: string; text?: string }) => {
  if (m?.t !== "offscreen-copy") return
  const t = document.getElementById("t") as HTMLTextAreaElement
  t.value = m.text || " "
  t.select()
  document.execCommand("copy")
  t.value = ""
})
