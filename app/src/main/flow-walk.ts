// Brings the page under review to a step of a flow (Page.walk): the address loaded anew, then a
// few presses, each on the element a label names, as a person would follow them.
//
// It presses things in the reviewer's own page, signed in as they are, on an agent's word, so:
//   · only an element whose own name is the label, whole, is pressed, never one that has it among
//     other words ("More" is not "Delete more"), and only once it is there to be pressed: shown,
//     enabled, still, and with nothing over it;
//   · what sends a form, leads to another site, or is risky (riskyClick) by another name than the
//     label, is not pressed: `stopped`. That goes for what acts on the press: the button a word is
//     in, the control a label is for, the link's address. Labels that are risky never come this far (stopsAt in
//     shared/flow.ts, main/flow.ts) unless the reviewer said so (`asked`);
//   · on the site it began on: a press that led to another one is the last.
//
// The presses are made in the overlay's isolated world: the page's own handlers run, its scripts
// see nothing else of this. They are events made by script, which the page may tell from a
// person's (isTrusted); what a browser allows only to a person (a file picker, the clipboard) does
// not open. Frames within the page are not looked into.
import type { WebContents } from "electron"
import { riskyAddress, riskyClick } from "../shared/flow"

type Box = { x: number; y: number; width: number; height: number }
/** See Page.walk. `stopped`: the place among `clicks` of the one that was not pressed. */
export type Walked = { look?: Box; missing?: string; stopped?: number }
/** `origin`: the site's; without it, that of the page as it is once loaded. */
export type WalkTo = { url?: string; origin?: string; clicks: string[]; look: string; asked?: boolean }
type About = { names: string[]; sends: boolean; away: boolean; path: string }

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

/** In the page: { find, press }, made once per document (walkPage's `page`).
 *  `find(label, loose)`. `loose`: a part of a text will do, and any element (for `look`); else only
 *  what can be pressed, by its whole name. Keeps the element as `globalThis.__b42Found`, and gives
 *  { box, about }: what a press of it would do (`About`), by what acts on the press and not by the
 *  element alone: the button it is a part of, the control a label is for, the link it is in.
 *  `press(label, about, home)`: presses it, if it is found again, is still all that main saw, and
 *  the page is still on the site. False when it is not: nothing was pressed.
 *
 *  A label is looked for ten times a second, in pages of any size, and what an element reads
 *  (innerText) is dear: it has the page laid out, and goes through all that is in the element. So
 *  it is asked last, and only of what is around a text with the label's letters (`texts`). */
const PAGE = `(() => {
  const plain = (t) => (t || "").replace(/\\s+/g, " ").trim().toLowerCase()
  const PRESS = 'a[href], button, summary, label, [popovertarget], [onclick], input[type="button"], input[type="submit"], input[type="reset"], input[type="image"], input[type="checkbox"], input[type="radio"], [role="button"], [role="link"], [role="tab"], [role="option"], [role="switch"], [role="checkbox"], [role="radio"], [role^="menuitem"], [role="treeitem"]'
  /** The names an element has without what it reads, its labels and its pictures. */
  const own = (e) => {
    const by = (e.getAttribute("aria-labelledby") || "").split(/\\s+/).map((id) => id && e.getRootNode().getElementById?.(id)?.textContent).join(" ")
    const value = e.tagName === "INPUT" && /^(button|submit|reset)$/.test(e.type) ? e.value : ""
    return [e.getAttribute("aria-label"), by, value, e.getAttribute("title"), e.getAttribute("alt"), e.getAttribute("placeholder")]
  }
  const OWN = "[aria-label], [aria-labelledby], [title], [alt], [placeholder], input"
  const PICS = "img[alt], svg title"
  const pic = (p) => p.getAttribute("alt") || p.textContent
  const names = (e) => [...own(e), e.innerText, ...[...(e.labels || [])].map((l) => l.innerText), ...[...e.querySelectorAll(PICS)].map(pic)].map(plain).filter(Boolean)
  const about = (e) => {
    const all = new Set([e, e.closest(PRESS), e.control, e.closest("label")?.control].filter(Boolean))
    const said = [...all].flatMap(names)
    for (const x of all) for (const id of (x.getAttribute("aria-describedby") || "").split(/\\s+/)) if (id) said.push(plain(x.getRootNode().getElementById?.(id)?.textContent))
    // A plain element, the page's handler on it or on something around it: what is around it is heard too, while that is a button's worth of words.
    if (!e.closest(PRESS)) for (let up = e.parentElement; up && up !== document.body; up = up.parentElement) { const t = plain(up.innerText); if (t.length > 60) break; said.push(t) }
    const sends = [...all, e.closest("button, input")].some((x) => x?.form && /^(submit|image|reset)$/.test(x.type || ""))
    const link = e.closest("a[href]")
    let away = false, path = ""
    try { if (link) { const to = new URL(link.href); away = /^https?:$/.test(to.protocol) && to.origin !== location.origin; path = decodeURI(to.pathname + to.search) } } catch {}
    return { names: [...new Set(said)].filter(Boolean), sends, away, path }
  }
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && (e.checkVisibility ? e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) : true) }
  /** A text's letters alone: the same in the document and as it is read, whatever case CSS puts it
   *  in (which takes accents off, too) and wherever its lines break. */
  const letters = (t) => t.normalize("NFKD").replace(/[\\s\\p{M}\\p{Cf}]+/gu, "").toLowerCase().toUpperCase()
  const range = document.createRange()
  /** These read all there is to choose in them, shown or not, and nothing else. */
  const CHOICE = "select, option"
  /** Surely a part of what the elements around it read. (Of a text right in a closed <details>, a
   *  progress bar or an element with a shadow root that can't be told by what it is in.) */
  const read = (text) => {
    const e = text.parentElement
    if (!e || e.shadowRoot || e.tagName === "DETAILS" || e.closest(CHOICE) || !e.checkVisibility({ visibilityProperty: true })) return false
    range.selectNodeContents(text)
    return range.getClientRects().length > 0
  }
  /** Each place in this root where the letters of \`want\` come one after another, in one text or
   *  over several, with nothing between them that is surely read: the innermost element around it,
   *  and the first text it may begin in. What reads \`want\` is one of these elements or around
   *  one. \`whole\`: of texts with no other letters. */
  const texts = (root, want, whole) => {
    const found = new Map()
    // How many of the letters are behind us, and the texts they may have begun in, from the first to
    // the last (whose element all the others' are around).
    let open = new Map()
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let i = 0, text; (text = walk.nextNode()); i++) {
      if (/^(SCRIPT|STYLE)$/.test(text.parentNode.nodeName)) continue
      const has = letters(text.data)
      if (!has) continue
      const next = new Map()
      const put = (n, { first, last }) => {
        const as = next.get(n)
        next.set(n, { first: as?.first.i < first.i ? as.first : first, last: as?.last.i > last.i ? as.last : last })
      }
      const end = ({ first, last }) => {
        let e = text.parentElement
        while (e && !e.contains(last.text)) e = e.parentElement
        if (e && !(found.get(e)?.i < first.i)) found.set(e, first)
      }
      const here = { text, i }, began = { first: here, last: here }
      if (whole ? has === want : has.includes(want)) end(began)
      for (const [n, from] of open) {
        const rest = want.slice(n)
        if (whole ? has === rest : has.startsWith(rest)) end(from)
        else if (rest.startsWith(has)) put(n + has.length, from)
      }
      for (let k = Math.min(want.length - 1, has.length); k > 0 && !(whole && k < has.length); k--) if (has[has.length - k] === want[0] && has.endsWith(want.slice(0, k))) put(k, began)
      if (open.size && !read(text)) for (const [n, from] of open) put(n, from)
      open = next
    }
    return found
  }
  /** Those with none of the others in them. */
  const innermost = (some) => {
    const around = new Set()
    for (const e of some) for (let up = e.parentElement; up && !around.has(up); up = up.parentElement) around.add(up)
    return some.filter((e) => !around.has(e))
  }
  const find = (label, loose) => {
    const want = plain(label)
    const all = [], roots = []
    const into = (root) => { roots.push(root); for (const e of root.querySelectorAll("*")) { if (/^(SCRIPT|STYLE|B42-REVIEW|B42-MARKS)$/.test(e.tagName)) continue; all.push(e); if (e.shadowRoot) into(e.shadowRoot) } }
    into(document)
    // What has the label for a name, and what has it in one. (Of the latter, when it is around
    // another that is shown, maybe not all: the innermost is wanted.)
    const named = new Set(), within = new Set()
    const hear = (e, name) => { if (name === want) named.add(e); if (loose && name.includes(want)) within.add(e) }
    const said = new Map()
    for (const root of want ? roots : []) {
      for (const e of root.querySelectorAll(OWN)) for (const name of own(e)) if (name) hear(e, plain(name))
      for (const p of root.querySelectorAll(PICS)) {
        const name = plain(pic(p))
        if (name.includes(want)) for (let up = p.parentElement; up; up = up.parentElement) hear(up, name)
      }
      for (const [e, first] of texts(root, letters(want), !loose)) {
        for (let by = e.closest("label"); by; by = by.parentElement?.closest("label")) if (by.control) hear(by.control, plain(by.innerText))
        for (let up = e; up; up = up.parentElement) {
          const chosen = up.parentElement?.closest(CHOICE)
          // (Nothing around what is not displayed reads it.)
          if (!chosen && getComputedStyle(up).display === "none") break
          if (!said.has(up)) said.set(up, plain(up.innerText))
          const name = said.get(up)
          hear(up, name)
          // Around it is only more of the same. (What has no box of its own may read what is hidden in it.)
          if (!chosen && name.length > want.length && up.checkVisibility() && (!loose || (name.includes(want) ? shown(up) : up.contains(first.text)))) break
        }
      }
    }
    const those = (some) => all.filter((e) => some.has(e))
    let found
    if (loose) {
      // (Not what is there for a screen reader alone: a pixel of it, or off the page.)
      const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2 && r.right + scrollX > 0 && r.bottom + scrollY > 0 }
      // (The innermost: an element's text is in everything around it, also one that is not seen.)
      const fits = (some) => innermost(those(some).filter(shown)).find(seen)
      found = fits(named) || fits(within)
    } else {
      const hit = (e, r) => {
        const x = r.x + r.width / 2, y = r.y + r.height / 2
        let at = document.elementFromPoint(x, y)
        while (at?.shadowRoot) { const inner = at.shadowRoot.elementFromPoint(x, y); if (!inner || inner === at) break; at = inner }
        return !!at && (e.contains(at) || [...(e.labels || [])].some((l) => l.contains(at)))
      }
      const over = (e) => {
        e.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" })
        // (A link over two lines has its middle beside its words: each line's is tried.)
        return getComputedStyle(e).pointerEvents !== "none" && [e.getBoundingClientRect(), ...[...e.getClientRects()].slice(0, 4)].some((r) => hit(e, r))
      }
      const can = (e) => !e.closest('[aria-disabled="true"], [inert]') && !e.closest("button, input, fieldset, a, [role]")?.matches(":disabled") && !e.control?.matches(":disabled")
      const press = those(named).filter((e) => e.matches(PRESS) && shown(e))
      // (A page that puts its handler on a plain element: the innermost with that text.)
      const rest = press.length ? [] : innermost(those(named).filter(shown))
      found = [...press, ...rest].filter(can).find(over)
    }
    globalThis.__b42Found = found
    if (!found) return null
    const r = found.getBoundingClientRect()
    return { box: { x: r.x, y: r.y, width: r.width, height: r.height }, about: about(found) }
  }
  const press = (label, was, home) => {
    if (location.origin !== home || JSON.stringify(find(label, false)?.about) !== JSON.stringify(was)) return false
    const e = globalThis.__b42Found
    const same = () => e.isConnected && JSON.stringify(about(e)) === JSON.stringify(was)
    // Once this answer is on its way (a press may end the document). In the order a mouse makes
    // them: some menus open on the way down.
    setTimeout(() => {
      const r = e.getBoundingClientRect()
      const at = { bubbles: true, cancelable: true, composed: true, view: window, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2, button: 0 }
      const pointer = (type, more) => e.dispatchEvent(new PointerEvent(type, { ...at, pointerId: 1, pointerType: "mouse", isPrimary: true, ...more }))
      const mouse = (type, more) => e.dispatchEvent(new MouseEvent(type, { ...at, ...more }))
      pointer("pointerover"); mouse("mouseover"); pointer("pointermove"); mouse("mousemove")
      // (A page can make another button of it as the pointer comes: that one was not looked at.)
      if (!same()) return
      pointer("pointerdown", { buttons: 1 }); mouse("mousedown", { buttons: 1, detail: 1 })
      e.focus?.({ preventScroll: true })
      pointer("pointerup"); mouse("mouseup", { detail: 1 })
      if (same()) e.click ? e.click() : mouse("click", { detail: 1 })
    }, 0)
    return true
  }
  return { find, press }
})()`

/** In the page: resolves once its document is there and nothing has changed in it for a while. (A
 *  clock that ticks for ever takes the whole of `settleMost`. By what it changes it can't be told
 *  from a sheet sliding in, or a page still being made, which are to be waited for.) */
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
  type Found = { box: Box; about: About }
  /** Asks the document's own PAGE, which it gets with the first question. */
  const page = async <T>(call: string): Promise<T | undefined> => {
    const answer = await ask<T | "new">(`globalThis.__b42Walk ? __b42Walk.${call} : "new"`)
    return answer === "new" ? ask<T>(`(globalThis.__b42Walk = ${PAGE}).${call}`) : answer
  }
  const find = (label: string, loose: boolean) => page<Found | null>(`find(${JSON.stringify(label)}, ${loose})`)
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

  const home = to.origin ?? originOf(wc.getURL())
  for (const [i, label] of to.clicks.entries()) {
    // (One that is another by the time it is pressed is looked at again, a few times.)
    for (let tries = 0, done = false; !done; tries++) {
      if (tries === 3 || originOf(wc.getURL()) !== home) return { missing: label }
      const found = await still(label, false, walkTiming.find)
      if (!found) return { missing: label }
      const { names, sends, away, path } = found.about
      if (!to.asked && (sends || away || names.some(riskyClick) || riskyAddress(path))) return { stopped: i }
      done = !!(await page<boolean>(`press(${JSON.stringify(label)}, ${JSON.stringify(found.about)}, ${JSON.stringify(home)})`))
    }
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
