// The normal overlay channel accepts only the main frame. A script-disabled
// srcdoc with an opaque origin cannot share its DOM with that frame. Relay
// between isolated preloads only, never through a page-visible message port.
import { webFrameMain, type WebContents, type WebFrameMain } from "electron"

function eligible(frame: WebFrameMain | null | undefined, root: WebFrameMain): frame is WebFrameMain {
  if (!frame || frame.detached || frame === root || frame.url !== "about:srcdoc" || frame.origin !== "null") return false
  if (!/^https?:/.test(root.url)) return false
  for (let p = frame.parent; p; p = p.parent) {
    if (p === root) return true
    if (p.origin !== root.origin) return false
  }
  return false
}

export function relaySrcdoc(w: WebContents) {
  // Chromium can defer creating script contexts when scripts are disabled.
  // An empty IPC delivery starts Electron's isolated preload without running page code.
  w.on("did-frame-finish-load", (_event, main, processId, routingId) => {
    if (main) return
    const frame = webFrameMain.fromId(processId, routingId)
    if (eligible(frame, w.mainFrame)) frame.send("b42:srcdoc-wake")
  })
  w.ipc.on("b42:srcdoc-up", (event, payload) => {
    const frame = event.senderFrame
    if (eligible(frame, w.mainFrame)) w.send("b42:srcdoc-up", frame.frameToken, payload)
  })
  w.ipc.on("b42:srcdoc-down", (event, token, payload) => {
    const root = w.mainFrame
    if (event.senderFrame !== root) return
    const frame = root.framesInSubtree.find((f) => f.frameToken === token)
    if (frame && eligible(frame, root)) frame.send("b42:srcdoc-down", payload)
  })
}
