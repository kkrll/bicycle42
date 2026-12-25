// Opaque, script-disabled srcdoc emails (main/srcdoc.ts relays between the preloads).
//
// Each such email runs its own isolated overlay (joinSrcdoc): it keeps its own DOM, selection and
// undo stack. Only the top preload (routeSrcdocs) speaks to the host, and it makes the emails and
// the top document look like one page to it:
//  - one answer to a "frame", an "edits" or a note's picture, given once every document has done
//    its part (the layers that are not in the picture are held out of it);
//  - one mode, with every document's unsent edits counted;
//  - pins placed in the document that holds their element, and "show" sent there;
//  - one inspector: only the document last pressed in is told the host draws Edit's dock (the
//    others work out no views at all).
// Nothing here is visible to the page: no message port, no attribute, no global in its world.
import { ipcRenderer } from "electron"
import type { HostMessage, PageMessage, Pane, Pin } from "../../overlay/protocol"

const UP = "b42:srcdoc-up"
const DOWN = "b42:srcdoc-down"
/** Ids of the frames this file asks for itself: never the host's ("f1", …), never sent on. */
const OWN = "b42s:"
/** How long a document gets to answer. Each overlay answers within 400 ms (two frames, or its
 *  timer); the host waits a second, so the one answer goes before it gives up. */
const WAIT_MS = 700

/** owner → email, beside the host's messages: which docks the host draws, and whether this email
 *  is the one they are for now. */
type Down = HostMessage | { type: "b42-docks"; hosted: Pane[]; active: boolean }
/** email → owner, beside the overlay's own messages. */
type Up =
  | PageMessage
  | { type: "busy"; busy: boolean }
  | { type: "join"; path: number[] }
  | { type: "focus" }
  | { type: "leave" }
  /** After a "show": where the pin is in the email's window once it has scrolled (CSS px), or
   *  null when the email did not find it. */
  | { type: "reveal"; y: number | null }

/** What the email's overlay may say to the host (the rest is the owner's to say, or no one's). */
const FROM_EMAIL = new Set(["pin", "mode", "toggle", "note", "edits-shown", "frame-shown", "panel", "element-menu", "take", "pins-placement"])

/** The channel between the preloads: ipcRenderer, or a test's stand-in. */
export type Wire = {
  on(channel: string, fn: (event: unknown, ...args: any[]) => void): void
  send(channel: string, ...args: unknown[]): void
}

// Window indices work across origins without reading any document or setting a
// page-visible identifier. The owner checks the sandbox before answering.
/** `start` runs the overlay here; when it does so later (main sends its code), it returns a
 *  promise that settles once window.__b42 is there. What comes meanwhile waits for it. */
export function joinSrcdoc(start: (code: string) => void | Promise<unknown>, wire: Wire = ipcRenderer) {
  const path: number[] = []
  for (let win: Window = window; win !== win.top; win = win.parent) {
    let i = 0
    while (i < win.parent.length && win.parent[i] !== win) i++
    if (i === win.parent.length) return
    path.unshift(i)
  }
  const up = (msg: Up) => wire.send(UP, msg)
  // Until review is first on, nothing is mounted: an email nobody reviews costs a listener.
  // What the owner said meanwhile is kept, the last of each, for when it is.
  let started = false
  /** Started, and the overlay not there yet: the owner's messages in order, for when it is. */
  let waiting: Down[] | null = null
  const kept = new Map<string, Down>()
  let docks: Pane[] = []
  let active = false
  let pins: Pin[] = []
  const tellDocks = () => window.__b42?.receive({ type: "docks", hosted: active ? docks : [] })
  function mount(code: string) {
    started = true
    Object.defineProperty(window, "__review", {
      value: (json: string, m: PageMessage = JSON.parse(json)) => {
        if (m.type === "draft") return up({ type: "busy", busy: !!m.draft })
        if (FROM_FRAME(m)) up(m)
      },
    })
    window.addEventListener("pointerdown", (e) => {
      if (!e.isTrusted) return
      // Hosted at once, before the overlay sees this press (its menu needs the dock): the owner
      // hears it a moment later and takes the dock from whichever document had it.
      if (!active) {
        active = true
        tellDocks()
      }
      up({ type: "focus" })
    }, true)
    waiting = []
    const ready = () => {
      const corner = document.querySelector("b42-review")?.shadowRoot?.querySelector<HTMLElement>(".corner")
      if (corner) corner.style.display = "none"
      const queued = waiting ?? []
      waiting = null
      for (const m of queued) handle(m)
    }
    let run: void | Promise<unknown>
    try {
      run = start(code)
    } catch (err) {
      waiting = null
      throw err
    }
    if (run && typeof run.then === "function") run.then(ready, () => (waiting = null))
    else ready()
  }
  const FROM_FRAME = (m: PageMessage) => FROM_EMAIL.has(m.type) && (m.type !== "panel" || m.panel === "canvas")
  function handle(msg: Down) {
    if (msg.type === "b42-docks") {
      docks = Array.isArray(msg.hosted) ? msg.hosted.filter((p) => p === "canvas") : []
      active = msg.active === true
      return tellDocks()
    }
    if (msg.type === "pins") pins = Array.isArray(msg.pins) ? msg.pins : []
    window.__b42?.receive(msg)
    if (msg.type === "show") up({ type: "reveal", y: revealed(pins.find((p) => p.id === msg.id)) })
  }
  wire.on(DOWN, (_e, msg: Down, code: string) => {
    if (!msg || typeof msg !== "object") return
    if (!started) {
      // Only main's "state" carries the code. An "enabled" meant for the document this one
      // replaced (the same frame token) is not it: the owner sends "state" once it hears `join`.
      const on = (msg.type === "state" || msg.type === "enabled") && msg.enabled === true && typeof code === "string" && !!code
      if (!on) {
        if (msg.type === "b42-docks" || msg.type === "mode" || msg.type === "takes" || msg.type === "pins") kept.set(msg.type, msg)
        return
      }
      const replay: Down[] = [{ type: "state", enabled: true }, ...kept.values()]
      kept.clear()
      mount(code)
      for (const m of replay) waiting ? waiting.push(m) : handle(m)
      if (msg.type === "state") return
    }
    if (waiting) waiting.push(msg)
    else handle(msg)
  })
  window.addEventListener("pagehide", () => up({ type: "leave" }), { once: true })
  const join = () => up({ type: "join", path })
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", join, { once: true })
  else join()
}

/** Where the pin's element will be in this window once the overlay's own "show" has scrolled it
 *  (a third of the way down, as far as the document lets it go). */
function revealed(pin: Pin | undefined): number | null {
  if (!pin?.selector) return null
  let el: Element | null = null
  try {
    el = document.querySelector(pin.selector)
  } catch {
    return null
  }
  if (!el) return null
  const y = el.getBoundingClientRect().top + window.scrollY
  const most = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
  const to = Math.min(most, Math.max(0, y - window.innerHeight / 3))
  return y - to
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

/** A y in `frame`'s window, in the top window's: through every frame it is in (each one's
 *  border, padding and scale, as overlay/src/frames.js does). */
function topY(frame: HTMLIFrameElement, y: number) {
  for (let f: Element | null | undefined = frame; f; f = f.ownerDocument.defaultView?.frameElement) {
    const r = f.getBoundingClientRect()
    const el = f as HTMLElement
    const sy = r.height / el.offsetHeight || 1
    const pad = parseFloat(f.ownerDocument.defaultView?.getComputedStyle(f).paddingTop ?? "0") || 0
    y = r.top + (el.clientTop + pad) * sy + y * sy
  }
  return y
}

type Child = {
  frame: HTMLIFrameElement
  token: string
  busy: boolean
  mounted: boolean
  /** Its unsent edits, as its last "mode" said. */
  edits: number
  /** Its canvas notes, for "edits". */
  sent: Set<string>
  /** The pins it was last sent, as JSON (none goes twice). */
  pins: string
  /** A "show" went to it: its "reveal" is waited for (and no other is taken). */
  showing: boolean
}

/** One answer that waits for several: `need` holds `${who}@${reply}`. */
type Wait = { need: Set<string>; replies: Map<string, string>; timer: ReturnType<typeof setTimeout>; done: (w: Wait) => void }

/** A note whose picture is being taken: who holds it, and who was held out of it. */
type Capture = { owner: string; held: string[]; timer: ReturnType<typeof setTimeout> }

const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.min(100000, Math.max(0, Math.floor(n))) : 0)

// Each isolated email keeps its DOM, selection and undo stack. Only the active
// document drives the inspector. Only the top preload speaks to the host.
export function routeSrcdocs(send: (json: string) => void, wire: Wire = ipcRenderer, wait = WAIT_MS) {
  const children = new Map<string, Child>()
  let active: Child | undefined
  let pins: Pin[] = []
  /** Which email each pin was placed in (pins not here are the top document's). */
  let pinIn = new Map<string, Child>()
  const unplaced = new Map<string, string[]>()
  function placement(who: string, ids: string[]) {
    unplaced.set(who, ids)
    const all = []
    for (const [source, missing] of unplaced)
      for (const id of missing) if ((pinIn.get(id)?.token ?? "top") === source) all.push(id)
    send(JSON.stringify({ type: "pins-placement", unplaced: all }))
  }
  let enabled = false
  let mode: Extract<HostMessage, { type: "mode" }> = { type: "mode", mode: "notes" }
  let takes: Extract<HostMessage, { type: "takes" }> | undefined
  let topEdits = 0
  let told = ""
  /** The docks the host draws, once it has said (until then the top hears nothing from here). */
  let hosted: Pane[] | undefined
  let seq = 0
  let hostHeld = false
  const waits = new Map<string, Wait>()
  const captures = new Map<string, Capture>()
  const top = () => window.__b42
  function down(c: Child, msg: Down) {
    // Main includes the bundle with the first enabled state only.
    if (!c.mounted && (msg.type === "state" || msg.type === "enabled") && msg.enabled) {
      c.mounted = true
      msg = { type: "state", enabled: true }
    }
    wire.send(DOWN, c.token, msg)
  }
  const layers = () => ["top", ...[...children.values()].filter((c) => c.mounted).map((c) => c.token)]
  const whole: HostMessage = { type: "panel", panel: "canvas", act: { type: "whole" } }

  // ── one answer from many ──────────────────────────────────────────────────────────────────
  function gather(need: string[], done: (w: Wait) => void) {
    const w: Wait = { need: new Set(need), replies: new Map(), done, timer: undefined! }
    const finish = () => {
      clearTimeout(w.timer)
      for (const k of w.need) waits.delete(k)
      w.need.clear()
      done(w)
    }
    w.done = finish
    if (!w.need.size) return finish()
    for (const k of w.need) waits.set(k, w)
    w.timer = setTimeout(finish, wait)
  }
  /** An answer came. False when nothing waited for it. */
  function arrived(who: string, reply: string, json?: string) {
    const k = `${who}@${reply}`
    const w = waits.get(k)
    if (!w) return false
    waits.delete(k)
    w.need.delete(k)
    if (json !== undefined) w.replies.set(who, json)
    if (!w.need.size) w.done(w)
    return true
  }
  /** Everyone gone from a document stops being waited for. */
  function gone(who: string) {
    for (const [k, w] of [...waits]) {
      if (!k.startsWith(`${who}@`)) continue
      waits.delete(k)
      w.need.delete(k)
      if (!w.need.size) w.done(w)
    }
  }
  const tell = (who: string, msg: Down) => {
    if (who === "top") top()?.receive(msg as HostMessage)
    else {
      const c = children.get(who)
      if (c) down(c, msg)
    }
  }
  /** Out of the picture, or back: the documents `who`, each with its own "frame". */
  function hold(who: string[], on: boolean, id: string) {
    for (const w of who) {
      // Finishing one picture must not release a layer another picture still needs.
      const held = on || hostHeld || [...captures.values()].some((c) => c.held.includes(w))
      tell(w, { type: "frame", id, hold: held })
    }
  }

  // ── focus: which document has the inspector ───────────────────────────────────────────────
  function topDocks() {
    if (hosted) top()?.receive({ type: "docks", hosted: active ? hosted.filter((p) => p !== "canvas") : hosted })
  }
  const childDocks = (c: Child): Down => ({ type: "b42-docks", hosted: (hosted ?? []).filter((p) => p === "canvas"), active: c === active })
  function focus(next?: Child) {
    if (active === next) return
    const was = active
    active = next
    if (was && children.has(was.token)) down(was, childDocks(was))
    if (next) down(next, childDocks(next))
    topDocks()
    if (!next) top()?.receive(whole)
  }
  const input = (e: PointerEvent) => { if (e.isTrusted) focus() }
  window.addEventListener("pointerdown", input, true)

  // ── mode, with every document's edits ─────────────────────────────────────────────────────
  function tellMode(always: boolean) {
    let edits = topEdits
    for (const c of children.values()) edits += c.edits
    const key = `${mode.mode}|${!!mode.brush}|${edits}`
    if (!always && key === told) return
    told = key
    send(JSON.stringify({ type: "mode", mode: mode.mode ?? "notes", brush: !!mode.brush, edits }))
  }

  // ── emails coming and going ───────────────────────────────────────────────────────────────
  function forget(c: Child) {
    if (children.get(c.token) !== c) return
    children.delete(c.token)
    if (unplaced.delete(c.token)) placement("top", unplaced.get("top") ?? [])
    gone(c.token)
    for (const [id, cap] of [...captures]) {
      if (cap.owner === c.token) release(id)
      else cap.held = cap.held.filter((w) => w !== c.token)
    }
    if (active === c) focus()
    if (c.edits) tellMode(false)
    // Its pins go back to the top document, which shows them where they were made.
    if ([...pinIn.values()].includes(c)) top()?.receive({ type: "pins", pins: placePins() })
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
    const placed = new Map<string, Child>()
    for (const c of children.values()) {
      const prefix = top()?.framePrefix(c.frame)
      const local: Pin[] = []
      if (prefix) {
        outer = outer.filter((p) => {
          if (!p.selector?.startsWith(prefix)) return true
          local.push({ ...p, selector: p.selector.slice(prefix.length), at: undefined })
          placed.set(p.id, c)
          return false
        })
      }
      const json = JSON.stringify(local)
      if (json !== c.pins) {
        c.pins = json
        down(c, { type: "pins", pins: local })
      }
    }
    pinIn = placed
    return outer
  }
  function broadcast(msg: Down) {
    for (const c of children.values()) down(c, msg)
  }

  // ── a note's picture: the documents it is not in are held out of it ───────────────────────
  function capture(owner: string, id: string, json: string) {
    const held = layers().filter((w) => w !== owner)
    const shown = `${OWN}n${++seq}`
    gather(held.map((w) => `${w}@f:${shown}`), () => send(json))
    hold(held, true, shown)
    const old = captures.get(id)
    if (old) clearTimeout(old.timer)
    // A host that never says "captured": each overlay gives itself back after 5 s.
    captures.set(id, { owner, held, timer: setTimeout(() => captures.delete(id), 10000) })
  }
  function release(id: string) {
    const cap = captures.get(id)
    if (!cap) return
    captures.delete(id)
    clearTimeout(cap.timer)
    hold(cap.held, false, `${OWN}r${++seq}`)
    return cap.owner
  }

  wire.on(UP, (_e, token: string, msg: Up) => {
    if (typeof token !== "string" || !msg || typeof msg !== "object") return
    // (a removed email's "leave" never comes: main drops what a detached frame says)
    if (children.size) prune()
    if (msg.type === "join") {
      if (!Array.isArray(msg.path) || msg.path.length > 32 || !msg.path.every((i) => Number.isInteger(i) && i >= 0)) return
      const frame = owner(msg.path)
      if (!frame) return
      prune()
      for (const c of [...children.values()]) if (c.frame === frame || c.token === token) forget(c)
      const child: Child = { frame, token, busy: false, mounted: false, edits: 0, sent: new Set(), pins: "", showing: false }
      children.set(token, child)
      down(child, { type: "state", enabled })
      down(child, childDocks(child))
      down(child, mode)
      if (takes) down(child, takes)
      if (pins.length) top()?.receive({ type: "pins", pins: placePins() })
      return
    }
    const c = children.get(token)
    if (!c) return
    if (msg.type === "leave" || !c.frame.isConnected) return forget(c)
    switch (msg.type) {
      case "pins-placement":
        return placement(token, msg.unplaced)
      case "focus":
        return focus(c)
      case "busy":
        c.busy = msg.busy === true
        return
      case "reveal": {
        if (!c.showing) return
        c.showing = false
        const y = typeof msg.y === "number" && Number.isFinite(msg.y) && Math.abs(msg.y) < 1e6 ? msg.y : null
        if (y === null) return c.frame.scrollIntoView({ block: "center", behavior: "smooth" })
        const at = topY(c.frame, y) + window.scrollY
        return window.scrollTo({ top: Math.max(0, at - window.innerHeight / 3), behavior: "smooth" })
      }
      case "frame-shown":
        arrived(token, `f:${String(msg.id)}`, JSON.stringify(msg))
        return
      case "edits-shown":
        arrived(token, `e:${String(msg.id)}:${msg.show === true}`, JSON.stringify(msg))
        return
      case "mode": {
        c.edits = count(msg.edits)
        // The email pressed in last switches the mode for all; the top document says it then.
        if (active === c && (msg.mode !== mode.mode || !!msg.brush !== !!mode.brush)) top()?.receive({ type: "mode", mode: msg.mode, brush: !!msg.brush })
        return tellMode(false)
      }
      case "panel":
        if (active !== c) return
        break
      // (The right-click menu is the one inspector's: the document whose dock draws it.)
      case "element-menu":
        if (active !== c) return
        break
      case "note": {
        if (!msg.note || typeof msg.note !== "object" || typeof msg.note.id !== "string") return
        top()?.liftNote(c.frame, msg.note)
        if (msg.note.edits || msg.note.css) c.sent.add(msg.note.id)
        return capture(token, msg.note.id, JSON.stringify(msg))
      }
      default:
        if (!FROM_EMAIL.has(msg.type)) return
    }
    send(JSON.stringify(msg))
  })

  return {
    focusPage: () => focus(),
    outgoing(json: string, msg: PageMessage = JSON.parse(json)) {
      if (children.size) prune()
      switch (msg.type) {
        case "pins-placement":
          return placement("top", msg.unplaced)
        case "mode": {
          const next = { type: "mode", mode: msg.mode, brush: !!msg.brush } as const
          if (next.mode !== mode.mode || next.brush !== !!mode.brush) broadcast(next)
          mode = next
          topEdits = count(msg.edits)
          return tellMode(true)
        }
        case "frame-shown":
          if (arrived("top", `f:${msg.id}`, json) || msg.id.startsWith(OWN)) return
          break
        case "edits-shown":
          if (arrived("top", `e:${msg.id}:${msg.show === true}`, json)) return
          break
        case "note":
          if (children.size) return capture("top", msg.note.id, json)
          break
        case "panel":
          if (active && msg.panel === "canvas") return
          break
      }
      send(json)
    },
    incoming(json: string) {
      const msg: HostMessage = JSON.parse(json)
      prune()
      switch (msg.type) {
        case "state":
        case "pins":
          pins = msg.pins ?? []
          if (children.size) msg.pins = placePins()
          else pinIn = new Map()
          if (msg.type === "pins") break
        // falls through: "state" says whether review is on
        case "enabled":
          enabled = msg.enabled
          broadcast({ type: "enabled", enabled })
          break
        case "docks":
          hosted = Array.isArray(msg.hosted) ? msg.hosted : []
          for (const c of children.values()) down(c, childDocks(c))
          return topDocks()
        case "panel":
          if (msg.panel === "canvas" && active) return down(active, msg)
          break
        case "takes":
          takes = msg
          broadcast(msg)
          break
        case "peek":
          broadcast(msg)
          break
        case "show": {
          const c = pinIn.get(msg.id)
          if (!c || !children.has(c.token)) break
          c.showing = true
          return down(c, msg)
        }
        case "captured": {
          const who = release(msg.id)
          if (who && who !== "top") return tell(who, msg)
          break
        }
        case "frame": {
          if (typeof msg.hold === "boolean") hostHeld = msg.hold
          if (!children.size) break
          // The host's picture is of the whole window: every email's layer goes too, and it
          // hears once, with the top document's window, when all of them have.
          const key = `f:${msg.id}`
          const all = layers()
          gather(all.map((w) => `${w}@${key}`), (w) => {
            const reply = w.replies.get("top")
            if (reply) send(reply)
          })
          // (a layer a note's picture still holds out is not given back by the host's)
          if (typeof msg.hold === "boolean") hold([...children.keys()], msg.hold, msg.id)
          else broadcast({ type: "frame", id: msg.id })
          break
        }
        case "edits": {
          if (!children.size) break
          const show = msg.show === true
          const c = [...children.values()].find((x) => x.sent.has(msg.id))
          if (show) c?.sent.delete(msg.id)
          const owner = c ? c.token : "top"
          const others = layers().filter((w) => w !== owner)
          const shown = `${OWN}e${++seq}`
          gather([`${owner}@e:${msg.id}:${show}`, ...others.map((w) => `${w}@f:${shown}`)], (w) => {
            const reply = w.replies.get(owner)
            if (reply) send(reply)
          })
          // The batch's own document switches it; the others' layers leave the picture with it.
          hold(others, !show, shown)
          return tell(owner, msg)
        }
      }
      top()?.receive(msg)
    },
    busy: () => {
      prune()
      return [...children.values()].some((c) => c.busy)
    },
  }
}
