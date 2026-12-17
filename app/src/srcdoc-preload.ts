import { ipcRenderer } from "electron"
import type { HostMessage, PageMessage, Pin } from "../../overlay/protocol"

const UP = "b42:srcdoc-up"
const DOWN = "b42:srcdoc-down"
type Child = { frame: HTMLIFrameElement; token: string; busy: boolean; sent: Set<string> }
type ChildMessage = PageMessage | { type: "busy"; busy: boolean } | { type: "join"; path: number[] } | { type: "focus" } | { type: "leave" }

// Window indices work across origins without reading any document or setting a
// page-visible identifier. The owner checks the sandbox before answering.
export function joinSrcdoc(start: () => void) {
  const path: number[] = []
  for (let win: Window = window; win !== win.top; win = win.parent) {
    let i = 0
    while (i < win.parent.length && win.parent[i] !== win) i++
    if (i === win.parent.length) return
    path.unshift(i)
  }
  const up = (msg: ChildMessage) => ipcRenderer.send(UP, msg)
  ipcRenderer.on(DOWN, (_e, msg: HostMessage) => {
    if (!window.__b42) {
      if (msg.type !== "state") return
      Object.defineProperty(window, "__review", { value: (json: string) => {
        const m: PageMessage = JSON.parse(json)
        if (m.type === "draft") return up({ type: "busy", busy: !!m.draft })
        if (m.type === "pin" || m.type === "mode" || m.type === "toggle" || m.type === "note" ||
            m.type === "edits-shown" || (m.type === "panel" && m.panel === "canvas")) up(m)
      } })
      window.addEventListener("pointerdown", (e) => { if (e.isTrusted) up({ type: "focus" }) }, true)
      window.addEventListener("pagehide", () => up({ type: "leave" }), { once: true })
      start()
      const corner = document.querySelector("b42-review")?.shadowRoot?.querySelector<HTMLElement>(".corner")
      if (corner) corner.style.display = "none"
    }
    window.__b42?.receive(msg)
  })
  const join = () => up({ type: "join", path })
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", join, { once: true })
  else join()
}

function owner(path: number[]) {
  let doc: Document | null = document
  let frame: HTMLIFrameElement | undefined
  for (const i of path) {
    if (!doc?.defaultView) return
    const win: Window = doc.defaultView[i]!
    frame = Array.from(doc.querySelectorAll("iframe")).find((f) => f.contentWindow === win)
    if (!frame) return
    doc = frame.contentDocument
  }
  if (frame && !doc && frame.hasAttribute("srcdoc") && frame.hasAttribute("sandbox") &&
      !frame.sandbox.contains("allow-scripts") && !frame.sandbox.contains("allow-same-origin")) return frame
}

// Each isolated email keeps its DOM, selection and undo stack. Only the active
// document drives the inspector. Only the top preload speaks to the host.
export function routeSrcdocs(send: (json: string) => void) {
  const children = new Map<string, Child>()
  let active: Child | undefined
  let pins: Pin[] = []
  let enabled = false
  let mode: Extract<HostMessage, { type: "mode" }> = { type: "mode", mode: "notes" }
  let docks: Extract<HostMessage, { type: "docks" }> = { type: "docks", hosted: [] }
  const down = (c: Child, msg: HostMessage) => ipcRenderer.send(DOWN, c.token, msg)
  const whole: HostMessage = { type: "panel", panel: "canvas", act: { type: "whole" } }
  function focus(next?: Child) {
    if (active === next) return
    active = next
    if (next) down(next, whole)
    else window.__b42?.receive(whole)
  }
  const input = (e: PointerEvent) => { if (e.isTrusted) focus() }
  window.addEventListener("pointerdown", input, true)
  function forget(c: Child) {
    children.delete(c.token)
    if (active === c) focus()
  }
  // An inner document can stay "connected" after its owner iframe is gone.
  function prune() {
    for (const c of children.values()) {
      let node: Element | null = c.frame
      while (node?.isConnected && node.ownerDocument !== document) node = node.ownerDocument.defaultView?.frameElement ?? null
      if (!node?.isConnected) forget(c)
    }
  }
  function placePins() {
    let outer = pins
    for (const c of children.values()) {
      const prefix = window.__b42?.framePrefix(c.frame)
      if (!prefix) continue
      const local: Pin[] = []
      outer = outer.filter((p) => {
        if (!p.selector?.startsWith(prefix)) return true
        local.push({ ...p, selector: p.selector.slice(prefix.length), at: undefined })
        return false
      })
      down(c, { type: "pins", pins: local })
    }
    return outer
  }
  function broadcast(msg: HostMessage) {
    for (const c of children.values()) down(c, msg)
  }
  ipcRenderer.on(UP, (_e, token: string, msg: ChildMessage) => {
    if (msg.type === "join") {
      const frame = owner(msg.path)
      if (!frame) return
      prune()
      for (const c of children.values()) if (c.frame === frame) forget(c)
      const child: Child = { frame, token, busy: false, sent: new Set() }
      children.set(token, child)
      down(child, { type: "state", enabled })
      down(child, docks)
      down(child, mode)
      if (pins.length) window.__b42?.receive({ type: "pins", pins: placePins() })
      return
    }
    const c = children.get(token)
    if (!c) return
    if (msg.type === "leave" || !c.frame.isConnected) {
      forget(c)
      return
    }
    if (msg.type === "focus") return focus(c)
    if (msg.type === "busy") {
      c.busy = msg.busy
      return
    }
    if (msg.type === "mode") {
      if (active === c && (msg.mode !== mode.mode || msg.brush !== mode.brush)) window.__b42?.receive(msg)
      if (active !== c) return
    } else if (msg.type === "panel" && active !== c) return
    else if (msg.type === "note") {
      window.__b42?.liftNote(c.frame, msg.note)
      if (msg.note.edits || msg.note.css) c.sent.add(msg.note.id)
    }
    send(JSON.stringify(msg))
  })
  return {
    focusPage: () => focus(),
    outgoing(json: string) {
      const msg: PageMessage = JSON.parse(json)
      if (msg.type === "mode") {
        mode = { type: "mode", mode: msg.mode, brush: msg.brush }
        broadcast(mode)
      }
      if (active && msg.type === "panel" && msg.panel === "canvas") return
      send(json)
    },
    incoming(json: string) {
      const msg: HostMessage = JSON.parse(json)
      prune()
      if (msg.type === "pins" || msg.type === "state") {
        pins = msg.pins ?? []
        if (children.size) msg.pins = placePins()
      }
      if (msg.type === "edits") {
        for (const c of children.values()) if (c.sent.has(msg.id)) return down(c, msg)
      }
      if (msg.type === "state" || msg.type === "enabled") {
        enabled = msg.enabled
        broadcast({ type: "enabled", enabled })
      } else if (msg.type === "docks") {
        docks = { type: "docks", hosted: msg.hosted.filter((p) => p === "canvas") }
        broadcast(docks)
      } else if (msg.type === "panel" && msg.panel === "canvas" && active) return down(active, msg)
      else if (msg.type === "captured" || msg.type === "peek") broadcast(msg)
      window.__b42?.receive(msg)
    },
    busy: () => { prune(); return [...children.values()].some((c) => c.busy) },
  }
}
