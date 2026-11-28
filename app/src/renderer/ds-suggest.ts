// What the Design system view works out from the variables it was given (ds-space.tsx draws it):
// which names are one ramp, and what the page could do with its variables. No DOM here: a colour
// is the numbers the page's own engine said for it (Token.lch), so all of it runs in a test.
import type { LooseValue, Token } from "../../../overlay/protocol-tokens"
import { toOklab, toOklch, write, type Rgb } from "./colour"

/** The colour a token is, as CSS the window can draw. */
export const cssOf = (t: Token) => t.css ?? t.value

// ── families: --sand-0 … --sand-400 are one ramp ────────────────────────────────────────────────
const STEP = /^(.*?)[-_]?(\d+(?:[._]\d+)?)$/
export type Family = { base: string; tokens: Token[] }
/** Names that differ only in a number at the end, three or more: a family, in the numbers'
 *  order. The rest, by name. */
export function families(list: Token[]): { ramps: Family[]; rest: Token[] } {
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

// ── suggestions ─────────────────────────────────────────────────────────────────────────────────
// What the page could do with its variables, worked out from what was read and nothing else (no
// model): a value written out where a variable says it, a value written out often with no
// variable, two variables that are one colour or nearly, variables nothing uses. Each is a line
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
const WORDS = { colour: "colour", space: "spacing", radius: "radius", text: "text size" } as const
const code = (s: string) => `\`${s}\``
const rules = (n: number) => `${n} ${n === 1 ? "rule" : "rules"}`
/** `var(--other)` and nothing else: the variable is another one's name for the same value. */
const aliasOf = (t: Token) => t.where.length > 0 && t.where.every((w) => /^var\(\s*--[\w-]+\s*\)$/.test(w.value))
/** A colour's own name, as a palette's steps are called (--grey-100, --brand-blue-500). */
const HUE = /^(gr[ae]y|white|black|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|magenta|pink|rose|slate|zinc|neutral|stone|sand|brown|gold|silver|mint|navy|coral|peach|olive|cream|ink|mono)$/i

export function suggest(tokens: readonly Token[], loose: readonly LooseValue[], rgbOf: (css: string) => Rgb | null): Suggestion[] {
  const out: Suggestion[] = []
  for (const read of loose) {
    // (The engine says a rule's `#111827` as rgb(17, 24, 39): said here as the hex it most likely was.)
    const c = read.kind === "colour" && /^rgba?\(/.test(read.value) ? rgbOf(read.value) : null
    const l = c ? { ...read, value: write("hex", toOklch(c), c.a) } : read
    const eg = l.where.length ? `e.g. ${l.where.map(code).join(", ")}` : ""
    const swatches = l.kind === "colour" ? [l.value] : []
    if (l.tokens.length)
      out.push({
        id: `use ${l.kind} ${l.value}`,
        group: "Written out where a variable says it",
        short: `${l.value} → ${l.tokens[0]}`,
        swatches,
        title: `${l.value} is written out in ${rules(l.rules)}; ${l.tokens[0]} says it`,
        detail: l.where.join(" · "),
        say: `${rules(l.rules)} write the ${WORDS[l.kind]} ${code(l.value)} literally (${eg}): use ${code(`var(${l.tokens[0]})`)} there${l.tokens.length > 1 ? ` (or ${l.tokens.slice(1).map(code).join(", ")}, whichever fits what it is for)` : ""}.`,
        names: l.tokens,
      })
    else
      out.push({
        id: `add ${l.kind} ${l.value}`,
        group: "Written out, and no variable says it",
        short: `${l.value}: ${l.kind === "colour" ? "a new variable" : "onto the scale"}`,
        swatches,
        title: `${l.value} is written out in ${rules(l.rules)}, and no variable says it`,
        detail: l.where.join(" · "),
        say: `${rules(l.rules)} write the ${WORDS[l.kind]} ${code(l.value)} literally (${eg}) and no variable has that value: ${l.kind === "colour" ? "add a variable for it, named as the others are, and use it there" : "put it on the scale (a new step, or the nearest one if the difference is not meant) and use the variable there"}.`,
        names: [],
      })
  }
  // Colours that are one colour under several names. Counted a colour, not a pair (a white with
  // ten names is one line, not forty-five), and by what the names are: a palette's own (--grey-100,
  // a numbered step of a colour's name, or one other variables refer to) or a name for a use
  // (--status-neutral). A use that writes a palette colour out could refer to it; two palette
  // names for one colour are one too many; uses that share a colour the palette lacks may want it there.
  const referred = new Set<string>()
  for (const t of tokens) for (const w of t.where) for (const m of w.value.matchAll(/var\(\s*(--[\w-]+)/g)) referred.add(m[1]!)
  const palette = (t: Token) => {
    const m = STEP.exec(t.name)
    return (!!m && HUE.test(m[1]!.split(/[-_]/).pop() ?? "")) || (referred.has(t.name) && !aliasOf(t))
  }
  type Lab = { l: number; a: number; b: number }
  const colours = tokens.filter((t) => t.kind === "colour" && !t.local && t.set === undefined && !aliasOf(t)).slice(0, 2000)
  const byColour = new Map<string, { tokens: Token[]; lab: Lab; alpha: number }>()
  for (const t of colours) {
    const c = rgbOf(cssOf(t))
    if (!c) continue
    const key = [c.r, c.g, c.b, c.a].map((x) => Math.round(x * 255)).join(",")
    const at = byColour.get(key) ?? { tokens: [], lab: toOklab(c), alpha: c.a }
    at.tokens.push(t)
    byColour.set(key, at)
  }
  const list = (names: string[], max = 12) => names.slice(0, max).map(code).join(", ") + (names.length > max ? ` and ${names.length - max} more` : "")
  const alone: Array<{ uses: Token[]; lab: Lab; alpha: number }> = []
  const steps: Array<{ t: Token; lab: Lab; alpha: number }> = []
  for (const g of byColour.values()) {
    const own = g.tokens.filter(palette)
    // (Only a use a readable rule writes out: of the others it is not known how they are written.)
    const uses = g.tokens.filter((t) => !palette(t) && t.where.length > 0)
    const value = g.tokens[0]!.value
    for (const t of own) steps.push({ t, lab: g.lab, alpha: g.alpha })
    if (own.length > 1)
      out.push({
        id: `same ${own.map((t) => t.name).join(" ")}`,
        group: "One colour, two names in the palette",
        short: `${own[0]!.name} = ${own[1]!.name}${own.length > 2 ? "…" : ""}`,
        swatches: [cssOf(own[0]!)],
        title: `${own.map((t) => t.name).join(", ")} are the same colour`,
        detail: value,
        say: `${list(own.map((t) => t.name))} are the same colour (${code(value)}): keep one, or make the others refer to it with var().`,
        names: own.map((t) => t.name),
      })
    if (own.length && uses.length)
      out.push({
        id: `refer ${own[0]!.name}`,
        group: "A palette colour written out again",
        short: `${uses.length} → ${own[0]!.name}`,
        swatches: [cssOf(own[0]!)],
        title: `${uses.length === 1 ? `${uses[0]!.name} writes` : `${uses.length} variables write`} out ${value}, which is ${own[0]!.name}`,
        detail: "",
        say: `${list(uses.map((t) => t.name), 40)} ${uses.length === 1 ? "writes" : "write"} out ${code(value)}, which is ${code(own[0]!.name)}: make ${uses.length === 1 ? "it" : "them"} refer to it, ${code(`var(${own[0]!.name})`)}, unless the build writes the values in on purpose.`,
        names: uses.map((t) => t.name),
      })
    if (!own.length && uses.length) alone.push({ uses, lab: g.lab, alpha: g.alpha })
  }
  // A use's colour the palette does not have: a hair off one it has (likely a slip), or shared
  // by three uses or more (likely a colour the palette wants).
  let near = 0
  for (const g of alone) {
    let best: (typeof steps)[number] | undefined
    let d = 0.02
    for (const s of steps) {
      if (Math.abs(s.alpha - g.alpha) > 0.01) continue
      const x = Math.hypot(s.lab.l - g.lab.l, s.lab.a - g.lab.a, s.lab.b - g.lab.b)
      if (x < d) {
        d = x
        best = s
      }
    }
    const names = g.uses.map((t) => t.name), value = g.uses[0]!.value
    if (best && near++ < 40)
      out.push({
        id: `near ${names[0]} ${best.t.name}`,
        group: "A hair off a palette colour",
        short: `${names[0]} ≈ ${best.t.name}`,
        swatches: [cssOf(g.uses[0]!), cssOf(best.t)],
        title: `${names.length === 1 ? names[0] : `${names.length} variables`} (${value}) ${names.length === 1 ? "is" : "are"} almost ${best.t.name} (${best.t.value})`,
        detail: "",
        say: `${list(names)} (${code(value)}) ${names.length === 1 ? "is" : "are"} almost ${code(best.t.name)} (${code(best.t.value)}): use the palette's colour if the difference is not meant.`,
        names: [...names, best.t.name],
      })
    else if (!best && names.length >= 3)
      out.push({
        id: `lack ${names[0]}`,
        group: "A colour the palette does not have",
        short: `${names.length} share ${value}`,
        swatches: [cssOf(g.uses[0]!)],
        title: `${names.length} variables are ${value}, and the palette has no such colour`,
        detail: "",
        say: `${list(names)} are all ${code(value)}, which no palette variable has: add it to the palette and make them refer to it, if it is one colour of the design.`,
        names,
      })
  }
  const unused = tokens.filter((t) => !t.uses && !t.local && t.where.length > 0)
  if (unused.length)
    out.push({
      id: "unused",
      group: "Not used",
      short: `${unused.length} unused`,
      swatches: [],
      title: `No rule uses ${unused.length === 1 ? unused[0]!.name : `${unused.length} variables`}`,
      detail: unused.map((t) => t.name).join(" · "),
      say: `No rule on the page uses ${unused.slice(0, 40).map((t) => code(t.name)).join(", ")}${unused.length > 40 ? ` and ${unused.length - 40} more` : ""}: remove ${unused.length === 1 ? "it" : "those"} that nothing else (a script, another page) uses either.`,
      names: unused.slice(0, 40).map((t) => t.name),
    })
  return out
}
