import type { WebContents } from "electron"

// ── Edit's states stage: pseudo-classes forced on the overlay's copies ─────────────────────────
// The overlay lays copies of an element beside it (overlay/src/canvas/states.js), each saying in
// `data-b42f` which pseudo-classes it is to show. No script of the page can make an element
// :hover or :focus-visible; Chromium's developer tools can, over the page's debugger, and so does
// this: CSS.forcePseudoState on every element that says so, each time the overlay says "states"
// (its copies are made anew when what is in the element changes; an attribute the page writes is
// copied onto them, and their forced states stay). DOM and CSS are enabled once per attach. Once
// done, page.ts tells the overlay ("states-forced"), which then reads which states look the same.
// Off, a debugger attached here is detached, which takes every forced state with it; one attached
// by someone else is left as it is (its forced states go with the copies, which are taken out of
// the page).

/** The pseudo-classes a copy may ask for: nothing else is passed on. */
const ALLOWED = new Set(["hover", "active", "focus", "focus-visible", "focus-within", "visited", "target"])
const MARK = "data-b42f"

type Log = (level: "warn", msg: string, data?: Record<string, unknown>) => void

/** The views whose debugger was attached here, and the last run on each (one at a time). */
const owned = new WeakSet<WebContents>()
/** The views whose debugger has DOM and CSS on: once per attach, not each time the copies are made. */
const enabled = new WeakSet<WebContents>()
const runs = new WeakMap<WebContents, Promise<void>>()
let refusedLogged = false

export function forceStates(wc: WebContents, on: boolean, log: Log): Promise<void> {
  const run = (runs.get(wc) ?? Promise.resolve()).then(() => once(wc, on, log)).catch((err: unknown) => {
    if (!wc.isDestroyed()) log("warn", "page: forcing the states of the stage's copies failed", { error: String(err) })
  })
  runs.set(wc, run)
  return run
}

async function once(wc: WebContents, on: boolean, log: Log): Promise<void> {
  if (wc.isDestroyed() || wc.isCrashed()) return
  const d = wc.debugger
  if (!on) {
    if (owned.has(wc) && d.isAttached()) {
      owned.delete(wc)
      d.detach()
    }
    return
  }
  if (!d.isAttached()) {
    try {
      d.attach("1.3")
    } catch (err) {
      if (!refusedLogged) log("warn", "page: the debugger would not attach, the stage's copies show no states", { error: String(err) })
      refusedLogged = true
      return
    }
    owned.add(wc)
    d.once("detach", () => void (owned.delete(wc), enabled.delete(wc)))
    // (a new document has no stage: what was attached for this one goes with it)
    wc.once("did-navigate", () => void (owned.has(wc) && d.isAttached() && (owned.delete(wc), d.detach())))
  }
  // (another's debugger: who knows what it turned off since)
  if (!owned.has(wc) || !enabled.has(wc)) {
    await d.sendCommand("DOM.enable")
    await d.sendCommand("CSS.enable")
    enabled.add(wc)
  }
  const { root } = (await d.sendCommand("DOM.getDocument", { depth: 0 })) as { root: { nodeId: number } }
  const { nodeIds } = (await d.sendCommand("DOM.querySelectorAll", { nodeId: root.nodeId, selector: `[${MARK}]` })) as { nodeIds: number[] }
  for (const nodeId of nodeIds.slice(0, 32)) {
    const { attributes } = (await d.sendCommand("DOM.getAttributes", { nodeId })) as { attributes: string[] }
    const i = attributes.indexOf(MARK)
    const said = i >= 0 && i % 2 === 0 ? attributes[i + 1] ?? "" : ""
    const forcedPseudoClasses = [...new Set(said.split(/\s+/).filter((c) => ALLOWED.has(c)))]
    await d.sendCommand("CSS.forcePseudoState", { nodeId, forcedPseudoClasses })
  }
}
