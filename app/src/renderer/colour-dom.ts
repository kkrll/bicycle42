// A colour read by the window's own engine, for the strings the page said no numbers for (what a
// value was, a value typed here, the mock's): any CSS colour as OKLCH, not cut to sRGB. The page's
// own reading (Token.lch in overlay/protocol-tokens.ts) comes first wherever there is one: this is
// the window's engine, with the window's colour scheme and none of the page's variables.
import type { Lch } from "../../../overlay/protocol-tokens"
import { toOklch } from "./colour"

let probe: HTMLElement | undefined
const read = new Map<string, Lch | null>()
const MOST = 2000

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const RGB_FN = /^rgba?\(\s*([^)]+?)\s*\)$/i
// (A digit has to follow the point, as CSS has it: `255.` is no number.)
const NUM = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i
const PCT = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?%$/i

const clamp01 = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x)
const lchFromSrgb = (r: number, g: number, b: number, a: number): Lch => {
  const o = toOklch({ r, g, b, a: 1 })
  // (A grey has no chroma: match the engine probe's 2e-4 threshold.)
  return [o.l, o.c < 2e-4 ? 0 : o.c, o.c < 2e-4 ? 0 : o.h, a]
}

/** Pure-JS fast path for `#hex` (3/4/6/8-digit) and `rgb()` / `rgba()` (legacy comma and modern
 *  space/slash syntaxes) so common colours never touch the DOM probe or `getComputedStyle`. */
function parseFast(key: string): Lch | null {
  const c0 = key.charCodeAt(0)
  if (c0 === 35 /* '#' */) {
    const m = HEX.exec(key)
    if (!m) return null
    const h = m[1]!
    if (h.length === 3 || h.length === 4) {
      const r = (parseInt(h[0]!, 16) * 17) / 255
      const g = (parseInt(h[1]!, 16) * 17) / 255
      const b = (parseInt(h[2]!, 16) * 17) / 255
      const a = h.length === 4 ? (parseInt(h[3]!, 16) * 17) / 255 : 1
      return lchFromSrgb(r, g, b, a)
    }
    const r = parseInt(h.slice(0, 2), 16) / 255
    const g = parseInt(h.slice(2, 4), 16) / 255
    const b = parseInt(h.slice(4, 6), 16) / 255
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
    return lchFromSrgb(r, g, b, a)
  }
  if (c0 !== 114 /* 'r' */ && c0 !== 82 /* 'R' */) return null
  const m = RGB_FN.exec(key)
  if (!m) return null
  const body = m[1]!
  const hasComma = body.includes(",")
  const hasSlash = body.includes("/")
  if (hasComma && hasSlash) return null
  let channels: string[]
  let alphaStr: string | undefined
  if (hasComma) {
    const parts = body.split(",").map((s) => s.trim())
    if (parts.length !== 3 && parts.length !== 4) return null
    channels = parts.slice(0, 3)
    alphaStr = parts[3]
    // Legacy comma syntax forbids mixing numbers and percentages in RGB channels.
    const allPct = channels.every((p) => PCT.test(p))
    const allNum = !allPct && channels.every((p) => NUM.test(p))
    if (!allPct && !allNum) return null
  } else {
    const halves = body.split("/")
    if (halves.length > 2) return null
    channels = halves[0]!.trim().split(/\s+/)
    if (channels.length !== 3) return null
    if (halves.length === 2) {
      alphaStr = halves[1]!.trim()
      if (!alphaStr) return null
    }
    if (!channels.every((p) => NUM.test(p) || PCT.test(p))) return null
  }
  let a = 1
  if (alphaStr !== undefined) {
    if (PCT.test(alphaStr)) a = clamp01(parseFloat(alphaStr) / 100)
    else if (NUM.test(alphaStr)) a = clamp01(parseFloat(alphaStr))
    else return null
  }
  const ch = (s: string) => (s.endsWith("%") ? clamp01(parseFloat(s) / 100) : clamp01(parseFloat(s) / 255))
  return lchFromSrgb(ch(channels[0]!), ch(channels[1]!), ch(channels[2]!), a)
}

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
    lch = parseFast(key)
    if (lch === null) {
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
  }
  // (The oldest goes first: a Map keeps the order its keys came in.)
  if (read.size >= MOST) read.delete(read.keys().next().value!)
  read.set(key, lch)
  return lch
}
