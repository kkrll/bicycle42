// Brings the page under review to a step of a flow (Page.walk): the address loaded anew, then a
// few presses, each on the element a label names, as a person would follow them.
//
// It presses things in the reviewer's own page, signed in as they are, on an agent's word, so:
//   · only an element whose own name is the label, whole, is pressed, never one that has it among
//     other words ("More" is not "Delete more"), and only once it is there to be pressed: shown,
//     enabled, still, and with nothing over it;
//   · what sends a form, or has a name of its own that is risky (riskyClick) though the label is
//     not, is not pressed: `stopped`. Labels that are risky never come this far (stopsAt in
//     shared/flow.ts, main/flow.ts) unless the reviewer said so (`asked`);
//   · on the site it began on: a press that led to another one is the last.
//
// The presses are made in the overlay's isolated world: the page's own handlers run, its scripts
// see nothing else of this. They are events made by script, which the page may tell from a
// person's (isTrusted); what a browser allows only to a person (a file picker, the clipboard) does
// not open. Frames within the page are not looked into.
import type { WebContents } from "electron"
import { riskyClick } from "../shared/flow"

type Box = { x: number; y: number; width: number; height: number }
/** See Page.walk. */
export type Walked = { look?: Box; missing?: string; stopped?: string }
export type WalkTo = { url?: string; clicks: string[]; look: string; asked?: boolean }

/** Exported so tests can shorten them. Milliseconds. */
export const walkTiming = {
  /** For the address to answer and its document to begin. */
  load: 20_000,
  /** For a label to be there to be pressed. */
  find: 6_000,
  /** For what a step is about, once the page is there: it may well not be on it. */
  look: 1_500,
  /** Between two looks. */
  every: 100,
  /** The page has settled once nothing in it has changed for this long, or after `settleMost`. */
  quiet: 250,
  settleMost: 2_500,
}

/** In the page. `label`: what to find. `loose`: a part of a text will do, and any element (for
 *  `look`); else only what can be pressed, by its whole name. Gives the element found as
 *  `globalThis.__b42Found`, and { box, names, sends } of it. */
const FIND = `(label, loose) => {
  const plain = (t) => (t || "").replace(/\\s+/g, " ").trim().toLowerCase()
  const want = plain(label)
  const all = []
  const into = (root) => { for (const e of root.querySelectorAll("*")) { if (e.tagName === "SCRIPT" || e.tagName === "STYLE") continue; all.push(e); if (e.shadowRoot) into(e.shadowRoot) } }
  into(document)
  const PRESS = 'a[href], button, summary, label, [popovertarget], [onclick], input[type="button"], input[type="submit"], input[type="reset"], input[type="image"], input[type="checkbox"], input[type="radio"], [role="button"], [role="link"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"], [role^="menuitem"], [role="treeitem"]'
  const names = (e) => {
    const by = (e.getAttribute("aria-labelledby") || "").split(/\\s+/).map((id) => id && e.getRootNode().getElementById?.(id)?.textContent).join(" ")
    const value = e.tagName === "INPUT" && /^(button|submit|reset)$/.test(e.type) ? e.value : ""
    const labels = e.labels?.length ? e.labels[0].innerText : ""
    const pic = e.querySelector?.("img[alt], svg title")
    return [e.getAttribute("aria-label"), by, e.innerText, value, labels, e.getAttribute("title"), e.getAttribute("alt"), e.getAttribute("placeholder"), pic && (pic.getAttribute("alt") || pic.textContent)].map(plain).filter(Boolean)
  }
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (e.checkVisibility ? e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true) }
  let found
  if (loose) {
    // (Not what is there for a screen reader alone: a pixel of it, or off the page.)
    const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.right + scrollX > 0 && r.bottom + scrollY > 0 }
    // (The innermost: an element's text is in everything around it, also one that is not seen.)
    const fits = (how) => { const hits = all.filter((e) => names(e).some(how) && shown(e)); return hits.find((e) => seen(e) && !hits.some((o) => o !== e && e.contains(o))) }
    found = fits((n) => n === want) || fits((n) => n.includes(want))
  } else {
    const over = (e) => {
      e.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" })
      const r = e.getBoundingClientRect()
      let at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      while (at?.shadowRoot) { const inner = at.shadowRoot.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); if (!inner || inner === at) break; at = inner }
      return !!at && (e.contains(at) || at.contains(e) || [...(e.labels || [])].some((l) => l.contains(at)))
    }
    const named = all.filter((e) => names(e).includes(want) && shown(e))
    const can = (e) => !e.disabled && e.getAttribute("aria-disabled") !== "true" && !e.closest("[inert]")
    const press = named.filter((e) => e.matches(PRESS) && can(e))
    // (A page that puts its handler on a plain element: the innermost with that text.)
    const rest = press.length || named.some((e) => e.matches(PRESS)) ? [] : named.filter((e) => !named.some((o) => o !== e && e.contains(o)) && can(e))
    found = [...press, ...rest].find(over)
  }
  globalThis.__b42Found = found
  if (!found) return null
  const r = found.getBoundingClientRect()
  const acts = found.closest("button, input") || found
  const sends = !!acts.form && /^(submit|image)$/.test(acts.type || "")
  return { box: { x: r.x, y: r.y, width: r.width, height: r.height }, names: names(found), sends }
}`

/** In the page: presses what FIND found, once this answer is on its way (a press may end the
 *  document). In the order a mouse makes them: some menus open on the way down. */
const PRESS = `() => {
  const e = globalThis.__b42Found
  if (!e?.isConnected) return false
  setTimeout(() => {
    const r = e.getBoundingClientRect()
    const at = { bubbles: true, cancelable: true, composed: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, button: 0 }
    const pointer = (type, more) => e.dispatchEvent(new PointerEvent(type, { ...at, pointerId: 1, pointerType: "mouse", isPrimary: true, ...more }))
    const mouse = (type, more) => e.dispatchEvent(new MouseEvent(type, { ...at, ...more }))
    pointer("pointerover"); mouse("mouseover"); pointer("pointermove"); mouse("mousemove")
    pointer("pointerdown", { buttons: 1 }); mouse("mousedown", { buttons: 1, detail: 1 })
    e.focus?.({ preventScroll: true })
    pointer("pointerup"); mouse("mouseup", { detail: 1 })
    if (e.isConnected) e.click ? e.click() : mouse("click", { detail: 1 })
  }, 0)
  return true
}`

/** In the page: resolves once its document is there and nothing has changed in it for a while. */
const SETTLED = (quiet: number, most: number) => `new Promise((done) => {
  let timer
  const end = () => { clearTimeout(timer); clearTimeout(last); watch.disconnect(); done(true) }
  const again = () => { clearTimeout(timer); timer = setTimeout(() => (document.readyState === "loading" ? again() : end()), ${quiet}) }
  const watch = new MutationObserver(again)
  const last = setTimeout(end, ${most})
  watch.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
  again()
})`

const originOf = (url: string) => {
  try {
    return new URL(url).origin
  } catch {
    return ""
  }
}
const bare = (url: string) => url.split("#")[0]

/** See Page.walk. `world`: the isolated world to work in; `load`: page.ts's own. */
export async function walkPage(wc: WebContents, world: number, load: (url: string) => void, to: WalkTo, signal: AbortSignal): Promise<Walked> {
  const gone = () => wc.isDestroyed() || wc.isCrashed()
  const check = () => {
    signal.throwIfAborted()
    if (gone()) throw new Error("The page closed on the way.")
  }
  const off = new Promise<never>((_, no) => signal.addEventListener("abort", () => no(signal.reason), { once: true }))
  off.catch(() => undefined)
  const sleep = (ms: number) => Promise.race([off, new Promise<void>((done) => setTimeout(done, ms))])
  /** What the page answers, or undefined: a document that ends or hangs meanwhile never does. */
  const ask = async <T>(code: string, ms = 1_000): Promise<T | undefined> => {
    check()
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const answer = await Promise.race([
        off,
        wc.executeJavaScriptInIsolatedWorld(world, [{ code }]).catch(() => undefined),
        new Promise<undefined>((done) => (timer = setTimeout(() => done(undefined), ms))),
      ])
      check()
      return answer as T | undefined
    } finally {
      clearTimeout(timer)
    }
  }
  type Found = { box: Box; names: string[]; sends: boolean }
  const find = (label: string, loose: boolean) => ask<Found | null>(`(${FIND})(${JSON.stringify(label)}, ${loose})`)
  const settled = () => ask(SETTLED(walkTiming.quiet, walkTiming.settleMost), walkTiming.settleMost + 500)
  /** Found twice at the same place: it is not still sliding in. */
  const still = async (label: string, loose: boolean, ms: number): Promise<Found | undefined> => {
    let last: Found | null | undefined
    for (const t0 = Date.now(); ; await sleep(walkTiming.every)) {
      const now = await find(label, loose)
      if (now && last && (["x", "y", "width", "height"] as const).every((k) => Math.abs(now.box[k] - last!.box[k]) < 1)) return now
      last = now
      if (Date.now() - t0 > ms) return undefined
    }
  }

  check()
  if (to.url) await arrive(wc, load, to.url, signal)
  await settled()

  const home = originOf(wc.getURL())
  for (const label of to.clicks) {
    if (originOf(wc.getURL()) !== home) return { missing: label }
    const found = await still(label, false, walkTiming.find)
    if (!found) return { missing: label }
    if (!to.asked && (found.sends || found.names.some(riskyClick))) return { stopped: label }
    if (!(await ask<boolean>(`(${PRESS})()`))) return { missing: label }
    await sleep(walkTiming.every)
    await settled()
  }
  if (!to.look) return {}
  const look = await still(to.look, true, walkTiming.look)
  if (!look) return {}
  await ask(`globalThis.__b42Found?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" })`)
  const box = (await find(to.look, true))?.box
  return box ? { look: box } : {}
}

/** Loads the address, also when the page is at it already: a step begins from a page as it opens.
 *  Resolves once the new document has begun. */
function arrive(wc: WebContents, load: (url: string) => void, url: string, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const end = (err?: unknown) => {
      clearTimeout(timer)
      signal.removeEventListener("abort", aborted)
      if (!wc.isDestroyed()) wc.off("did-navigate", began).off("did-fail-load", failed).off("did-navigate-in-page", within).off("destroyed", closed)
      if (err) reject(err)
      else resolve()
    }
    const aborted = () => end(signal.reason)
    const closed = () => end(new Error("The page closed on the way."))
    const began = () => end()
    const failed = (_e: unknown, code: number, why: string, _url: string, main: boolean) => {
      // (-3: one load gave way to another, which is no failure.)
      if (main && code !== -3) end(new Error(`The page did not load${why ? ` (${why})` : ""}.`))
    }
    // The same address with another #part, or the same one, is no new document: made one.
    const within = (_e: unknown, _url: string, main: boolean) => {
      if (main && bare(wc.getURL()) === bare(url)) wc.reload()
    }
    const timer = setTimeout(() => end(new Error("The page took too long to answer.")), walkTiming.load)
    signal.addEventListener("abort", aborted, { once: true })
    wc.on("did-navigate", began).on("did-fail-load", failed).on("did-navigate-in-page", within).on("destroyed", closed)
    load(url)
  })
}
