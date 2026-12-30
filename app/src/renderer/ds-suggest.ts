// What the Design system view works out from the variables it was given (ds-space.tsx draws it):
// which names are one ramp, and what the page could do with its variables. No DOM here: a colour
// is the numbers the page's own engine said for it (Token.lch), so all of it runs in a test.
import type { Lch, LooseValue, Token, TokenPair } from "../../../overlay/protocol-tokens"
import { contrast, rgbOfLch, toOklch, write } from "./colour"

/** The colour a token is, as CSS the window can draw. */
export const cssOf = (t: Token) => t.css ?? t.value

// ── families: --sand-0 … --sand-400 are one ramp ────────────────────────────────────────────────
const STEP = /^(.*?)[-_]?(\d+(?:[._]\d+)?)$/
export type Family = { base: string; tokens: Token[] }
/** Names that differ only in a number at the end, three or more: a family, in the numbers'
 *  order. The rest, by name. */
export function families(list: readonly Token[]): { ramps: Family[]; rest: Token[] } {
  const by = new Map<string, Array<{ t: Token; n: number }>>()
  for (const t of list) {
    const m = STEP.exec(t.name)
    if (!m || !m[1] || m[1] === "-" || m[1] === "--") continue
    const at = by.get(m[1]) ?? []
    at.push({ t, n: Number(m[2]!.replace("_", ".")) })
    by.set(m[1], at)
  }
  const ramps: Family[] = []
  const inRamp = new Set<Token>()
  for (const [base, all] of by) {
    if (all.length < 3) continue
    all.sort((a, b) => a.n - b.n)
    ramps.push({ base, tokens: all.map((x) => x.t) })
    for (const x of all) inRamp.add(x.t)
  }
  return { ramps, rest: list.filter((t) => !inRamp.has(t)) }
}
/** A token's step in its family: "400" of --sand-400. */
export const stepOf = (t: Token, base: string) => t.name.slice(base.length).replace(/^[-_]/, "")
/** A family as it is said: `--sand-*`. */
const starOf = (f: Family) => `${f.base}${/^[-_]/.test(f.tokens[0]!.name.slice(f.base.length)) ? "-" : ""}*`

// ── what a value is ─────────────────────────────────────────────────────────────────────────────
/** The variable a written value refers to: `var(--x)`, and `var(--x, fallback)` (the fallback is
 *  what it is where --x is not set, not a value of its own). Anything else, a value with a
 *  `var()` among other things included: none. */
export function aliasName(value: string): string | undefined {
  const v = value.trim()
  const m = /^var\(\s*(--[\w-]+)\s*(?:,|\)$)/.exec(v)
  if (!m) return undefined
  // (The bracket opened first is the one closed last: `var(--a, 0) var(--b)` is two values.)
  let depth = 0
  for (let i = 0; i < v.length; i++) {
    if (v[i] === "(") depth++
    else if (v[i] === ")" && --depth === 0 && i < v.length - 1) return undefined
  }
  return depth === 0 ? m[1] : undefined
}

/** The contrast of text `a` on ground `b` (WCAG 2's ratio, 1…21), each as sRGB shows it. A text
 *  colour that is see-through is laid over the ground first; the ground counts as solid. */
export function contrastOf(a: Lch, b: Lch): number {
  const fg = rgbOfLch(a), bg = rgbOfLch(b)
  const over = (x: number, y: number) => x * fg.a + y * (1 - fg.a)
  return contrast(fg.a < 1 ? { r: over(fg.r, bg.r), g: over(fg.g, bg.g), b: over(fg.b, bg.b), a: 1 } : fg, bg)
}

/** The reviewer has a value of their own in it: it is left out of the advice, which would
 *  otherwise come and go under a slider being dragged. */
const edited = (t: Token) => t.set !== undefined || t.where.some((w) => w.set !== undefined)

// ── palette or use ──────────────────────────────────────────────────────────────────────────────
// A palette's variables are the colours themselves (--grey-100, --tomato-9, --bs-blue); the rest
// name a use (--surface, --button-bg). Told by structure first, since a list of colour words
// never has them all: a step of a ramp is a palette colour whatever the ramp is called
// (--primary-500, --choco-5).
/** A colour's own name (--grey-100, --brand-blue-500). Tailwind's, Radix's, Open Props's. */
const HUE = new RegExp(
  "^(gr[ae]y|white|black|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|magenta|pink|rose|" +
    "slate|zinc|neutral|stone|sand|brown|gold|silver|mint|navy|coral|peach|olive|cream|ink|mono|" +
    "tomato|crimson|plum|grass|jade|iris|ruby|bronze|mauve|sage|choco|camo|jungle|grape|" +
    "maroon|salmon|beige|tan|khaki|turquoise|aqua|azure|cobalt|lavender|lilac|cherry|scarlet|rust|copper|charcoal|ivory|taupe)$",
  "i",
)
/** What may follow a colour's name and still be that colour: --gray-alpha-400, --gray-a3, --blue-dark. */
const SHADE = /^(alpha|a|light|lighter|dark|darker)$/i
/** A colour's name that is as often a use's (--ink is the text's colour, --neutral a button's):
 *  a colour's only as a step (--neutral-500) or after another word (--color-ink). */
const WEAK = /^(ink|mono|neutral)$/i
/** A tier's name for the palette: --md-ref-palette-primary40, --primitive-blue, --core-red-500. */
const TIER = /^(palette|ref|reference|primitives?|base|core)$/i
/** A word that says what a colour is for. A name with one is a use, whatever else it says:
 *  --ds-text-accent-blue and --fgColor-white are a text's colours, not the palette's blue and
 *  white, and a numbered family of such a name is a tier of uses (Carbon's --cds-layer-01 … -03,
 *  --surface-1 … -3, --elevation-1 … -5), whatever its colours do. When in doubt a name is a use:
 *  a palette taken for uses loses a line, uses taken for a palette make wrong ones. */
const USE = new RegExp(
  "^(layer|surface|text|border|field|bg|background|fg|foreground|icon|link|focus|overlay|shadow|button|input|card|popover|muted|accent|support|interactive|ui|" +
    "status|feedback|action|elevation|level|on|sys|semantic|comp|component|chart|" +
    "badge|nav|menu|tooltip|modal|dialog|sidebar|header|footer|alert|control|heading|body|page|panel|divider|outline|ring)$",
  "i",
)
/** The words of a name: what is between its hyphens, and the words of one written in camelCase
 *  (--fgColor-muted: fg, Color, muted; --colors-whiteAlpha: colors, white, Alpha). */
const partsOf = (name: string) => name.split(/[-_]+|(?<=[a-z])(?=[A-Z])/).filter(Boolean)
const useWord = (w: string) => USE.test(w)

/** The last word of the name is a colour's (a step after it or not), and no word before it says
 *  a use. */
function hueName(name: string): boolean {
  const m = STEP.exec(name)
  const segs = partsOf(m?.[1] ?? name)
  let last = segs.pop()
  if (last && SHADE.test(last) && segs.length) last = segs.pop()
  if (!last || !HUE.test(last) || segs.some(useWord)) return false
  return !WEAK.test(last) || !!m || segs.length > 0
}
/** A palette tier is named, and a step or a colour's name comes after it. The tier's word wins
 *  over a use's after it (--base-color-neutral-0, --palette-text-500), not over one before it
 *  (--bg-base-100 is a ground). */
function tierName(name: string): boolean {
  const segs = partsOf(name)
  const at = segs.findIndex((s) => TIER.test(s))
  return at >= 0 && at < segs.length - 1 && !segs.slice(0, at).some(useWord) && (STEP.test(name) || HUE.test(segs[segs.length - 1]!))
}
/** The name's words say a colour or a palette tier: a family of it is a palette by its name. */
const paletteName = (name: string) => hueName(name) || tierName(name)
/** The name says a use: a word of its base does, or its step is written with a nought before it
 *  (`-01`, `-02`: how tiers of uses are numbered, not ramps). */
function useName(name: string): boolean {
  const m = STEP.exec(name)
  return (m ? /^0\d/.test(m[2]!) : false) || partsOf(m?.[1] ?? name).some(useWord)
}
/** One ramp of colour: lightness goes one way along the steps (one step may go against it: an
 *  alpha ramp and a dark theme's wobble; of four steps or fewer, none), and the steps that have a
 *  hue are within a quarter turn of each other (--chart-1 … --chart-5 are five colours, not one).
 *  A family whose name says neither a colour nor a palette tier has only its colours to be told
 *  by, and more is asked of them: no word of a use in the name, five steps or more, each a colour
 *  of its own, and lightness going one way with no step level with the one before (one against
 *  it only of seven or more). --cds-border-strong-01 … -03, all one grey, are three uses. */
function oneRamp(f: Family): boolean {
  const ls = f.tokens.filter((t) => t.lch && !edited(t)).map((t) => t.lch!)
  let up = 0, down = 0
  for (let i = 1; i < ls.length; i++) {
    const d = ls[i]![0] - ls[i - 1]![0]
    if (d > 0.005) up++
    else if (d < -0.005) down++
  }
  if (!f.tokens.some((t) => paletteName(t.name))) {
    if (f.tokens.some((t) => useName(t.name)) || ls.length < 5) return false
    if (new Set(ls.map(keyOf)).size < ls.length || up + down < ls.length - 1 || Math.min(up, down) > (ls.length >= 7 ? 1 : 0)) return false
  } else if (Math.min(up, down) > (ls.length > 4 ? 1 : 0)) return false
  const hues = ls.filter((c) => c[1] > 0.04 && c[3] > 0.05).map((c) => c[2])
  for (const a of hues) for (const b of hues) if (Math.abs(((a - b + 540) % 360) - 180) > 90) return false
  return true
}
/** The palette's variables; and of those, the ones a ramp or a colour's name makes so (`named`). */
function palettes(tokens: readonly Token[]): { palette: Set<Token>; named: Set<Token> } {
  const colours = tokens.filter((t) => t.kind === "colour" && !t.local)
  const named = new Set<Token>()
  for (const f of families(colours).ramps) if (oneRamp(f)) for (const t of f.tokens) named.add(t)
  for (const t of colours) if (hueName(t.name)) named.add(t)
  const palette = new Set(named)
  for (const t of colours) if (tierName(t.name)) palette.add(t)
  // A build that emits only the steps a page uses (Tailwind 4) leaves --color-brand-500 and
  // --color-brand-600 alone: two steps, no ramp. A numbered step that writes a colour is the
  // palette's when its name begins as known palette names on the page do (--color-).
  const lead = (name: string) => /^--[a-zA-Z0-9]+[-_]/.exec(name)?.[0]
  const leads = new Set<string>()
  for (const t of named) {
    const l = lead(t.name)
    if (l) leads.add(l)
  }
  if (leads.size) {
    const siblings = new Map<string, number>()
    const baseOf = (t: Token) => STEP.exec(t.name)?.[1]
    for (const t of colours) {
      const b = baseOf(t)
      if (b) siblings.set(b, (siblings.get(b) ?? 0) + 1)
    }
    for (const t of colours) {
      if (palette.has(t)) continue
      const b = baseOf(t), l = lead(t.name)
      // (Three siblings or more were weighed as a ramp already, and found not to be one.)
      // (…and a name that says a use is one, however the palette's names begin.)
      if (!b || !l || !leads.has(l) || b.length <= l.length || (siblings.get(b) ?? 0) >= 3 || useName(t.name)) continue
      if (t.where.length ? t.where.some((w) => w.lch) : !!t.lch) palette.add(t)
    }
  }
  return { palette, named }
}
/** The names of the variables taken for the palette's own (for the tests of the above). */
export const paletteNames = (tokens: readonly Token[]): Set<string> => new Set([...palettes(tokens).palette].map((t) => t.name))

// ── a rule's place ──────────────────────────────────────────────────────────────────────────────
// A rule is named as the page side says it: the at-rules it is in, then its selector
// ("@layer base .dark", "@media (prefers-color-scheme: dark) :root", ":root, .light"). A layer
// says nothing of when a rule holds, so it is left out; two rules are one place when the rest of
// their at-rules are the same and their selector lists share a selector (Radix's
// ".dark, .dark-theme" and an app's ".dark").
type Place = { at: string; sels: string[]; text: string }
const places = new Map<string, Place>()
function splitTop(s: string, sep: string): string[] {
  const out: string[] = []
  let depth = 0, from = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === "(" || c === "[") depth++
    else if (c === ")" || c === "]") depth--
    else if (c === sep && depth === 0) {
      out.push(s.slice(from, i))
      from = i + 1
    }
  }
  out.push(s.slice(from))
  return out
}
function placeOf(scope: string): Place {
  const known = places.get(scope)
  if (known) return known
  const toks = splitTop(scope.trim(), " ").filter(Boolean)
  const at: string[] = []
  let i = 0
  while (i < toks.length && toks[i]!.startsWith("@")) {
    const rule = toks[i++]!
    if (rule === "@layer") {
      // (Its name, when something follows that: "@layer html" is a layer with no name.)
      if (i < toks.length - 1 && /^[\w.-]+$/.test(toks[i]!)) i++
      continue
    }
    const part = [rule]
    while (
      i < toks.length &&
      (toks[i]!.startsWith("(") ||
        /^(and|or|not|only|screen|print|all|to),?$/.test(toks[i]!) ||
        (rule === "@container" && part.length === 1 && /^[\w-]+$/.test(toks[i]!) && !!toks[i + 1]?.startsWith("(")))
    )
      part.push(toks[i++]!)
    at.push(part.join(" "))
  }
  const sel = toks.slice(i).join(" ")
  const place = { at: at.join(" "), sels: splitTop(sel, ",").map((x) => x.trim()).filter(Boolean), text: [...at, sel].filter(Boolean).join(" ") }
  if (places.size > 4000) places.clear()
  places.set(scope, place)
  return place
}
/** The two rules are one place. */
function sameRule(a: string, b: string): boolean {
  if (a === b) return true
  const x = placeOf(a), y = placeOf(b)
  return x.at === y.at && x.sels.some((s) => y.sels.includes(s))
}
/** The root's own rules, which every theme starts from: in no at-rule but a layer, and the root
 *  among its selectors (Bootstrap's `:root, [data-bs-theme=light]`, Open Props's `:where(html)`). */
const plain = (scope: string) => {
  const p = placeOf(scope)
  return !p.at && p.sels.some((s) => /^(:root|html|:host|:where\((:root|html)\))$/.test(s))
}

// ── suggestions ─────────────────────────────────────────────────────────────────────────────────
// What the page could do with its variables, worked out from what was read and nothing else (no
// model): a pair of variables that is hard to read, a value written out where a variable says
// it, a value written out often with no variable, two variables that are one colour or nearly
// (and two colours a hair apart that are no palette's), a theme that leaves a variable out, a
// component's variable that goes past the semantic tier, variables nothing uses. Each is a line
// for the agent, sent with the rest when it is picked.
export type Suggestion = {
  id: string
  /** The heading it is listed under. */
  group: string
  /** Colours to draw before the words. */
  swatches: string[]
  title: string
  /** In a few words, for its chip in the send box. */
  short: string
  detail: string
  /** The line the agent gets. */
  say: string
  /** Variables it names: a click on one chooses it. */
  names: string[]
}
const G = {
  contrast: "Low contrast",
  near: "A hair off a palette colour",
  alike: "Nearly the same colour",
  use: "Written out where a variable says it",
  refer: "A palette colour written out again",
  same: "One colour, two names in the palette",
  theme: "Missing in a theme",
  add: "Written out, and no variable says it",
  lack: "A colour the palette does not have",
  scale: "Scales",
  tier: "Tiers",
  unused: "Not used",
} as const
/** The headings, in the order they are shown: by how safely one can act on what is under them
 *  (a pair that cannot be read and a slip come before a matter of taste, and tidying up last). */
export const GROUPS: readonly string[] = [G.contrast, G.near, G.alike, G.use, G.refer, G.same, G.theme, G.add, G.lack, G.scale, G.tier, G.unused]

const WORDS = { colour: "colour", space: "spacing", radius: "radius", text: "text size" } as const
const code = (s: string) => `\`${s}\``
const rules = (n: number) => `${n} ${n === 1 ? "rule" : "rules"}`
const list = (names: string[], max = 12) => names.slice(0, max).map(code).join(", ") + (names.length > max ? ` and ${names.length - max} more` : "")
/** A few of many, each said in its own words already. */
const some = (said: string[], max = 4, sep = ", ") => said.slice(0, max).join(sep) + (said.length > max ? `${sep}and ${said.length - max} more` : "")
const sum = (ts: Token[]) => ts.reduce((n, t) => n + t.uses, 0)
/** A colour as sRGB shows it, to tell two apart by; and where it is in OKLab, to tell how far. */
let keys = new WeakMap<Lch, string>()
const keyOf = (c: Lch) => {
  // (Asked of one reading many times over: kept for the length of one call from outside, no
  // longer, since the view's store may write a new colour into the same array.)
  let k = keys.get(c)
  if (k === undefined) {
    const x = rgbOfLch(c)
    keys.set(c, (k = `${Math.round(x.r * 255)},${Math.round(x.g * 255)},${Math.round(x.b * 255)},${Math.round(x.a * 255)}`))
  }
  return k
}
/** …and as a hex, to draw it (what a rule writes may be only its numbers). */
const hexOf = (c: Lch) => write("hex", { l: c[0], c: c[1], h: c[2] }, c[3])
/** A hex a rule writes, where the page side sent no reading of it. */
function lchOfHex(v: string): Lch | undefined {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim())
  if (!m) return undefined
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!
  const p = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255
  const o = toOklch({ r: p(0), g: p(2), b: p(4), a: 1 })
  return [o.l, o.c < 2e-4 ? 0 : o.c, o.h, 1]
}
type Lab = { l: number; a: number; b: number }
const labOf = (c: Lch): Lab => ({ l: c[0], a: c[1] * Math.cos((c[2] * Math.PI) / 180), b: c[1] * Math.sin((c[2] * Math.PI) / 180) })
const far = (x: Lab, y: Lab) => Math.hypot(x.l - y.l, x.a - y.a, x.b - y.b)
/** Said to one place, and never rounded up over a threshold it is under. */
const ratio = (x: number) => String(Math.floor(x * 10) / 10)
/** How a colour variable is written: the whole colour (""), or only its numbers, for one function
 *  and with commas or not ("rgb,": `13, 110, 253`, which `rgba(var(--x), 0.5)` is made of). Two
 *  that are one colour and not written the same way cannot stand in for each other. */
const shapeOfBare = (b: Token["bare"]) => (b ? `${b.fn}${b.commas ? "," : ""}` : "")
const shapeOf = (t: Token) => shapeOfBare(t.bare)
/** What a rule writes to have the variable's colour. */
const refOf = (t: Token) => (t.bare ? `${t.bare.fn}(var(${t.name}))` : `var(${t.name})`)
/** The words of a name, a step's number left off: --md-ref-palette-primary40 has "primary". */
const wordsOf = (name: string) => name.toLowerCase().split(/[-_]+/).map((s) => s.replace(/\d+$/, "")).filter(Boolean)
/** A size as it is written: its number and its unit. */
const lengthOf = (v: string) => {
  const m = /^(\d*\.?\d+)(px|rem|em)$/.exec(v.trim())
  return m ? { n: Number(m[1]), unit: m[2]! } : undefined
}
const last = <T>(xs: readonly T[], is: (x: T) => boolean): T | undefined => {
  for (let i = xs.length - 1; i >= 0; i--) if (is(xs[i]!)) return xs[i]
  return undefined
}

/** Of several palette variables that are the colour, those to name: whose names share most words
 *  with the use's (--on-primary: --primary100), then the most used. More than one is left when
 *  there is nothing to choose between them. */
function fittest<T>(fit: T[], tokenOf: (x: T) => Token, mine: Set<string>): T[] {
  const scored = fit.map((x) => ({ x, n: wordsOf(tokenOf(x).name).filter((w) => mine.has(w)).length }))
  const top = Math.max(...scored.map((s) => s.n))
  const most = Math.max(...scored.filter((s) => s.n === top).map((s) => tokenOf(s.x).uses))
  const best = scored.filter((s) => s.n === top && tokenOf(s.x).uses === most).map((s) => s.x)
  return best.filter((x, i) => best.findIndex((o) => tokenOf(o) === tokenOf(x)) === i)
}

/** What a name says its colour is laid as: a ground, or what stands on one (text, an icon, an
 *  edge). The first such word says it (--text-on-bg-fill is a text); a name that only ends in
 *  "color" is a text's, as the property is (--h1-color, --muted-color). */
const GROUND = /^(bg|background|surface|fill|layer|canvas|backdrop)$/i, FORE = /^(text|icon|border|fg|foreground|link|outline|stroke|heading|placeholder|on)$/i
function roleOf(name: string): "ground" | "fore" | "" {
  const ws = partsOf(name)
  for (const w of ws) {
    if (GROUND.test(w)) return "ground"
    if (FORE.test(w)) return "fore"
  }
  return ws.length > 1 && /^colou?r$/i.test(ws[ws.length - 1]!) ? "fore" : ""
}
/** What a scale's name says it measures (none: it does not say). Type's words first (a font's
 *  size is no size of a box), then the last word that says one: --border-radius is a radius. */
const DIMS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(space|spaces|spacing|spacer|gap|gutter|pad|padding|margin|inset)$/i, "space"],
  [/^(radius|radii|rounded|corner)$/i, "radius"],
  [/^(width|w)$/i, "width"],
  [/^(height|h)$/i, "height"],
  [/^(size|sizes|sizing)$/i, "size"],
  [/^(border|stroke)$/i, "edge"],
]
function dimOf(base: string): string {
  const ws = partsOf(base)
  if (ws.some((w) => /^(font|text|type|leading|line|letter|tracking)$/i.test(w))) return "type"
  for (let i = ws.length - 1; i >= 0; i--) for (const [re, dim] of DIMS) if (re.test(ws[i]!)) return dim
  return ""
}

type Item = { weight: number; s: Suggestion }
/** More lines of one kind than this under a heading are one line: what a lead says once ("the
 *  uses write the palette out") is not said thirty times, a line a step. */
const FOLD = 6
/** How far a use's colour may be from a palette step's and be taken for a slip (in OKLab; a hex
 *  one digit off is 0.0015). Under the gap between steps of real ramps: white to Tailwind's
 *  neutral-50 is 0.015, Radix's gray-1 to gray-2 0.009. */
const NEAR = 0.006
/** How far two colours may be from each other, neither the palette's, and be taken for one colour
 *  meant twice: a grey one digit up in each channel (#666 and #676767 are 0.0035, #333 and
 *  #343434 0.0039). Of a state and what it is a state of (--link-hover and --link), which
 *  differ on purpose, only a single digit of one channel (0.0016). */
const ALIKE = 0.0042, ALIKE_STATE = 0.002
/** A word for a state of something: --link-hover is --link, hovered. */
const STATE = /^(hover|hovered|active|pressed|focus|focused|visited|disabled|selected)$/
/** A pair no contrast is asked of (WCAG leaves inactive controls out): by a name, or a selector. */
const INACTIVE = /disabled|inactive/i
/** A colour that is black, or see-through, in every theme by what it is for. */
const VEIL = /scrim|shadow|overlay|backdrop/i
const COUNT = ["", "", "two", "three", "four", "five", "six"]
/** The lines under "Not used", at most. */
const UNUSED = 8

/** The suggestions, in the order to show them: by heading (GROUPS), and under a heading the
 *  heaviest first (the most rules, the most used variables, the furthest under the threshold). */
export function suggest(tokens: readonly Token[], loose: readonly LooseValue[], pairs: readonly TokenPair[]): Suggestion[] {
  keys = new WeakMap()
  const out: Item[] = []
  const add = (weight: number, s: Suggestion) => out.push({ weight, s })
  /** The lines of one kind: as they are, or one line for them all when they are many (`one`
   *  is given them heaviest first). */
  const fold = <T extends Item>(items: T[], one: (items: T[]) => Suggestion, max = FOLD): Item[] => {
    if (items.length <= max) return items
    const by = [...items].sort((a, b) => b.weight - a.weight)
    return [{ weight: by.reduce((n, x) => n + Math.max(x.weight, 0), 0), s: one(by) }]
  }
  const uniq = (names: string[]) => [...new Set(names)]
  const byName = new Map(tokens.map((t) => [t.name, t]))
  const off = new Set(tokens.filter(edited).map((t) => t.name))

  // Values the rules write out. Where a variable says the value, it is named as a rule would
  // write it: one that holds only a colour's numbers inside its function (`hsl(var(--x))`), and
  // after those that hold the colour whole. Tailwind 4's one `--spacing` says every multiple of
  // itself, and of a quarter of it: `calc(var(--spacing) * 4)`. Of a value written in the unit
  // `--spacing` is written in (`1rem` is four of `0.25rem` whatever the root's font size), or
  // of one in px, by the px `--spacing` comes to on the page. How many of `4px` a `1rem` is, is
  // not known here (20px at a root of 20px: five, not the four that 16px to a rem would say).
  const spacing = byName.get("--spacing")
  const unit =
    spacing && spacing.kind === "size" && !spacing.local && !edited(spacing)
      ? lengthOf((last(spacing.where, (w) => !!w.on) ?? spacing.where[spacing.where.length - 1])?.value ?? spacing.value)
      : undefined
  const useLines: Array<Item & { value: string; ref: string; alts: string[] }> = []
  const addLines: Array<Item & { value: string; n: number }> = []
  // Names a line tells the agent to use or to refer to: not to be told "not used: remove" below.
  const pointed = new Set<string>()
  // The colours the rules write out, to tell those a hair apart.
  const lits: Array<{ value: string; lch: Lch; lab: Lab; rules: number; ref: string }> = []
  // Computed once per suggest() call and reused for both loose-value ranking and palette analysis below.
  const { palette, named } = palettes(tokens)
  const pal = new Set<string>()
  for (const t of palette) pal.add(t.name)
  for (const read of loose) {
    // (A variable being edited says another value by the moment: not what to point a rule at.)
    const named = read.tokens.filter((n) => !off.has(n))
    if (read.tokens.length && !named.length) continue
    // (The engine says a rule's `#111827` as rgb(17, 24, 39): said here as the hex it most likely was.)
    const c = read.kind === "colour" && read.lch && /^rgba?\(/.test(read.value) ? read.lch : null
    // (A use's name before a palette's: `--text-muted` says what the rule means, `--gray-500`
    // only what it is; each kind in the order given, the most used first.)
    const tier = (n: string) => (pal.has(n) ? 1 : 0)
    const whole = named.filter((n) => !byName.get(n)?.bare).sort((x, y) => tier(x) - tier(y))
    const l = { ...read, tokens: [...whole, ...named.filter((n) => byName.get(n)?.bare)], value: c ? hexOf(c) : read.value }
    const eg = l.where.length ? `e.g. ${l.where.map(code).join(", ")}` : ""
    const swatches = l.kind === "colour" ? [l.value] : []
    const first = l.tokens[0] ? byName.get(l.tokens[0]) : undefined
    let ref = l.tokens[0] ? (first ? refOf(first) : `var(${l.tokens[0]})`) : ""
    // (How it is said in a title: the variable's name, unless more than `var()` is to be written.)
    let says = first?.bare ? ref : (l.tokens[0] ?? "")
    const len = !ref && l.kind === "space" && unit && unit.n > 0 ? lengthOf(l.value) : undefined
    // (A value in px beside a `--spacing` in another unit: by what `--spacing` comes to on the
    // page, in px, which the page's own engine said. Tailwind's is `0.25rem`, the rules' are px.)
    const per = !len || !unit ? 0 : len.unit === unit.unit ? unit.n : len.unit === "px" && spacing?.size ? spacing.size : 0
    if (len && per > 0) {
      // (A quarter, to what a float can say of it: 0.3rem over 0.1rem is three.)
      const n = Math.round((len.n / per) * 4) / 4
      if (n > 0 && Math.abs(len.n / per - n) < 1e-6) {
        ref = says = `calc(var(--spacing) * ${n})`
        l.tokens = ["--spacing"]
      }
    }
    const colour = l.kind === "colour" ? (read.lch ?? lchOfHex(l.value)) : undefined
    if (colour && l.rules >= 2) lits.push({ value: l.value, lch: colour, lab: labOf(colour), rules: l.rules, ref })
    // (The one the line says to use; those it names beside it, "or …", are not held back by that.)
    if (ref && l.tokens[0]) pointed.add(l.tokens[0])
    if (ref)
      useLines.push({
        weight: l.rules,
        value: l.value,
        ref,
        alts: l.tokens.slice(1, 3),
        s: {
          id: `use ${l.kind} ${l.value}`,
          group: G.use,
          short: `${l.value} → ${says}`,
          swatches,
          title: `${l.value} is written out in ${rules(l.rules)}; ${says} says it`,
          detail: l.where.join(" · "),
          say: `${rules(l.rules)} write the ${WORDS[l.kind]} ${code(l.value)} literally (${eg}): use ${code(ref)} there${l.tokens.length > 1 ? ` (or ${l.tokens.slice(1).map(code).join(", ")}, whichever fits what it is for)` : ""}.`,
          names: l.tokens,
        },
      })
    else
      addLines.push({
        weight: l.rules,
        value: l.value,
        n: l.rules,
        s: {
          id: `add ${l.kind} ${l.value}`,
          group: G.add,
          short: `${l.value}: ${l.kind === "colour" ? "a new variable" : "onto the scale"}`,
          swatches,
          title: `${l.value} is written out in ${rules(l.rules)}, and no variable says it`,
          detail: l.where.join(" · "),
          say: `${rules(l.rules)} write the ${WORDS[l.kind]} ${code(l.value)} literally (${eg}) and no variable has that value: ${l.kind === "colour" ? "add a variable for it, named as the others are, and use it there" : "put it on the scale (a new step, or the nearest one if the difference is not meant) and use the variable there"}.`,
          names: [],
        },
      })
  }
  out.push(
    ...fold(useLines, (xs) => ({
      id: "use *",
      group: G.use,
      short: `${xs.length} values → variables`,
      swatches: xs.flatMap((x) => x.s.swatches).slice(0, 4),
      title: `${xs.length} values are written out where a variable says them`,
      detail: xs.map((x) => `${x.value} → ${x.ref}`).join(" · "),
      // (As each line of its own says it: the first variable named is the most likely, not the
      // only one; which fits is by what the rule is for, and that is not read from a value.)
      say: `${xs.length} values are written out literally where a variable says them (${some(xs.map((x) => `${code(x.value)} in ${rules(x.weight)}: ${code(x.ref)}${x.alts.length ? ` or ${x.alts.map(code).join(", ")}` : ""}`), 12, "; ")}): use a variable there${xs.some((x) => x.alts.length) ? ", of those named for a value the one that fits what the rule is for" : ""}.`,
      names: uniq(xs.flatMap((x) => x.s.names)).slice(0, 40),
    })),
    ...fold(addLines, (xs) => ({
      id: "add *",
      group: G.add,
      short: `${xs.length} values, no variable`,
      swatches: xs.flatMap((x) => x.s.swatches).slice(0, 4),
      title: `${xs.length} values are written out in several rules, and no variable says them`,
      detail: xs.map((x) => `${x.value} (${x.n})`).join(" · "),
      say: `${xs.length} values are written out literally in several rules and no variable has them (${some(xs.map((x) => `${code(x.value)} in ${rules(x.n)}`), 12)}): add a variable for each colour that is one of the design's, named as the others are, put each size on its scale (a new step, or the nearest one if the difference is not meant), and use the variables there.`,
      names: [],
    })),
  )

  // Colours, by what their names are: a palette's own or a name for a use. A use that writes a
  // palette colour out could refer to it; two palette names for one colour are one too many; uses
  // that share a colour the palette lacks may want it there. A variable is judged rule by rule
  // (a theme's rule may write a colour out where the root's refers to one), and only by the
  // rules that write a colour themselves: `var(--grey-400, #9ca3af)` refers already.
  const colours = tokens.filter((t) => t.kind === "colour" && !t.local && !edited(t)).slice(0, 2000)
  type Written = { scope: string; value: string; lch: Lch }
  /** The colours a variable's rules write themselves. Of a variable no readable rule declares,
   *  what it comes to (`loose`: a palette's own may be taken so, a use's not: how it is written
   *  is not known). */
  const written = (t: Token, loose = false): Written[] =>
    t.where.length
      ? t.where.flatMap((w) => (w.lch ? [{ scope: w.scope, value: w.value, lch: w.lch }] : []))
      : loose && t.lch
        ? [{ scope: "", value: t.value, lch: t.lch }]
        : []

  // The palette's colours. One whose rules all say one colour is that colour in every theme; a
  // themed one (Radix's dark scales) is each colour only under the rule that says it.
  type Step = { t: Token; scope?: string; lch: Lch; lab: Lab; shape: string; near: number }
  const steps: Step[] = []
  const stepsBy = new Map<string, Step[]>()
  const stepsOf = new Map<Token, Step[]>()
  for (const t of colours) {
    if (!palette.has(t)) continue
    const ws = written(t, true)
    const one = !t.where.length || new Set(ws.map((w) => keyOf(w.lch))).size === 1
    for (const w of one ? ws.slice(0, 1) : ws) {
      const s: Step = { t, lch: w.lch, lab: labOf(w.lch), shape: shapeOf(t), near: NEAR, ...(one ? {} : { scope: w.scope }) }
      steps.push(s)
      const k = keyOf(w.lch)
      const same = stepsBy.get(k), mine = stepsOf.get(t)
      if (same) same.push(s)
      else stepsBy.set(k, [s])
      if (mine) mine.push(s)
      else stepsOf.set(t, [s])
    }
  }
  const under = (s: Step, scope: string) => s.scope === undefined || sameRule(s.scope, scope)
  // The palette's ramps: their ends, and how near a colour must be to a step of one to be taken
  // for it: never more than half the smallest gap between two of its neighbouring steps (a
  // colour between two steps is as likely a step that was left out as a slip).
  const ends = new Set<Token>()
  const inRamp = new Set<Token>()
  for (const f of families(colours.filter((t) => palette.has(t))).ramps) {
    ends.add(f.tokens[0]!).add(f.tokens[f.tokens.length - 1]!)
    for (const t of f.tokens) inRamp.add(t)
    let gap = Infinity
    for (let i = 1; i < f.tokens.length; i++)
      for (const a of stepsOf.get(f.tokens[i - 1]!) ?? [])
        for (const b of stepsOf.get(f.tokens[i]!) ?? []) {
          if (a.scope !== undefined && b.scope !== undefined && !sameRule(a.scope, b.scope)) continue
          const d = far(a.lab, b.lab)
          // (Two steps that are one colour are no gap to measure by.)
          if (d > 5e-4 && d < gap) gap = d
        }
    for (const t of f.tokens) for (const s of stepsOf.get(t) ?? []) s.near = Math.min(s.near, gap / 2)
  }

  // Two palette names for one colour: the same under every rule that declares them (two that
  // agree in one theme and part in another are two colours), written the same way, and only
  // names a ramp or a colour's name makes palette names: for names of uses, sharing a colour is
  // what they are for. Not said of what a palette is built to have: the same step of several
  // ramps (tonal palettes meet at 0, 99 and 100, whatever the hue), and white or black at the
  // end of a ramp.
  const sameBy = new Map<string, { edge: boolean; own: Token[] }>()
  for (const t of colours) {
    if (!named.has(t) || t.where.some((w) => !w.lch)) continue
    const ws = written(t, true)
    if (!ws.length) continue
    const keys = ws.map((w) => keyOf(w.lch))
    const one = new Set(keys).size === 1
    const k = `${shapeOf(t)} ${one ? keys[0]! : ws.map((w, i) => `${w.scope}=${keys[i]}`).sort().join("|")}`
    const at = sameBy.get(k) ?? { edge: one && (keys[0] === "255,255,255,255" || keys[0] === "0,0,0,255"), own: [] }
    at.own.push(t)
    sameBy.set(k, at)
  }
  const sameLines: Item[] = []
  for (const { edge, own: all } of sameBy.values()) {
    const own = edge ? all.filter((t) => !ends.has(t)) : all
    if (own.length < 2) continue
    const ms = own.map((t) => STEP.exec(t.name))
    if (own.every((t) => inRamp.has(t)) && new Set(ms.map((m) => m![2])).size === 1 && new Set(ms.map((m) => m![1])).size === own.length) continue
    const value = own[0]!.value
    for (const t of own) pointed.add(t.name)
    sameLines.push({
      weight: sum(own),
      s: {
        id: `same ${own.map((t) => t.name).join(" ")}`,
        group: G.same,
        short: `${own[0]!.name} = ${own[1]!.name}${own.length > 2 ? "…" : ""}`,
        swatches: [cssOf(own[0]!)],
        title: `${own.map((t) => t.name).join(", ")} are the same colour`,
        detail: value,
        say: `${list(own.map((t) => t.name))} are the same colour (${code(value)}): keep one, or make the others refer to it with var().`,
        names: own.map((t) => t.name),
      },
    })
  }
  out.push(
    ...fold(sameLines, (xs) => ({
      id: "same *",
      group: G.same,
      short: `${xs.length} colours named twice`,
      swatches: xs.flatMap((x) => x.s.swatches).slice(0, 4),
      title: `${xs.length} colours have two names or more in the palette`,
      detail: xs.map((x) => x.s.names.join(" = ")).join(" · "),
      say: `${xs.length} colours have two names or more in the palette (${some(xs.map((x) => x.s.names.map(code).join(" = ")), 12)}): keep one name for each, or make the others refer to it with var().`,
      names: uniq(xs.flatMap((x) => x.s.names)).slice(0, 40),
    })),
  )

  // The uses, rule by rule. The rule is named when the variable has more than one ("in `.dark`,
  // `--panel` writes out …"): the others may refer to a variable already. A use can refer to a
  // step written as it is itself: the whole colour to the whole colour, numbers to the same
  // numbers (`--bs-primary-rgb` cannot be `var(--bs-blue)`: `rgba(var(--bs-primary-rgb), …)`
  // would break). A whole colour in the function a step holds the numbers of can wrap it:
  // `hsl(var(--blue-500))`. Where several steps are the colour (white, in every tonal palette),
  // the one whose name shares most words with the use's (--on-primary: --primary100), then the
  // most used; those there is nothing to choose between are all named.
  type Uses = { scope: string; at: string; value: string; lch: Lch; shape: string; uses: Token[]; steps: Step[]; wrap: string }
  const refer = new Map<string, Uses>()
  const alone = new Map<string, Uses>()
  for (const t of colours) {
    if (palette.has(t)) continue
    const shape = shapeOf(t)
    let mine: Set<string> | undefined
    for (const w of written(t)) {
      const scope = t.where.length > 1 ? placeOf(w.scope).text : ""
      const k = keyOf(w.lch)
      const all = stepsBy.get(k)?.filter((s) => under(s, w.scope)) ?? []
      let id: string
      let to: Step[] = [], wrap = ""
      if (all.length) {
        let fit = all.filter((s) => s.shape === shape)
        if (!fit.length && !shape) {
          const fn = /^([a-z]+?)a?\(/i.exec(w.value.trim())?.[1]?.toLowerCase()
          fit = all.filter((s) => s.t.bare && s.t.bare.fn === fn)
          if (fit.length) wrap = fn!
        }
        // (The palette has the colour, written another way: nothing to refer to, and nothing it lacks.)
        if (!fit.length) continue
        if (fit.length > 1) fit = fittest(fit, (s) => s.t, (mine ??= new Set(wordsOf(t.name))))
        to = fit
        id = `${to.map((s) => s.t.name).join(" ")}|${wrap}|${scope}`
      } else id = `${k}|${shape}|${scope}`
      const into = to.length ? refer : alone
      let at = into.get(id)
      if (!at) into.set(id, (at = { scope, at: w.scope, value: w.value, lch: w.lch, shape, uses: [], steps: to, wrap }))
      if (!at.uses.includes(t)) at.uses.push(t)
    }
  }
  const inRule = (scope: string) => (scope ? `in ${code(scope)}, ` : "")
  const inTitle = (scope: string) => (scope ? ` in ${scope}` : "")
  const referLines: Array<Item & { eg: string; to: string; scope: string }> = []
  for (const g of refer.values()) {
    const own = g.steps.map((s) => s.t), one = own.length === 1 ? own[0]! : undefined
    const names = g.uses.map((t) => t.name), n = names.length
    const ref = (t: Token) => (g.wrap ? `${g.wrap}(var(${t.name}))` : `var(${t.name})`)
    const which = one ? one.name : `one of ${some(own.map((t) => t.name), 4)}`
    for (const t of own) pointed.add(t.name)
    for (const name of names) pointed.add(name)
    referLines.push({
      weight: sum(g.uses) + n,
      // (The whole of it in a few words: which variables, under which rule, are which step.)
      eg: `${list(names, 6)} ${n === 1 ? "is" : "are"} ${one ? code(one.name) : `one of ${some(own.map((t) => code(t.name)), 3)}`}`,
      to: which,
      scope: g.scope,
      s: {
        id: `refer ${own.map((t) => t.name).join(" ")}${g.scope ? ` ${g.scope}` : ""}`,
        group: G.refer,
        short: `${n === 1 ? names[0] : n} → ${own[0]!.name}${one ? "" : "…"}`,
        swatches: [cssOf(own[0]!)],
        title: `${n === 1 ? `${names[0]} writes` : `${n} variables write`} out ${g.value}${inTitle(g.scope)}, which is ${which}`,
        detail: n === 1 ? "" : names.join(" · "),
        say: one
          ? `${inRule(g.scope)}${list(names, 40)} ${n === 1 ? "writes" : "write"} out ${code(g.value)}, which is ${code(one.name)}${g.wrap ? " (which holds its numbers)" : ""}: make ${n === 1 ? "it" : "them"} refer to it, ${code(ref(one))}, unless the build writes the values in on purpose.`
          : `${inRule(g.scope)}${list(names, 40)} ${n === 1 ? "writes" : "write"} out ${code(g.value)}, which is one of ${list(own.map((t) => t.name), 6)}: make ${n === 1 ? "it" : "them"} refer to the one that fits what ${n === 1 ? "it is" : "they are"} for, ${g.wrap ? `as ${code(ref(own[0]!))}` : "with var()"}, unless the build writes the values in on purpose.`,
        names,
      },
    })
  }
  out.push(
    ...fold(referLines, (xs) => {
      const names = uniq(xs.flatMap((x) => x.s.names))
      // (Each as it would be said alone, in short, so that the agent need not find them again;
      // those with one step to name first.)
      const egs = [...xs].sort((a, b) => Number(a.to.startsWith("one of ")) - Number(b.to.startsWith("one of ")))
      const more = egs.length - 12
      // (A rule is said once, before all that is under it, not with each: a theme's selector may
      // be a hundred letters. Those under no rule to name come first.)
      const by = new Map<string, string[]>()
      for (const x of egs.slice(0, 12)) by.set(x.scope, [...(by.get(x.scope) ?? []), x.eg])
      const said = [...by].sort((a, b) => Number(!!a[0]) - Number(!!b[0])).map(([scope, of]) => `${scope ? `in ${code(scope)}: ` : ""}${of.join("; ")}`)
      return {
        id: "refer *",
        group: G.refer,
        short: `${names.length} → the palette`,
        swatches: xs.flatMap((x) => x.s.swatches).slice(0, 4),
        title: `${names.length} variables write out a colour the palette has`,
        detail: xs.map((x) => `${x.s.names.join(", ")} → ${x.to}`).join(" · "),
        say: `${names.length} variables write out a colour the palette has (${said.join("; ")}${more > 0 ? `; and ${more} more of the same kind` : ""}): make them refer to the palette's variables, unless the build writes the values in on purpose.`,
        names: names.slice(0, 40),
      }
    }),
  )
  // A use's colour the palette does not have: a hair off one it has (likely a slip), or shared
  // by three uses or more (likely a colour the palette wants; said only of a page that has a
  // palette, since without one sharing a colour is all its variables do).
  // (A colour several rules' uses share is one colour the palette lacks, not one a rule.)
  const nearLines: Array<Item & { eg: string }> = []
  const alikeLines: Array<Item & { eg: string }> = []
  const lackLines: Array<Item & { eg: string }> = []
  const lacks = new Map<string, { value: string; lch: Lch; scopes: string[]; uses: Token[] }>()
  // (The steps in the order of their lightness: only those within a hair of a colour's are weighed.)
  const byL = [...steps].sort((a, b) => a.lab.l - b.lab.l)
  for (const g of alone.values()) {
    const lab = labOf(g.lch)
    let best: Step | undefined
    let d = Infinity
    let lo = 0, hi = byL.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (byL[mid]!.lab.l < lab.l - NEAR) lo = mid + 1
      else hi = mid
    }
    for (let i = lo; i < byL.length && byL[i]!.lab.l <= lab.l + NEAR; i++) {
      const s = byL[i]!
      if (s.shape !== g.shape || Math.abs(s.lch[3] - g.lch[3]) > 0.01) continue
      const x = far(s.lab, lab)
      if (x < s.near && x < d && under(s, g.at)) {
        d = x
        best = s
      }
    }
    const names = g.uses.map((t) => t.name), n = names.length
    if (best) for (const name of [best.t.name, ...names]) pointed.add(name)
    // (A page with no ramp has no palette to speak of: a colour's name alone, --dark-grey, is
    // one more name, and which of the two is the slip is not known. Said as two colours a hair
    // apart, the more used first.)
    if (best && !inRamp.size && !STEP.test(best.t.name) && !tierName(best.t.name)) {
      const mine = sum(g.uses) >= best.t.uses
      const x = { names, value: g.value, hex: hexOf(g.lch) }, y = { names: [best.t.name], value: best.t.value, hex: cssOf(best.t) }
      const [a, b] = mine ? [x, y] : [y, x]
      alikeLines.push({
        weight: sum(g.uses) + best.t.uses,
        eg: `${list(a.names, 4)} (${code(a.value)}) and ${list(b.names, 4)} (${code(b.value)})`,
        s: {
          id: `alike ${a.names[0]} ${b.names[0]}${g.scope ? ` ${g.scope}` : ""}`,
          group: G.alike,
          short: `${a.names[0]} ≈ ${b.names[0]}`,
          swatches: [a.hex, b.hex],
          title: `${a.names.join(", ")} (${a.value}) and ${b.names.join(", ")} (${b.value}) are almost the same colour${inTitle(g.scope)}`,
          detail: "",
          say: `${inRule(g.scope)}${list(a.names)} (${code(a.value)}) and ${list(b.names)} (${code(b.value)}) are almost the same colour: make them one colour, if the difference is not meant.`,
          names: [...a.names, ...b.names],
        },
      })
    } else if (best)
      nearLines.push({
        weight: sum(g.uses) + n,
        eg: `${code(names[0]!)} (${code(g.value)}) and ${code(best.t.name)} (${code(best.t.value)})`,
        s: {
          id: `near ${names[0]} ${best.t.name}${g.scope ? ` ${g.scope}` : ""}`,
          group: G.near,
          short: `${names[0]} ≈ ${best.t.name}`,
          swatches: [hexOf(g.lch), cssOf(best.t)],
          title: `${n === 1 ? names[0] : `${n} variables`} (${g.value}) ${n === 1 ? "is" : "are"} almost ${best.t.name} (${best.t.value})${inTitle(g.scope)}`,
          detail: n === 1 ? "" : names.join(" · "),
          say: `${inRule(g.scope)}${list(names)} (${code(g.value)}) ${n === 1 ? "is" : "are"} almost ${code(best.t.name)} (${code(best.t.value)}): use the palette's colour if the difference is not meant.`,
          names: [...names, best.t.name],
        },
      })
    else if (steps.length >= 3) {
      const k = `${keyOf(g.lch)}|${g.shape}`
      const at = lacks.get(k) ?? { value: g.value, lch: g.lch, scopes: [], uses: [] }
      if (!at.scopes.includes(g.scope)) at.scopes.push(g.scope)
      for (const t of g.uses) if (!at.uses.includes(t)) at.uses.push(t)
      lacks.set(k, at)
    }
  }
  for (const g of lacks.values()) {
    const names = g.uses.map((t) => t.name), n = names.length
    if (n < 3) continue
    for (const name of names) pointed.add(name)
    // (The rule is named when there is one to name; of several, none: the variables say where.)
    const scope = g.scopes.length === 1 ? g.scopes[0]! : ""
    lackLines.push({
      weight: sum(g.uses) + n,
      eg: `${code(g.value)}${scope ? ` in ${code(scope)}` : ""}: ${some(names.map(code), 3)}`,
      s: {
        id: `lack ${names[0]}${scope ? ` ${scope}` : ""}`,
        group: G.lack,
        short: `${n} share ${g.value}`,
        swatches: [hexOf(g.lch)],
        title: `${n} variables are ${g.value}${inTitle(scope)}, and the palette has no such colour`,
        detail: names.join(" · "),
        say: `${inRule(scope)}${list(names)} are all ${code(g.value)}, which no palette variable has: add it to the palette and make them refer to it, if it is one colour of the design.`,
        names,
      },
    })
  }
  out.push(
    ...fold(nearLines, (xs) => ({
      id: "near *",
      group: G.near,
      short: `${xs.length} almost the palette's`,
      swatches: xs.flatMap((x) => x.s.swatches).slice(0, 4),
      title: `${xs.length} colours are a hair off a palette colour`,
      detail: xs.map((x) => x.s.short).join(" · "),
      say: `${xs.length} colours the variables write out are a hair off a palette colour (${some(xs.map((x) => x.eg), 8, "; ")}): use the palette's colours where the difference is not meant.`,
      names: uniq(xs.flatMap((x) => x.s.names)).slice(0, 40),
    })),
    ...fold(lackLines, (xs) => ({
      id: "lack *",
      group: G.lack,
      short: `${xs.length} shared colours, not the palette's`,
      swatches: xs.flatMap((x) => x.s.swatches).slice(0, 4),
      title: `${xs.length} colours are shared by three variables or more, and the palette has none of them`,
      detail: xs.map((x) => x.s.short).join(" · "),
      say: `${xs.length} colours are each shared by three variables or more and no palette variable has them (${some(xs.map((x) => x.eg), 8, "; ")}): add to the palette those that are colours of the design, and make the variables refer to them.`,
      names: uniq(xs.flatMap((x) => x.s.names)).slice(0, 40),
    }), 3),
  )

  // Two colours a hair apart where neither is the palette's step and the other its slip (said
  // above): what a page with no palette has most of. Of variables: two uses, or two of the
  // palette's own names that are in no ramp (--grey and --grey2), under one rule, written the
  // same way; not two steps of one numbered family, and not when the palette has a step as near
  // to either (that is the line to act on). A state and what it is a state of differ on purpose,
  // even slightly: said only of a single digit's difference, and as a question.
  type Shade = { at: string; scope: string; value: string; lch: Lch; lab: Lab; shape: string; own: boolean; ts: Token[] }
  const shades = new Map<string, Shade>()
  for (const t of colours) {
    const own = palette.has(t)
    if (own && inRamp.has(t)) continue
    for (const w of written(t)) {
      const scope = t.where.length > 1 ? placeOf(w.scope).text : ""
      const k = `${keyOf(w.lch)}|${shapeOf(t)}|${scope}|${own}`
      const at = shades.get(k)
      if (at) at.ts.push(t)
      else shades.set(k, { at: w.scope, scope, value: w.value, lch: w.lch, lab: labOf(w.lch), shape: shapeOf(t), own, ts: [t] })
    }
  }
  const stepWithin = (x: Shade, d: number) => {
    let lo = 0, hi = byL.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (byL[mid]!.lab.l < x.lab.l - d) lo = mid + 1
      else hi = mid
    }
    for (let i = lo; i < byL.length && byL[i]!.lab.l <= x.lab.l + d; i++) {
      const s = byL[i]!
      if (s.shape === x.shape && Math.abs(s.lch[3] - x.lch[3]) <= 0.01 && far(s.lab, x.lab) <= d && under(s, x.at)) return true
    }
    return false
  }
  const baseOf = (t: Token) => STEP.exec(t.name)?.[1]
  const stateOf = (t: Token) => {
    const ws = wordsOf(t.name)
    return { rest: ws.filter((w) => !STATE.test(w)).join("-"), states: ws.filter((w) => STATE.test(w)) }
  }
  // (A text's colour a hair off a ground's is no slip: the two are never one variable.)
  const sideOf = (ts: Token[]) => {
    const all = new Set(ts.map((t) => roleOf(t.name)))
    return all.size === 1 ? [...all][0]! : ""
  }
  // (The same two under several rules, a dark theme's and the media query's that says it again, are one line.)
  const twos = new Map<string, { scopes: string[]; weight: number; line: (scopes: string[]) => Item & { eg: string } }>()
  const byShade = [...shades.values()].sort((a, b) => a.lab.l - b.lab.l)
  for (let i = 0; i < byShade.length; i++) {
    const a = byShade[i]!
    for (let j = i + 1; j < byShade.length && byShade[j]!.lab.l <= a.lab.l + ALIKE; j++) {
      const b = byShade[j]!
      if (a.own !== b.own || a.shape !== b.shape || Math.abs(a.lch[3] - b.lch[3]) > 0.01) continue
      const d = far(a.lab, b.lab)
      if (d >= ALIKE || keyOf(a.lch) === keyOf(b.lch) || !sameRule(a.at, b.at)) continue
      if (a.ts.some((x) => b.ts.some((y) => x === y || (!!baseOf(x) && baseOf(x) === baseOf(y))))) continue
      // (The one with a state in its name, and what it is a state of.)
      let state: { hi: Token; lo: Token; word: string } | undefined
      for (const x of a.ts)
        for (const y of b.ts) {
          const sx = stateOf(x), sy = stateOf(y)
          if (state || sx.rest !== sy.rest || sx.states.join() === sy.states.join()) continue
          state = sx.states.length >= sy.states.length ? { hi: x, lo: y, word: sx.states[sx.states.length - 1]! } : { hi: y, lo: x, word: sy.states[sy.states.length - 1]! }
        }
      if (state && d >= ALIKE_STATE) continue
      const sa = sideOf(a.ts), sb = sideOf(b.ts)
      if (sa && sb && sa !== sb) continue
      if (!a.own && (stepWithin(a, d) || stepWithin(b, d))) continue
      // (The more used first: the one the other is likely a slip of.)
      const [x, y] = sum(a.ts) >= sum(b.ts) ? [a, b] : [b, a]
      const xs = x.ts.map((t) => t.name), ys = y.ts.map((t) => t.name), scope = x.scope || y.scope
      const hi = state && (x.ts.includes(state.hi) ? x : y), lo = state && (hi === x ? y : x)
      const weight = sum(a.ts) + sum(b.ts)
      const key = `${xs.join(" ")}|${ys.join(" ")}|${x.value}|${y.value}`
      const was = twos.get(key)
      if (was) {
        if (scope && !was.scopes.includes(scope)) was.scopes.push(scope)
        continue
      }
      twos.set(key, {
        scopes: scope ? [scope] : [],
        weight,
        line: (scopes) => {
          const inAll = scopes.length ? `in ${scopes.map(code).join(" and ")}, ` : "", inAllTitle = scopes.length ? ` in ${scopes.join(" and ")}` : ""
          return {
            weight,
            eg: `${list(xs, 4)} (${code(x.value)}) and ${list(ys, 4)} (${code(y.value)})`,
            s: {
              id: `alike ${xs[0]} ${ys[0]}${scopes[0] ? ` ${scopes[0]}` : ""}`,
              group: G.alike,
              short: `${xs[0]} ≈ ${ys[0]}`,
              swatches: [hexOf(x.lch), hexOf(y.lch)],
              title: state
                ? `${state.hi.name} (${hi!.value}) is a hair off ${state.lo.name} (${lo!.value})${inAllTitle}`
                : `${xs.join(", ")} (${x.value}) and ${ys.join(", ")} (${y.value}) are almost the same colour${inAllTitle}`,
              detail: "",
              say: state
                ? `${inAll}${code(state.hi.name)} (${code(hi!.value)}) is a hair off ${code(state.lo.name)} (${code(lo!.value)}): if a ${state.word} colour is meant, it does not show; if not, make them one colour.`
                : `${inAll}${list(xs)} (${code(x.value)}) and ${list(ys)} (${code(y.value)}) are almost the same colour: make them one colour, if the difference is not meant.`,
              names: [...xs, ...ys],
            },
          }
        },
      })
    }
  }
  for (const two of twos.values()) {
    const l = two.line(two.scopes)
    for (const n of l.s.names) pointed.add(n)
    alikeLines.push(l)
  }
  // …and of the colours the rules write out themselves, each in two rules or more: those within a
  // hair of one another (and none further than two from the most written) are one line.
  const litLines: Array<Item & { eg: string }> = []
  const taken = new Uint8Array(lits.length)
  for (let i = 0; i < lits.length; i++) {
    if (taken[i]) continue
    const seed = lits[i]!
    const cands: number[] = []
    for (let j = 0; j < lits.length; j++) {
      if (j === i || taken[j]) continue
      const c = lits[j]!
      if (Math.abs(c.lch[3] - seed.lch[3]) <= 0.01 && far(c.lab, seed.lab) < 2 * ALIKE) cands.push(j)
    }
    const set = [i]
    if (cands.length) {
      const queued = new Uint8Array(cands.length)
      for (let head = 0; head < set.length; head++) {
        const cur = lits[set[head]!]!.lab
        for (let ci = 0; ci < cands.length; ci++) {
          if (queued[ci]) continue
          const j = cands[ci]!
          if (far(lits[j]!.lab, cur) < ALIKE) {
            queued[ci] = 1
            set.push(j)
          }
        }
      }
    }
    const all = set.map((k) => lits[k]!).sort((a, b) => b.rules - a.rules)
    if (new Set(all.map((c) => keyOf(c.lch))).size < 2) continue
    for (const k of set) taken[k] = 1
    const n = all.length, count = COUNT[n] ?? String(n), has = all.find((c) => c.ref)
    const what = all.every((c) => c.lch[1] < 0.02) ? "near-greys" : "colours a hair apart"
    const said = all.map((c, k) => `${code(c.value)} (${k ? c.rules : rules(c.rules)})`).join(", ")
    litLines.push({
      weight: all.reduce((m, c) => m + c.rules, 0),
      eg: all.map((c) => `${code(c.value)} (${c.rules})`).join(", "),
      s: {
        id: `alike ${all.map((c) => c.value).join(" ")}`,
        group: G.alike,
        short: `${all[0]!.value} ≈ ${all[1]!.value}${n > 2 ? "…" : ""}`,
        swatches: all.slice(0, 4).map((c) => hexOf(c.lch)),
        title: `${all.map((c) => c.value).join(", ")} are written out, and are almost the same colour`,
        detail: all.map((c) => `${c.value} (${c.rules})`).join(" · "),
        say: `${count[0]!.toUpperCase()}${count.slice(1)} ${what} are written out: ${said}: ${has ? `use ${code(has.ref)} (${code(has.value)}) for the ${count}` : `one variable for the ${count}`}, if the difference is not meant.`,
        names: [],
      },
    })
  }
  out.push(
    ...fold(alikeLines, (xs) => ({
      id: "alike *",
      group: G.alike,
      short: `${xs.length} pairs almost the same`,
      swatches: xs.flatMap((x) => x.s.swatches).slice(0, 4),
      title: `${xs.length} pairs of variables are almost the same colour`,
      detail: xs.map((x) => x.s.short).join(" · "),
      say: `${xs.length} pairs of variables are almost the same colour (${some(xs.map((x) => x.eg), 12, "; ")}): make each pair one colour where the difference is not meant.`,
      names: uniq(xs.flatMap((x) => x.s.names)).slice(0, 40),
    })),
    ...fold(litLines, (xs) => ({
      id: "alike * written",
      group: G.alike,
      short: `${xs.length} sets of colours a hair apart`,
      swatches: xs.flatMap((x) => x.s.swatches).slice(0, 4),
      title: `${xs.length} sets of colours a hair apart are written out`,
      detail: xs.map((x) => x.s.detail).join(" | "),
      say: `${xs.length} sets of colours a hair apart are written out, with the rules that write each (${some(xs.map((x) => x.eg), 12, "; ")}): one variable for each set, where the difference is not meant.`,
      names: [],
    })),
  )
  // Contrast, of the pairs the page's rules really make (text in one variable on a ground in
  // another), and of the pairs the names make where no rule was seen to: --x-foreground on --x,
  // --on-x on --x, --foreground on --background. Under 4.5 to 1 is said; whether it matters is
  // the reader's to tell (large text and a control's edge need 3). A pair that says it is a
  // disabled state's, by either name or by every rule that uses it (`:disabled`, `[aria-disabled]`),
  // is left out: nothing is asked of it.
  // Weighed as the page has them now, and under every rule that gives either a colour (a theme
  // may fail where the root passes): a variable the rule says nothing of has there what the
  // root's own rule says, and one that refers to another has what that one has there. A variable
  // with no rule there and none of the root's own (its light value is in `:root:not(.dark)`, or
  // in `[data-color-mode=light]`) is not known there, and the pair is not weighed under that
  // rule: its light value against the other's dark one is a pair no theme has, and a false
  // alarm under this heading costs more than a missed one. The worst is said, with its rule. A pair of names that only refer to another pair's is that pair again
  // (--color-muted-foreground on --color-muted): said once, by the names the rules use.
  const aliasOf = (w: { value: string }) => {
    const a = aliasName(w.value)
    return a ? byName.get(a) : undefined
  }
  const colourIn = (t: Token, scope: string, depth = 0): Lch | undefined => {
    if (depth > 3 || t.kind !== "colour" || edited(t)) return undefined
    const w = last(t.where, (w) => w.scope === scope) ?? last(t.where, (w) => sameRule(w.scope, scope)) ?? last(t.where, (x) => plain(x.scope))
    if (!w) return undefined
    if (w.lch) return w.lch
    // (Neither a colour nor one variable's: made of several, and what of them is not worked out.)
    const to = aliasOf(w)
    return to ? colourIn(to, scope, depth + 1) : undefined
  }
  const scopesOf = (t: Token, into: Set<string>, depth = 0) => {
    for (const w of t.where) {
      into.add(w.scope)
      const to = depth < 3 ? aliasOf(w) : undefined
      if (to) scopesOf(to, into, depth + 1)
    }
    return into
  }
  /** The name a name only stands for: every rule of it refers to that one. */
  const canon = (name: string, depth = 0): string => {
    const t = byName.get(name)
    if (!t || !t.where.length || depth > 3) return name
    const to = aliasName(t.where[0]!.value)
    return to && byName.has(to) && t.where.every((w) => aliasName(w.value) === to) ? canon(to, depth + 1) : name
  }
  const lows = new Map<string, Item & { rules: number; own: boolean }>()
  const seen = new Set<string>()
  const pair = (fgName: string, bgName: string, p?: TokenPair) => {
    const fg = byName.get(fgName), bg = byName.get(bgName)
    if (!fg || !bg || fg === bg || seen.has(`${fgName} ${bgName}`)) return
    seen.add(`${fgName} ${bgName}`)
    // (An inactive control is asked no contrast: such a pair would lead the list, at 2 to 1.)
    if (INACTIVE.test(fgName) || INACTIVE.test(bgName) || (p && p.where.length > 0 && p.where.every((w) => INACTIVE.test(w)))) return
    if (fg.kind !== "colour" || bg.kind !== "colour" || !fg.lch || !bg.lch || edited(fg) || edited(bg)) return
    let worst: { r: number; scope: string; a: Lch; b: Lch } | undefined
    let now: number | undefined
    const weigh = (a: Lch | undefined, b: Lch | undefined, scope: string) => {
      // (Nearly see-through: a wash over something else, and what is under it is not known.)
      if (!a || !b || a[3] < 0.5 || b[3] < 0.5) return undefined
      const r = contrastOf(a, b)
      if (!worst || r < worst.r - 1e-6) worst = { r, scope, a, b }
      return r
    }
    now = weigh(fg.lch, bg.lch, "")
    for (const scope of scopesOf(bg, scopesOf(fg, new Set<string>()))) weigh(colourIn(fg, scope), colourIn(bg, scope), placeOf(scope).text)
    const w = worst as { r: number; scope: string; a: Lch; b: Lch } | undefined
    if (!w || w.r >= 4.5) return
    const r = w.r
    const where = p ? `in ${rules(p.rules)}${p.where.length ? ` (e.g. ${p.where.slice(0, 3).join(", ")})` : ""}` : "by their names"
    // (As the page has them it fails too, less badly: said beside the worst.)
    const too = w.scope && now !== undefined && now < 4.5 ? `, and of ${ratio(now)} to 1 as the page has them now` : ""
    const key = `${canon(fgName)} ${canon(bgName)}`
    const item = {
      // (Under 3 is too little for anything; then the least first, and of equals the most rules.)
      weight: (r < 3 ? 100 : 0) + (4.5 - r) + Math.min(p?.rules ?? 0, 999) / 1e4,
      rules: p?.rules ?? 0,
      own: key === `${fgName} ${bgName}`,
      s: {
        id: `contrast ${fgName} ${bgName}`,
        group: G.contrast,
        short: `${fgName} on ${bgName}: ${ratio(r)}`,
        swatches: w.scope ? [hexOf(w.a), hexOf(w.b)] : [cssOf(fg), cssOf(bg)],
        title: `${fgName} on ${bgName}: ${ratio(r)} to 1${inTitle(w.scope)}, ${where}`,
        detail: p ? p.where.join(" · ") : "",
        say: `${code(fgName)} on ${code(bgName)} has a contrast of ${ratio(r)} to 1${w.scope ? ` in ${code(w.scope)}` : ""}${too} (${p ? `${rules(p.rules)} ${p.rules === 1 ? "uses" : "use"} them together${p.where.length ? `, e.g. ${p.where.slice(0, 3).map(code).join(", ")}` : ""}` : "paired by their names"}): bring it to 4.5 for body text, or to 3 if it is only large text or a control's edge; if it is neither (a disabled state, decoration), leave it.`,
        names: [fgName, bgName],
      },
    }
    const was = lows.get(key)
    if (!was || item.rules > was.rules || (item.rules === was.rules && item.own && !was.own)) lows.set(key, item)
  }
  for (const p of pairs) pair(p.fg, p.bg, p)
  for (const t of tokens) {
    const fore = /^(.*)-foreground$/.exec(t.name)
    if (fore) pair(t.name, fore[1]!)
    const on = /^(--(?:[\w-]*-)?)on-(.+)$/.exec(t.name)
    if (on) pair(t.name, on[1]! + on[2]!)
  }
  pair("--foreground", "--background")
  out.push(...[...lows.values()].sort((a, b) => b.weight - a.weight).slice(0, 20))

  // A theme that leaves a variable out. A theme is a rule other than the root's own that
  // declares again half or more of the uses' colours (and five at least); a use the root writes
  // a colour for and the theme says nothing of keeps the root's colour there. One line a theme.
  // (The uses a theme could declare: not those whose every rule is the root's and refers to
  // another variable, which follow that one into any theme.)
  const tier = tokens.filter(
    (t) => t.kind === "colour" && !t.local && !palette.has(t) && t.where.some((w) => plain(w.scope)) && t.where.some((w) => !plain(w.scope) || w.lch),
  )
  const themes = new Map<string, Set<Token>>()
  for (const t of tier)
    for (const w of t.where)
      if (!plain(w.scope)) {
        const at = placeOf(w.scope).text
        themes.set(at, (themes.get(at) ?? new Set<Token>()).add(t))
      }
  for (const [scope, has] of themes) {
    if (has.size < 5 || has.size * 2 < tier.length) continue
    // (Not what is one colour in every theme by what it is: a scrim or a shadow, plain black or
    // white, nothing at all.)
    const fixed = (c: Lch) => c[3] === 0 || /^(0,0,0|255,255,255),255$/.test(keyOf(c))
    const missing = tier.filter((t) => !has.has(t) && !edited(t) && !VEIL.test(t.name) && t.where.some((w) => plain(w.scope) && w.lch && !fixed(w.lch)))
    // (A theme that leaves out many is made so: Bootstrap's dark keeps every brand colour. An
    // oversight is one or two, a quarter of what the theme declares at most.)
    if (!missing.length || missing.length * 4 > has.size) continue
    const names = missing.map((t) => t.name), n = names.length
    for (const name of names) pointed.add(name)
    add(n, {
      id: `theme ${scope}`,
      group: G.theme,
      short: `${n} not in ${scope}`,
      swatches: missing.slice(0, 4).map(cssOf),
      title: `${scope} declares ${has.size} of the colours and not ${n === 1 ? names[0] : `${n} others`}`,
      detail: names.join(" · "),
      say: `${code(scope)} declares ${has.size} of the page's colour variables and not ${list(names, 20)}, which ${n === 1 ? "keeps" : "keep"} the root's colour there: give ${n === 1 ? "it" : "each"} a value for that theme; if it is meant to be the same in both, leave it.`,
      names: names.slice(0, 20),
    })
  }

  // Scales of sizes: a step smaller than the one before it in a scale that otherwise rises, and
  // two scales that hold the very same sizes. Only of scales whose every step has a size and is
  // written out (a scale that refers to another is one already).
  const scales = families(tokens.filter((t) => t.kind === "size" && !t.local && !edited(t))).ramps.filter(
    (f) => f.tokens.every((t) => t.size !== undefined && !t.where.some((w) => aliasName(w.value))),
  )
  const sets = new Map<string, Family[]>()
  for (const f of scales) {
    const px = f.tokens.map((t) => t.size!)
    const odd: Token[] = []
    let up = 0
    for (let i = 1; i < px.length; i++) {
      if (px[i]! > px[i - 1]!) up++
      else if (px[i]! < px[i - 1]!) odd.push(f.tokens[i]!)
    }
    // (A scale that falls is in an order too: only a step or two against a clear run is a slip.)
    if (odd.length && odd.length <= 2 && up >= 3 * odd.length) {
      const names = odd.map((t) => t.name)
      add(odd.length, {
        id: `order ${f.base}`,
        group: G.scale,
        short: `${starOf(f)}: out of order`,
        swatches: [],
        title: `${names.join(", ")} ${names.length === 1 ? "is" : "are"} smaller than the step before`,
        detail: f.tokens.map((t) => `${stepOf(t, f.base)}: ${t.value}`).join(" · "),
        say: `In the scale ${code(starOf(f))}, ${list(names)} (${odd.map((t) => code(t.value)).join(", ")}) ${names.length === 1 ? "is" : "are"} smaller than the step before, while the others rise with their numbers: put ${names.length === 1 ? "it" : "them"} in order, if the difference is not meant.`,
        names,
      })
    }
    const sizes = [...new Set(px)].sort((a, b) => a - b)
    if (sizes.length >= 3 && sizes.length === px.length) sets.set(sizes.join(" "), [...(sets.get(sizes.join(" ")) ?? []), f])
  }
  // (Not between scales whose names say they measure different things: heights and widths,
  // spacing and sizes hold the same numbers by design. One that does not say goes with any, where
  // the others agree; where they do not, it is left out.)
  const alikeSets: Family[][] = []
  for (const fs of sets.values()) {
    const dims = new Set(fs.map((f) => dimOf(f.base)).filter(Boolean))
    if (dims.size <= 1) alikeSets.push(fs)
    else for (const dim of dims) alikeSets.push(fs.filter((f) => dimOf(f.base) === dim))
  }
  for (const fs of alikeSets) {
    if (fs.length < 2) continue
    const stars = fs.map(starOf)
    add(fs[0]!.tokens.length, {
      id: `scales ${fs.map((f) => f.base).join(" ")}`,
      group: G.scale,
      short: `${stars[0]} = ${stars[1]}${stars.length > 2 ? "…" : ""}`,
      swatches: [],
      title: `${stars.join(", ")} hold the same ${fs[0]!.tokens.length} sizes`,
      detail: fs[0]!.tokens.map((t) => t.value).join(" · "),
      say: `The scales ${stars.map(code).join(", ")} hold the same ${fs[0]!.tokens.length} sizes (${fs[0]!.tokens.map((t) => t.value).join(", ")}): keep one, or make the others refer to it with var(), if they are meant as one scale.`,
      names: fs.flatMap((f) => f.tokens.map((t) => t.name)).slice(0, 40),
    })
  }

  // Three tiers, said in the names (ref or palette, sys or semantic, comp or component): a
  // component's variable that refers straight to the palette's, where a semantic one holds that
  // very reference (under the same rule, or the root's own), goes past the tier it is given.
  // Said of three or more, in one line: one or two are as likely meant.
  const tierOf = (name: string) => {
    for (const w of partsOf(name)) {
      if (/^(ref|reference|palette|primitives?)$/i.test(w)) return "ref"
      if (/^(sys|system|semantic|alias)$/i.test(w)) return "sys"
      if (/^(comp|component|components)$/i.test(w)) return "comp"
    }
    return ""
  }
  const heldBy = new Map<string, Array<{ t: Token; scope: string }>>()
  for (const t of tokens) {
    if (edited(t) || tierOf(t.name) !== "sys") continue
    for (const w of t.where) {
      const to = aliasName(w.value)
      if (to && tierOf(to) === "ref") heldBy.set(to, [...(heldBy.get(to) ?? []), { t, scope: w.scope }])
    }
  }
  const past: Array<{ comp: Token; ref: string; sys: Token }> = []
  for (const t of heldBy.size ? tokens : []) {
    if (edited(t) || tierOf(t.name) !== "comp" || past.some((x) => x.comp === t)) continue
    for (const w of t.where) {
      const to = aliasName(w.value)
      const held = to && tierOf(to) === "ref" ? heldBy.get(to)?.find((h) => plain(h.scope) || sameRule(h.scope, w.scope)) : undefined
      if (!to || !held) continue
      past.push({ comp: t, ref: to, sys: held.t })
      break
    }
  }
  if (past.length >= 3) {
    const names = past.map((x) => x.comp.name)
    for (const x of past) pointed.add(x.comp.name).add(x.sys.name)
    add(past.length, {
      id: "tiers",
      group: G.tier,
      short: `${past.length} past the semantic tier`,
      swatches: [],
      title: `${past.length} component variables refer straight to the palette, past a semantic variable that says the same`,
      detail: past.map((x) => `${x.comp.name} → ${x.ref} (${x.sys.name})`).join(" · "),
      say: `${past.length} component variables refer straight to the palette where a semantic variable holds the same reference (${some(past.map((x) => `${code(x.comp.name)} is ${code(`var(${x.ref})`)}, as ${code(x.sys.name)} is`), 8, "; ")}): make each refer to the semantic variable, if that says what it is for; one that means the palette's value whatever the theme may stay.`,
      names: uniq([...names, ...past.map((x) => x.sys.name)]).slice(0, 40),
    })
  }

  // Variables no rule uses. A family that goes unused whole, or mostly, is one line (a library
  // imported whole brings hundreds of names: a line for "--tomato-*" says more than forty names
  // and "and 300 more"); many such families are one line again (Open Props brings a dozen
  // scales, each used for a step or two); the rest are one line together. Eight lines at most:
  // the families over that are counted with the rest. (An edited one counts as before: its
  // value is not what this is about.)
  // A name another line here says to use, to refer to, to change or to keep is not idle: "refer
  // to --gray-200" and "remove --gray-200" are not said together, nor "make --lightgray refer to
  // --light-grey" and "remove --lightgray" (a set a build wrote flat has every use so). A step of
  // the palette's ramp that is left over is not told to go either, however many of its ramp are:
  // a ramp is made whole, and a page uses a few steps of each. One quiet line for all such steps;
  // a ramp no step of which is used is still said (a library imported whole).
  const idle = (t: Token) => !t.uses && !pointed.has(t.name)
  const declared = tokens.filter((t) => !t.local && t.where.length > 0)
  type Idle = Item & { star: string; un: Token[]; n: number }
  const wholes: Idle[] = [], partly: Idle[] = []
  const ofRamp = new Set(families(tokens.filter((t) => palette.has(t))).ramps.flatMap((f) => f.tokens))
  for (const f of families(declared).ramps) {
    const un = f.tokens.filter(idle), n = f.tokens.length, star = starOf(f)
    if (un.length < 3 || un.length * 2 <= n) continue
    const colour = f.tokens.filter((t) => t.kind === "colour")
    const whole = un.length === n
    if (!whole && f.tokens.every((t) => ofRamp.has(t))) continue
    ;(whole ? wholes : partly).push({
      weight: un.length,
      star,
      un,
      n,
      s: {
        id: `unused ${f.base}`,
        group: G.unused,
        short: whole ? `${star} unused` : `${star}: ${un.length} of ${n} unused`,
        swatches: colour.length === n ? [colour[0]!, colour[Math.floor(n / 2)]!, colour[n - 1]!].map(cssOf) : [],
        title: whole ? `${star}: none of its ${n} steps is used` : `${star}: ${un.length} of ${n} unused`,
        detail: un.map((t) => t.name).join(" · "),
        say: whole
          ? `No rule on the page uses any of the ${n} ${code(star)} variables: if they come with a library imported whole, import only the scales in use; otherwise remove them, unless something else (a script, another page) uses them.`
          : `No rule on the page uses ${un.length} of the ${n} ${code(star)} variables (${list(un.map((t) => t.name), 20)}): if the scale comes with a library, it comes whole and they may stay; otherwise remove those that nothing else (a script, another page) uses either.`,
        names: un.slice(0, 40).map((t) => t.name),
      },
    })
  }
  const unOf = new Map<Suggestion, Token[]>()
  const several = (xs: Idle[], whole: boolean): Suggestion => {
    const un = xs.flatMap((x) => x.un)
    const s: Suggestion = {
      id: `unused * ${whole ? "whole" : "partly"}`,
      group: G.unused,
      short: `${xs.length} scales ${whole ? "unused" : "mostly unused"}`,
      swatches: [],
      title: whole ? `${xs.length} scales are not used at all (${un.length} variables)` : `${xs.length} scales are mostly unused (${un.length} variables)`,
      detail: xs.map((x) => (whole ? x.star : `${x.star}: ${x.un.length} of ${x.n}`)).join(" · "),
      say: whole
        ? `No rule on the page uses any variable of ${xs.length} scales (${some(xs.map((x) => code(x.star)), 12)}; ${un.length} variables): if they come with a library imported whole, import only the scales in use; otherwise remove them, unless something else (a script, another page) uses them.`
        : `No rule on the page uses most of the steps of ${xs.length} scales (${some(xs.map((x) => `${code(x.star)}: ${x.un.length} of ${x.n}`), 12)}): if the scales come with a library, they come whole and the steps may stay; otherwise remove those that nothing else (a script, another page) uses either.`,
      names: un.slice(0, 40).map((t) => t.name),
    }
    unOf.set(s, un)
    return s
  }
  for (const x of [...wholes, ...partly]) unOf.set(x.s, x.un)
  const told = [...fold(wholes, (xs) => several(xs, true)), ...fold(partly, (xs) => several(xs, false), 3)].sort((a, b) => b.weight - a.weight)
  const inFamily = new Set([...wholes, ...partly].flatMap((x) => x.un))
  const single = declared.filter((t) => idle(t) && !inFamily.has(t))
  let kept = told, unused: Token[] = [], spare: Token[] = []
  for (;;) {
    // (The families over the eight lines, after the names that are in none.)
    const all = [...single, ...told.slice(kept.length).flatMap((x) => unOf.get(x.s) ?? [])]
    unused = all.filter((t) => !ofRamp.has(t))
    spare = all.filter((t) => ofRamp.has(t))
    if (!kept.length || kept.length + (unused.length ? 1 : 0) + (spare.length ? 1 : 0) <= UNUSED) break
    kept = kept.slice(0, -1)
  }
  out.push(...kept)
  if (spare.length)
    add(-2, {
      id: "unused steps",
      group: G.unused,
      short: `${spare.length} palette ${spare.length === 1 ? "step" : "steps"} not used yet`,
      swatches: spare.slice(0, 4).map(cssOf),
      title: `${spare.length} ${spare.length === 1 ? "step" : "steps"} of the palette's scales ${spare.length === 1 ? "is" : "are"} not used yet`,
      detail: spare.map((t) => t.name).join(" · "),
      say: `${spare.length} ${spare.length === 1 ? "step" : "steps"} of the palette's scales ${spare.length === 1 ? "is" : "are"} not used yet (e.g. ${list(spare.map((t) => t.name), 6)}): ${spare.length === 1 ? "it" : "they"} may stay.`,
      names: spare.slice(0, 40).map((t) => t.name),
    })
  if (unused.length)
    // (Under the families: weighed as nothing, whatever their number.)
    add(-1, {
      id: "unused",
      group: G.unused,
      short: `${unused.length} unused`,
      swatches: [],
      title: `No rule uses ${unused.length === 1 ? unused[0]!.name : `${unused.length} variables`}`,
      detail: unused.map((t) => t.name).join(" · "),
      say: `No rule on the page uses ${list(unused.map((t) => t.name), 40)}: remove ${unused.length === 1 ? "it, unless something else (a script, another page) uses it" : "those that nothing else (a script, another page) uses either"}.`,
      names: unused.slice(0, 40).map((t) => t.name),
    })

  // (A sort keeps the order found among equals.)
  return out.sort((a, b) => GROUPS.indexOf(a.s.group) - GROUPS.indexOf(b.s.group) || b.weight - a.weight).map((x) => x.s)
}

/** The palette's variable a colour is exactly, for a variable written as `bare` says (the whole
 *  colour, or its numbers) in the rule `scope` (none: the root's): what an alias is to refer to.
 *  A step with one colour is that colour everywhere; a themed one, the colour of its rule for
 *  that place (the root's own, with no scope). Of several, the one whose name shares most words
 *  with `forName`'s, then the most used; none when there is nothing to choose between them. */
export function stepFor(tokens: readonly Token[], lch: Lch, scope: string | undefined, bare: Token["bare"] | undefined, forName?: string): Token | undefined {
  keys = new WeakMap()
  const { palette } = palettes(tokens)
  const shape = shapeOfBare(bare), key = keyOf(lch)
  let fit: Token[] = []
  for (const t of tokens) {
    if (!palette.has(t) || t.local || edited(t) || shapeOf(t) !== shape) continue
    const ws = t.where.filter((w) => w.lch)
    let is: Lch | undefined
    if (!t.where.length) is = t.lch
    else if (new Set(ws.map((w) => keyOf(w.lch!))).size === 1) is = ws[0]!.lch
    else if (scope === undefined) is = last(ws, (w) => plain(w.scope))?.lch
    else is = (last(ws, (w) => w.scope === scope) ?? last(ws, (w) => sameRule(w.scope, scope)))?.lch
    if (is && keyOf(is) === key) fit.push(t)
  }
  if (fit.length > 1) fit = fittest(fit, (t) => t, new Set(forName ? wordsOf(forName) : []))
  return fit.length === 1 ? fit[0] : undefined
}
