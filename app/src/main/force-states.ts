import type { WebContents } from "electron"
import { leaseDebugger, type DebuggerLease } from "./debugger-lease"

// ── Edit's states stage: pseudo-classes forced on the overlay's copies ─────────────────────────
// The overlay lays copies of an element beside it (overlay/src/canvas/states.js), each saying in
// `data-b42f` which pseudo-classes it is to show. No script of the page can make an element
// :hover or :focus-visible; Chromium's developer tools can, over the page's debugger, and so does
// this: CSS.forcePseudoState on every element that says so, each time the overlay says "states"
// (its copies are made anew when what is in the element changes; an attribute the page writes is
// copied onto them, and their forced states stay). DOM and CSS are enabled once per lease. Once
// done, page.ts tells the overlay ("states-forced"), which then reads which states look the same.
// The debugger is the page's, shared by lease (debugger-lease.ts) with Preview's finger: off, or
// at the next document, the stage gives its lease back (DOM and CSS turned off first), which
// detaches it only if nothing else holds it. Forced states left behind go with the copies, which
// are taken out of the page.

/** The pseudo-classes a copy may ask for: nothing else is passed on. */
const ALLOWED = new Set(["hover", "active", "focus", "focus-visible", "focus-within", "visited", "target"])
const MARK = "data-b42f"

type Log = (level: "warn", msg: string, data?: Record<string, unknown>) => void

/** The stage's lease on each view's debugger while it is up (debugger-lease.ts), and whether DOM
 *  and CSS are on under it: once per lease, not each time the copies are made. */
type Held = { lease: DebuggerLease; enabled: boolean; navigated: () => void }
const held = new WeakMap<WebContents, Held>()
/** The last run on each view (one at a time). */
const runs = new WeakMap<WebContents, Promise<void>>()
let refusedLogged = false

export function forceStates(wc: WebContents, on: boolean, log: Log): Promise<void> {
  const run = (runs.get(wc) ?? Promise.resolve()).then(() => once(wc, on, log)).catch((err: unknown) => {
    if (!wc.isDestroyed()) log("warn", "page: forcing the states of the stage's copies failed", { error: String(err) })
  })
  runs.set(wc, run)
  return run
}

/** The stage's lease given back: DOM and CSS off first (another may keep the debugger attached,
 *  and their events would reach this process), then released, which detaches it if it was the last. */
async function letGo(wc: WebContents) {
  const h = held.get(wc)
  if (!h) return
  held.delete(wc)
  if (!wc.isDestroyed()) wc.off("did-navigate", h.navigated)
  if (h.enabled && !h.lease.lost) {
    await h.lease.send("CSS.disable").catch(() => undefined)
    await h.lease.send("DOM.disable").catch(() => undefined)
  }
  h.lease.release()
}

async function once(wc: WebContents, on: boolean, log: Log): Promise<void> {
  if (!on || wc.isDestroyed() || wc.isCrashed()) return letGo(wc)
  let h = held.get(wc)
  if (h?.lease.lost) (await letGo(wc), (h = undefined))
  if (!h) {
    let lease: DebuggerLease
    try {
      lease = leaseDebugger(wc.debugger)
    } catch (err) {
      if (!refusedLogged) log("warn", "page: the debugger would not attach, the stage's copies show no states", { error: String(err) })
      refusedLogged = true
      return
    }
    // (a new document has no stage: what was held for this one goes with it)
    const navigated = () => void forceStates(wc, false, log)
    h = { lease, enabled: false, navigated }
    held.set(wc, h)
    wc.once("did-navigate", navigated)
  }
  const d = h.lease
  if (!h.enabled) {
    await d.send("DOM.enable")
    await d.send("CSS.enable")
    h.enabled = true
  }
  const { root } = (await d.send("DOM.getDocument", { depth: 0 })) as { root: { nodeId: number } }
  const { nodeIds } = (await d.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: `[${MARK}]` })) as { nodeIds: number[] }
  for (const nodeId of nodeIds.slice(0, 32)) {
    const { attributes } = (await d.send("DOM.getAttributes", { nodeId })) as { attributes: string[] }
    const i = attributes.indexOf(MARK)
    const said = i >= 0 && i % 2 === 0 ? attributes[i + 1] ?? "" : ""
    const forcedPseudoClasses = [...new Set(said.split(/\s+/).filter((c) => ALLOWED.has(c)))]
    await d.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses })
  }
}
