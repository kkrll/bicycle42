// A colour read by the window's own engine, for the strings the page said no numbers for (what a
// value was, a value typed here, the mock's): any CSS colour as OKLCH, not cut to sRGB. The page's
// own reading (Token.lch in overlay/protocol-tokens.ts) comes first wherever there is one: this is
// the window's engine, with the window's colour scheme and none of the page's variables.
import type { Lch } from "../../../overlay/protocol-tokens"

let probe: HTMLElement | undefined
const read = new Map<string, Lch | null>()
const MOST = 2000

/** `oklch(0.57 0.19 145 / 0.5)` as the engine says a computed colour: its numbers. */
function numbers(said: string): Lch | null {
  const m = /^oklch\(([^)]+)\)$/.exec(said.trim())
  if (!m) return null
  const [l, c, h, , a] = m[1]!.split(/\s+/)
  // (A part the colour has none of is "none": 0. Lightness and alpha may be said in percent.)
  const n = (x: string | undefined, whole = 1) => (x === undefined || x === "none" ? 0 : x.endsWith("%") ? (parseFloat(x) / 100) * whole : parseFloat(x))
  const out: Lch = [n(l), n(c, 0.4), n(h), a === undefined ? 1 : n(a)]
  if (out.some((x) => !Number.isFinite(x))) return null
  // (A grey has no chroma: what is left of it after the engine's arithmetic is none.)
  if (out[1] < 2e-4) out[1] = 0
  return out
}

/** Any CSS colour as OKLCH, or null for what is none (or holds a variable: the window has not the
 *  page's). */
export function lchOfCss(css: string): Lch | null {
  const key = css.trim()
  const known = read.get(key)
  if (known !== undefined) return known
  let lch: Lch | null = null
  if (key && !/var\(|currentcolor/i.test(key)) {
    if (!probe) {
      probe = document.createElement("i")
      probe.setAttribute("aria-hidden", "true")
      // (Its colour is the one written, whatever colours the system forces on the window's own.)
      probe.style.cssText = "position:fixed;width:0;height:0;visibility:hidden;pointer-events:none;forced-color-adjust:none"
      document.documentElement.append(probe)
    }
    // (Emptied first: a value the engine does not take leaves what was there, the colour before.)
    probe.style.color = ""
    probe.style.color = `oklch(from ${key} l c h)`
    if (probe.style.color) lch = numbers(getComputedStyle(probe).color)
  }
  // (The oldest goes first: a Map keeps the order its keys came in.)
  if (read.size >= MOST) read.delete(read.keys().next().value!)
  read.set(key, lch)
  return lch
}
