// The normal overlay channel accepts only the main frame. A script-disabled
// srcdoc with an opaque origin cannot share its DOM with that frame. Relay
// between isolated preloads only, never through a page-visible message port.
import { webFrameMain, type WebContents, type WebFrameMain } from "electron"

export function eligible(frame: WebFrameMain | null | undefined, root: WebFrameMain): frame is WebFrameMain {
  if (!frame || frame.detached || frame === root || frame.url !== "about:srcdoc" || frame.origin !== "null") return false
  if (!/^https?:/.test(root.url)) return false
  for (let p = frame.parent; p; p = p.parent) {
    if (p === root) return true
    if (p.origin !== root.origin) return false
  }
  return false
}

export function relaySrcdoc(w: WebContents, overlay: () => string) {
  // Chromium can defer creating script contexts when scripts are disabled.
  // An empty IPC delivery starts Electron's isolated preload without running page code.
  w.on("did-frame-finish-load", (_event, main, processId, routingId) => {
    if (main) return
    const frame = webFrameMain.fromId(processId, routingId)
    if (eligible(frame, w.mainFrame)) frame.send("b42:srcdoc-wake")
  })
  // The token each email last spoke under, by the frame it is in. An email that navigates away
  // (a link in it, its srcdoc replaced) says "leave" from a frame already detached, which is
  // dropped below: main says it for it, so the top preload stops waiting on a layer that is gone.
  const spoke = new Map<number, string>()
  w.on("did-frame-navigate", (_event, _url, _code, _status, main, processId, routingId) => {
    if (main) return spoke.clear()
    const frame = webFrameMain.fromId(processId, routingId)
    if (!frame) return
    const was = spoke.get(frame.frameTreeNodeId)
    if (was === undefined || was === `${frame.processId}:${frame.frameToken}`) return
    spoke.delete(frame.frameTreeNodeId)
    w.send("b42:srcdoc-up", was, { type: "leave" })
  })
  w.ipc.on("b42:srcdoc-up", (event, payload) => {
    const frame = event.senderFrame
    if (!eligible(frame, w.mainFrame)) return
    const token = `${frame.processId}:${frame.frameToken}`
    spoke.set(frame.frameTreeNodeId, token)
    w.send("b42:srcdoc-up", token, payload)
  })
  w.ipc.on("b42:srcdoc-down", (event, token, payload) => {
    const root = w.mainFrame
    if (event.senderFrame !== root || typeof token !== "string") return
    // Resolve the document directly, including out-of-process frames. Check
    // ancestry again because a frame can navigate while a message is in flight.
    const [processId, id] = token.split(":")
    if (!id || !Number.isInteger(Number(processId))) return
    const frame = webFrameMain.fromFrameToken(Number(processId), id)
    if (!eligible(frame, root)) return
    const start = payload?.type === "state" && payload.enabled === true
    frame.send("b42:srcdoc-down", payload, start ? overlay() : undefined)
  })
}
