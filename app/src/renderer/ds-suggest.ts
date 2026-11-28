// What the Design system view works out from the variables it was given (ds-space.tsx draws it):
// which names are one ramp, and what the page could do with its variables. No DOM here: a colour
// is the numbers the page's own engine said for it (Token.lch), so all of it runs in a test.
import type { Lch, LooseValue, Token, TokenPair } from "../../../overlay/protocol-tokens"
import { contrast, rgbOfLch, write } from "./colour"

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
/** A tier's name for the palette: --md-ref-palette-primary40, --primitive-blue, --core-red-500. */
const TIER = /^(palette|ref|reference|primitives?|base|core)$/i

/** The last word of the name is a colour's (a step after it or not). */
function hueName(name: string): boolean {
  const segs = (STEP.exec(name)?.[1] ?? name).split(/[-_]/).filter(Boolean)
  let last = segs.pop()
  if (last && SHADE.test(last) && segs.length) last = segs.pop()
  return !!last && HUE.test(last)
}
/** A palette tier is named, and a step or a colour's name comes after it. */
function tierName(name: string): boolean {
  const segs = name.split(/[-_]/).filter(Boolean)
  const at = segs.findIndex((s) => TIER.test(s))
  return at >= 0 && at < segs.length - 1 && (STEP.test(name) || HUE.test(segs[segs.length - 1]!))
}
/** One ramp of colour: lightness goes one way along the steps (one step may go against it: an
 *  alpha ramp and a dark theme's wobble; of four steps or fewer, none), and the steps that have a
 *  hue are within a quarter turn of each other (--chart-1 … --chart-5 are five colours, not one). */
function oneRamp(f: Family): boolean {
  const ls = f.tokens.filter((t) => t.lch && !edited(t)).map((t) => t.lch!)
  let up = 0, down = 0
  for (let i = 1; i < ls.length; i++) {
    const d = ls[i]![0] - ls[i - 1]![0]
    if (d > 0.005) up++
    else if (d < -0.005) down++
  }
  if (Math.min(up, down) > (ls.length > 4 ? 1 : 0)) return false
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
  return { palette, named }
}

// ── suggestions ─────────────────────────────────────────────────────────────────────────────────
// What the page could do with its variables, worked out from what was read and nothing else (no
// model): a pair of variables that is hard to read, a value written out where a variable says
// it, a value written out often with no variable, two variables that are one colour or nearly, a
// theme that leaves a variable out, variables nothing uses. Each is a line for the agent, sent
// with the rest when it is picked.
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
  use: "Written out where a variable says it",
  refer: "A palette colour written out again",
  same: "One colour, two names in the palette",
  theme: "Missing in a theme",
  add: "Written out, and no variable says it",
  lack: "A colour the palette does not have",
  scale: "Scales",
  unused: "Not used",
} as const
/** The headings, in the order they are shown: by how safely one can act on what is under them
 *  (a pair that cannot be read and a slip come before a matter of taste, and tidying up last). */
export const GROUPS: readonly string[] = [G.contrast, G.near, G.use, G.refer, G.same, G.theme, G.add, G.lack, G.scale, G.unused]

const WORDS = { colour: "colour", space: "spacing", radius: "radius", text: "text size" } as const
const code = (s: string) => `\`${s}\``
const rules = (n: number) => `${n} ${n === 1 ? "rule" : "rules"}`
const list = (names: string[], max = 12) => names.slice(0, max).map(code).join(", ") + (names.length > max ? ` and ${names.length - max} more` : "")
const sum = (ts: Token[]) => ts.reduce((n, t) => n + t.uses, 0)
/** The root's own rules, which every theme starts from. */
const plain = (scope: string) => scope.split(",").every((s) => /^(:root|html|:host)$/.test(s.trim()))
/** A colour as sRGB shows it, to tell two apart by; and where it is in OKLab, to tell how far. */
const keyOf = (c: Lch) => {
  const x = rgbOfLch(c)
  return [x.r, x.g, x.b, x.a].map((v) => Math.round(v * 255)).join(",")
}
/** …and as a hex, to draw it (what a rule writes may be only its numbers). */
const hexOf = (c: Lch) => write("hex", { l: c[0], c: c[1], h: c[2] }, c[3])
const labOf = (c: Lch) => ({ l: c[0], a: c[1] * Math.cos((c[2] * Math.PI) / 180), b: c[1] * Math.sin((c[2] * Math.PI) / 180) })
/** Said to one place, and never rounded up over a threshold it is under. */
const ratio = (x: number) => String(Math.floor(x * 10) / 10)

/** The suggestions, in the order to show them: by heading (GROUPS), and under a heading the
 *  heaviest first (the most rules, the most used variables, the furthest under the threshold). */
export function suggest(tokens: readonly Token[], loose: readonly LooseValue[], pairs: readonly TokenPair[]): Suggestion[] {
  const out: Array<{ weight: number; s: Suggestion }> = []
  const add = (weight: number, s: Suggestion) => out.push({ weight, s })
  const byName = new Map(tokens.map((t) => [t.name, t]))
  const off = new Set(tokens.filter(edited).map((t) => t.name))

  for (const read of loose) {
    // (A variable being edited says another value by the moment: not what to point a rule at.)
    const named = read.tokens.filter((n) => !off.has(n))
    if (read.tokens.length && !named.length) continue
    // (The engine says a rule's `#111827` as rgb(17, 24, 39): said here as the hex it most likely was.)
    const c = read.kind === "colour" && read.lch && /^rgba?\(/.test(read.value) ? read.lch : null
    const l = { ...read, tokens: named, value: c ? hexOf(c) : read.value }
    const eg = l.where.length ? `e.g. ${l.where.map(code).join(", ")}` : ""
    const swatches = l.kind === "colour" ? [l.value] : []
    if (l.tokens.length)
      add(l.rules, {
        id: `use ${l.kind} ${l.value}`,
        group: G.use,
        short: `${l.value} → ${l.tokens[0]}`,
        swatches,
        title: `${l.value} is written out in ${rules(l.rules)}; ${l.tokens[0]} says it`,
        detail: l.where.join(" · "),
        say: `${rules(l.rules)} write the ${WORDS[l.kind]} ${code(l.value)} literally (${eg}): use ${code(`var(${l.tokens[0]})`)} there${l.tokens.length > 1 ? ` (or ${l.tokens.slice(1).map(code).join(", ")}, whichever fits what it is for)` : ""}.`,
        names: l.tokens,
      })
    else
      add(l.rules, {
        id: `add ${l.kind} ${l.value}`,
        group: G.add,
        short: `${l.value}: ${l.kind === "colour" ? "a new variable" : "onto the scale"}`,
        swatches,
        title: `${l.value} is written out in ${rules(l.rules)}, and no variable says it`,
        detail: l.where.join(" · "),
        say: `${rules(l.rules)} write the ${WORDS[l.kind]} ${code(l.value)} literally (${eg}) and no variable has that value: ${l.kind === "colour" ? "add a variable for it, named as the others are, and use it there" : "put it on the scale (a new step, or the nearest one if the difference is not meant) and use the variable there"}.`,
        names: [],
      })
  }

  // Colours, by what their names are: a palette's own or a name for a use. A use that writes a
  // palette colour out could refer to it; two palette names for one colour are one too many; uses
  // that share a colour the palette lacks may want it there. A variable is judged rule by rule
  // (a theme's rule may write a colour out where the root's refers to one), and only by the
  // rules that write a colour themselves: `var(--grey-400, #9ca3af)` refers already.
  const { palette, named } = palettes(tokens)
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
  type Step = { t: Token; scope?: string; lch: Lch }
  const steps: Step[] = []
  const stepsBy = new Map<string, Step[]>()
  for (const t of colours) {
    if (!palette.has(t)) continue
    const ws = written(t, true)
    const one = !t.where.length || new Set(ws.map((w) => keyOf(w.lch))).size === 1
    for (const w of one ? ws.slice(0, 1) : ws) {
      const s: Step = { t, lch: w.lch, ...(one ? {} : { scope: w.scope }) }
      steps.push(s)
      const k = keyOf(w.lch)
      stepsBy.set(k, [...(stepsBy.get(k) ?? []), s])
    }
  }
  const under = (s: Step, scope: string) => s.scope === undefined || s.scope === scope

  // Two palette names for one colour: the same under every rule that declares them (two that
  // agree in one theme and part in another are two colours), and only names a ramp or a colour's
  // name makes palette names: for names of uses, sharing a colour is what they are for.
  const sameBy = new Map<string, Token[]>()
  for (const t of colours) {
    if (!named.has(t) || t.where.some((w) => !w.lch)) continue
    const ws = written(t, true)
    if (!ws.length) continue
    const keys = ws.map((w) => keyOf(w.lch))
    const k = new Set(keys).size === 1 ? keys[0]! : ws.map((w, i) => `${w.scope}=${keys[i]}`).sort().join("|")
    sameBy.set(k, [...(sameBy.get(k) ?? []), t])
  }
  for (const own of sameBy.values()) {
    if (own.length < 2) continue
    const value = own[0]!.value
    add(sum(own), {
      id: `same ${own.map((t) => t.name).join(" ")}`,
      group: G.same,
      short: `${own[0]!.name} = ${own[1]!.name}${own.length > 2 ? "…" : ""}`,
      swatches: [cssOf(own[0]!)],
      title: `${own.map((t) => t.name).join(", ")} are the same colour`,
      detail: value,
      say: `${list(own.map((t) => t.name))} are the same colour (${code(value)}): keep one, or make the others refer to it with var().`,
      names: own.map((t) => t.name),
    })
  }

  // The uses, rule by rule. The rule is named when the variable has more than one ("in `.dark`,
  // `--panel` writes out …"): the others may refer to a variable already.
  type Uses = { scope: string; at: string; value: string; lch: Lch; uses: Token[] }
  const refer = new Map<string, Uses & { step: Step }>()
  const alone = new Map<string, Uses>()
  for (const t of colours) {
    if (palette.has(t)) continue
    for (const w of written(t)) {
      const scope = t.where.length > 1 ? w.scope : ""
      const k = keyOf(w.lch)
      const step = stepsBy.get(k)?.find((s) => under(s, w.scope))
      const id = `${step ? step.t.name : k}|${scope}`
      const at = (step ? refer.get(id) : alone.get(id)) ?? { scope, at: w.scope, value: w.value, lch: w.lch, uses: [] }
      if (!at.uses.includes(t)) at.uses.push(t)
      if (step) refer.set(id, { ...at, step })
      else alone.set(id, at)
    }
  }
  const inRule = (scope: string) => (scope ? `in ${code(scope)}, ` : "")
  const inTitle = (scope: string) => (scope ? ` in ${scope}` : "")
  for (const g of refer.values()) {
    const own = g.step.t, names = g.uses.map((t) => t.name), n = names.length
    add(sum(g.uses) + n, {
      id: `refer ${own.name}${g.scope ? ` ${g.scope}` : ""}`,
      group: G.refer,
      short: `${n === 1 ? names[0] : n} → ${own.name}`,
      swatches: [cssOf(own)],
      title: `${n === 1 ? `${names[0]} writes` : `${n} variables write`} out ${g.value}${inTitle(g.scope)}, which is ${own.name}`,
      detail: n === 1 ? "" : names.join(" · "),
      say: `${inRule(g.scope)}${list(names, 40)} ${n === 1 ? "writes" : "write"} out ${code(g.value)}, which is ${code(own.name)}: make ${n === 1 ? "it" : "them"} refer to it, ${code(`var(${own.name})`)}, unless the build writes the values in on purpose.`,
      names,
    })
  }
  // A use's colour the palette does not have: a hair off one it has (likely a slip), or shared
  // by three uses or more (likely a colour the palette wants; said only of a page that has a
  // palette, since without one sharing a colour is all its variables do).
  const nears: Array<{ weight: number; s: Suggestion }> = []
  for (const g of alone.values()) {
    const lab = labOf(g.lch)
    let best: Step | undefined
    let d = 0.02
    for (const s of steps) {
      if (!under(s, g.at) || Math.abs(s.lch[3] - g.lch[3]) > 0.01) continue
      const o = labOf(s.lch)
      const x = Math.hypot(o.l - lab.l, o.a - lab.a, o.b - lab.b)
      if (x < d) {
        d = x
        best = s
      }
    }
    const names = g.uses.map((t) => t.name), n = names.length
    if (best)
      nears.push({
        weight: sum(g.uses) + n,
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
    else if (n >= 3 && steps.length >= 3)
      add(sum(g.uses) + n, {
        id: `lack ${names[0]}${g.scope ? ` ${g.scope}` : ""}`,
        group: G.lack,
        short: `${n} share ${g.value}`,
        swatches: [hexOf(g.lch)],
        title: `${n} variables are ${g.value}${inTitle(g.scope)}, and the palette has no such colour`,
        detail: names.join(" · "),
        say: `${inRule(g.scope)}${list(names)} are all ${code(g.value)}, which no palette variable has: add it to the palette and make them refer to it, if it is one colour of the design.`,
        names,
      })
  }
  out.push(...nears.sort((a, b) => b.weight - a.weight).slice(0, 40))

  // Contrast, of the pairs the page's rules really make (text in one variable on a ground in
  // another), and of the pairs the names make where no rule was seen to: --x-foreground on --x,
  // --on-x on --x, --foreground on --background. Under 4.5 to 1 is said; whether it matters is
  // the reader's to tell (large text and a control's edge need 3, a disabled state nothing). As
  // the root has them: another theme's values are not weighed.
  const low: Array<{ weight: number; s: Suggestion }> = []
  const seen = new Set<string>()
  const pair = (fgName: string, bgName: string, p?: TokenPair) => {
    const fg = byName.get(fgName), bg = byName.get(bgName)
    if (!fg || !bg || fg === bg || seen.has(`${fgName} ${bgName}`)) return
    seen.add(`${fgName} ${bgName}`)
    if (fg.kind !== "colour" || bg.kind !== "colour" || !fg.lch || !bg.lch || edited(fg) || edited(bg)) return
    // (Nearly see-through: a wash over something else, and what is under it is not known.)
    if (fg.lch[3] < 0.5 || bg.lch[3] < 0.5) return
    const r = contrastOf(fg.lch, bg.lch)
    if (r >= 4.5) return
    const where = p ? `in ${rules(p.rules)}${p.where.length ? ` (e.g. ${p.where.slice(0, 3).join(", ")})` : ""}` : "by their names"
    low.push({
      // (Under 3 is too little for anything; then the least first, and of equals the most rules.)
      weight: (r < 3 ? 100 : 0) + (4.5 - r) + Math.min(p?.rules ?? 0, 999) / 1e4,
      s: {
        id: `contrast ${fgName} ${bgName}`,
        group: G.contrast,
        short: `${fgName} on ${bgName}: ${ratio(r)}`,
        swatches: [cssOf(fg), cssOf(bg)],
        title: `${fgName} on ${bgName}: ${ratio(r)} to 1, ${where}`,
        detail: p ? p.where.join(" · ") : "",
        say: `${code(fgName)} on ${code(bgName)} has a contrast of ${ratio(r)} to 1 (${p ? `${rules(p.rules)} use them together${p.where.length ? `, e.g. ${p.where.slice(0, 3).map(code).join(", ")}` : ""}` : "paired by their names"}): bring it to 4.5 for body text, or to 3 if it is only large text or a control's edge; if it is neither (a disabled state, decoration), leave it.`,
        names: [fgName, bgName],
      },
    })
  }
  for (const p of pairs) pair(p.fg, p.bg, p)
  for (const t of tokens) {
    const fore = /^(.*)-foreground$/.exec(t.name)
    if (fore) pair(t.name, fore[1]!)
    const on = /^(--(?:[\w-]*-)?)on-(.+)$/.exec(t.name)
    if (on) pair(t.name, on[1]! + on[2]!)
  }
  pair("--foreground", "--background")
  out.push(...low.sort((a, b) => b.weight - a.weight).slice(0, 20))

  // A theme that leaves a variable out. A theme is a rule other than the root's own that
  // declares again half or more of the uses' colours (and five at least); a use the root writes
  // a colour for and the theme says nothing of keeps the root's colour there. One line a theme.
  const tier = tokens.filter((t) => t.kind === "colour" && !t.local && !palette.has(t) && t.where.some((w) => plain(w.scope)))
  const themes = new Map<string, Set<Token>>()
  for (const t of tier) for (const w of t.where) if (!plain(w.scope)) themes.set(w.scope, (themes.get(w.scope) ?? new Set<Token>()).add(t))
  for (const [scope, has] of themes) {
    if (has.size < 5 || has.size * 2 < tier.length) continue
    const missing = tier.filter((t) => !has.has(t) && !edited(t) && t.where.some((w) => plain(w.scope) && w.lch))
    if (!missing.length) continue
    const names = missing.map((t) => t.name), n = names.length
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
  for (const fs of sets.values()) {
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

  // Variables no rule uses. A family that goes unused whole, or mostly, is one line (a library
  // imported whole brings hundreds of names: a line for "--tomato-*" says more than forty names
  // and "and 300 more"); the rest are one line together. (An edited one counts as before: its
  // value is not what this is about.)
  const idle = (t: Token) => !t.uses
  const declared = tokens.filter((t) => !t.local && t.where.length > 0)
  const told = new Set<Token>()
  for (const f of families(declared).ramps) {
    const un = f.tokens.filter(idle), n = f.tokens.length, star = starOf(f)
    if (un.length < 3 || un.length * 2 <= n) continue
    for (const t of un) told.add(t)
    const colour = f.tokens.filter((t) => t.kind === "colour")
    const whole = un.length === n
    add(un.length, {
      id: `unused ${f.base}`,
      group: G.unused,
      short: whole ? `${star} unused` : `${star}: ${un.length} of ${n} unused`,
      swatches: colour.length === n ? [colour[0]!, colour[Math.floor(n / 2)]!, colour[n - 1]!].map(cssOf) : [],
      title: whole ? `${star}: none of its ${n} steps is used` : `${star}: ${un.length} of ${n} unused`,
      detail: un.map((t) => t.name).join(" · "),
      say: whole
        ? `No rule on the page uses any of the ${n} ${code(star)} variables: if they come with a library imported whole, import only the scales in use; otherwise remove them, unless something else (a script, another page) uses them.`
        : `No rule on the page uses ${un.length} of the ${n} ${code(star)} variables (${list(un.map((t) => t.name), 20)}): remove those that nothing else (a script, another page) uses either.`,
      names: un.slice(0, 40).map((t) => t.name),
    })
  }
  const unused = declared.filter((t) => idle(t) && !told.has(t))
  if (unused.length)
    // (Under the families: weighed as nothing, whatever their number.)
    add(-1, {
      id: "unused",
      group: G.unused,
      short: `${unused.length} unused`,
      swatches: [],
      title: `No rule uses ${unused.length === 1 ? unused[0]!.name : `${unused.length} variables`}`,
      detail: unused.map((t) => t.name).join(" · "),
      say: `No rule on the page uses ${list(unused.map((t) => t.name), 40)}: remove ${unused.length === 1 ? "it" : "those"} that nothing else (a script, another page) uses either.`,
      names: unused.slice(0, 40).map((t) => t.name),
    })

  // (A sort keeps the order found among equals.)
  return out.sort((a, b) => GROUPS.indexOf(a.s.group) - GROUPS.indexOf(b.s.group) || b.weight - a.weight).map((x) => x.s)
}
