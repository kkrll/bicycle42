// The Design system view's advice (src/renderer/ds-suggest.ts): what is a palette's variable and
// what a use's, and each kind of suggestion, on small sets of variables written out by hand after
// the libraries the advice was wrong about (Bootstrap, shadcn, Radix, Material, Open Props).
//
//   node scripts/build.mjs --tests && node --test dist/test/ds-suggest.test.cjs
import { test } from "node:test"
import assert from "node:assert/strict"
import type { Lch, LooseValue, Token, TokenPair, TokenWhere } from "../../overlay/protocol-tokens"
import { toOklch, write } from "../src/renderer/colour"
import { GROUPS, aliasName, contrastOf, families, suggest, type Suggestion } from "../src/renderer/ds-suggest"

const lch = (hex: string, alpha = 1): Lch => {
  const o = toOklch({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255, a: 1 })
  return [o.l, o.c, o.h, alpha]
}
/** A rule's declaration: a hex is a colour written out, anything else (a `var()`) is not. */
const at = (scope: string, value: string): TokenWhere => ({ scope, value, ...(value.startsWith("#") ? { lch: lch(value) } : {}) })
/** A colour variable: what it comes to on the root, and its rules (`:root` writing that, if none are given). */
const col = (name: string, is: string, where: TokenWhere[] = [at(":root", is)], more: Partial<Token> = {}): Token => ({ name, kind: "colour", value: is, lch: lch(is), where, uses: 1, ...more })
const size = (name: string, px: number, more: Partial<Token> = {}): Token => ({ name, kind: "size", value: `${px}px`, size: px, where: [{ scope: ":root", value: `${px}px` }], uses: 1, ...more })
/** A ramp of one hue, light to dark: --tomato-1 … --tomato-12. */
const ramp = (base: string, steps: number[], hue: number, more: Partial<Token> = {}): Token[] =>
  steps.map((n, i) => {
    const hex = write("hex", { l: 0.97 - (0.8 * i) / (steps.length - 1), c: 0.1, h: hue })
    return col(`${base}${n}`, hex, undefined, more)
  })
const in_ = (all: Suggestion[], group: string) => all.filter((s) => s.group === group)
const NO_PALETTE = "A colour the palette does not have", REFER = "A palette colour written out again", SAME = "One colour, two names in the palette"

test("Bootstrap: --bs-blue is the palette's, and the uses that write it out could refer to it", () => {
  const all = suggest([col("--bs-blue", "#0d6efd"), col("--bs-primary", "#0d6efd"), col("--bs-link-color", "#0d6efd"), col("--bs-focus", "#0d6efd")], [], [])
  assert.deepEqual(in_(all, NO_PALETTE), [])
  assert.deepEqual(in_(all, SAME), [])
  const [r] = in_(all, REFER)
  assert.deepEqual(r!.names, ["--bs-primary", "--bs-link-color", "--bs-focus"])
  assert.match(r!.say, /^`--bs-primary`, `--bs-link-color`, `--bs-focus` write out `#0d6efd`, which is `--bs-blue`: make them refer to it, `var\(--bs-blue\)`, unless the build writes the values in on purpose\.$/)
})

test("--color-white is the palette's; so is a step of --primary-50 … --primary-900, which has no colour's name", () => {
  const white = suggest([col("--color-white", "#ffffff"), col("--surface", "#ffffff"), col("--card", "#ffffff"), col("--popover", "#ffffff")], [], [])
  assert.deepEqual(in_(white, NO_PALETTE), [])
  assert.deepEqual(in_(white, REFER)[0]!.names, ["--surface", "--card", "--popover"])

  const primary = ramp("--primary-", [50, 100, 200, 300, 400, 500, 600, 700, 800, 900], 260)
  const p600 = primary[6]!
  const all = suggest([...primary, col("--button-bg", p600.value), col("--link", p600.value)], [], [])
  assert.deepEqual(in_(all, NO_PALETTE), [])
  assert.match(in_(all, REFER)[0]!.say, /`--button-bg`, `--link` write out .* which is `--primary-600`/)
})

test("a palette's names from Radix, Material, Open Props and Geist are known as such", () => {
  for (const name of ["--tomato-9", "--md-ref-palette-primary40", "--choco-5", "--ds-gray-alpha-400", "--gray-a3", "--primitive-brand-500"]) {
    const all = suggest([col(name, "#e54d2e"), col("--accent", "#e54d2e")], [], [])
    assert.equal(in_(all, REFER)[0]?.names.join(), "--accent", name)
  }
  // A whole Radix scale, with nothing in its name to tell: its steps are the palette's.
  const tomato = ramp("--tomato-", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 30)
  assert.match(in_(suggest([...tomato, col("--danger", tomato[8]!.value)], [], []), REFER)[0]!.say, /which is `--tomato-9`/)
  // Five colours under one name and a number are not a ramp: --chart-1 … --chart-5.
  const chart = ["#e76e50", "#2a9d90", "#274754", "#e8c468", "#f4a462"].map((hex, i) => col(`--chart-${i + 1}`, hex))
  assert.deepEqual(in_(suggest([...chart, col("--series", "#2a9d90")], [], []), REFER), [])
  // A name for a use is not the palette's for being referred to.
  assert.deepEqual(in_(suggest([col("--brand", "#e54d2e", undefined, { uses: 9 }), col("--accent", "#e54d2e")], [], []), REFER), [])
})

test("shadcn: uses that share a colour in one theme and part in another are not one colour, nor a palette", () => {
  const themed = (name: string, light: string, dark: string) => col(name, light, [at(":root", light), at(".dark", dark)])
  const alias = (name: string, of: string, is: string) => col(name, is, [at(":root", `var(${of})`)])
  const tokens = [
    themed("--background", "#ffffff", "#0a0a0a"),
    themed("--card", "#ffffff", "#171717"),
    themed("--popover", "#ffffff", "#262626"),
    alias("--color-background", "--background", "#ffffff"),
    alias("--color-card", "--card", "#ffffff"),
    alias("--color-popover", "--popover", "#ffffff"),
  ]
  const all = suggest(tokens, [], [])
  assert.deepEqual(in_(all, SAME), [])
  assert.deepEqual(in_(all, REFER), [])
  assert.deepEqual(in_(all, NO_PALETTE), [])
  assert.ok(!all.some((s) => /same colour|palette/.test(s.say)), JSON.stringify(all.map((s) => s.say)))
  // …and three uses that are one colour in every theme are not "two names in the palette" either.
  assert.deepEqual(in_(suggest([col("--surface", "#fafafa"), col("--panel", "#fafafa"), col("--sheet", "#fafafa")], [], []), SAME), [])

  // Two names in the palette are still said, when they agree under every rule…
  const two = suggest([col("--gray-100", "#f3f4f6"), col("--slate-100", "#f3f4f6")], [], [])
  assert.match(in_(two, SAME)[0]!.say, /^`--gray-100`, `--slate-100` are the same colour/)
  // …and not when another theme parts them.
  assert.deepEqual(in_(suggest([themed("--gray-100", "#f3f4f6", "#111111"), themed("--slate-100", "#f3f4f6", "#222222")], [], []), SAME), [])
})

test("a reference with a fallback is a reference; a variable is judged rule by rule", () => {
  assert.equal(aliasName("var(--gray-400)"), "--gray-400")
  assert.equal(aliasName(" var( --gray-400 , #9ca3af) "), "--gray-400")
  assert.equal(aliasName("var(--a, var(--b, rgb(0 0 0)))"), "--a")
  for (const v of ["#9ca3af", "hsl(var(--h) 50% 50%)", "var(--a) var(--b)", "var(--a, 0) var(--b)", "calc(var(--a) * 2)", "var(--a"]) assert.equal(aliasName(v), undefined, v)

  const fallback = suggest([col("--gray-400", "#9ca3af"), col("--muted", "#9ca3af", [at(":root", "var(--gray-400, #9ca3af)")])], [], [])
  assert.deepEqual(in_(fallback, REFER), [])

  const tokens = [
    col("--gray-100", "#f3f4f6"),
    col("--gray-900", "#111111"),
    col("--panel", "#f3f4f6", [at(":root", "var(--gray-100)"), at(".dark", "#111111")]),
  ]
  const refer = in_(suggest(tokens, [], []), REFER)
  assert.equal(refer.length, 1)
  assert.deepEqual(refer[0]!.names, ["--panel"])
  assert.match(refer[0]!.say, /^in `\.dark`, `--panel` writes out `#111111`, which is `--gray-900`: make it refer to it, `var\(--gray-900\)`/)
})

test("contrast: of the pairs the rules make, and those the names make; the worst first", () => {
  assert.ok(Math.abs(contrastOf(lch("#000000"), lch("#ffffff")) - 21) < 1e-6)
  // Black at half strength on white is the grey it is seen as (#808080: 3.98 to 1).
  assert.ok(Math.abs(contrastOf(lch("#000000", 0.5), lch("#ffffff")) - 3.98) < 0.02)

  const tokens = [
    col("--card", "#ffffff"),
    col("--muted", "#8a8f98"),
    col("--text", "#111827"),
    col("--faint", "#d1d5db"),
    col("--veil", "#000000", undefined, { lch: lch("#000000", 0.1) }),
    col("--primary", "#facc15"),
    col("--primary-foreground", "#ffffff"),
    col("--md-on-surface", "#777777"),
    col("--md-surface", "#888888"),
    col("--later", "#eeeeee", undefined, { lch: undefined }),
  ]
  const pairs: TokenPair[] = [
    { fg: "--muted", bg: "--card", rules: 12, where: [".hint"] },
    { fg: "--text", bg: "--card", rules: 40, where: ["body"] },
    { fg: "--faint", bg: "--card", rules: 2, where: [".rule"] },
    { fg: "--veil", bg: "--card", rules: 3, where: [".scrim"] },
    { fg: "--later", bg: "--card", rules: 3, where: [".x"] },
  ]
  const low = in_(suggest(tokens, [], pairs), "Low contrast")
  assert.deepEqual(low.map((s) => s.names.join(" on ")), ["--md-on-surface on --md-surface", "--faint on --card", "--primary-foreground on --primary", "--muted on --card"])
  const muted = low[3]!
  assert.match(muted.title, /^--muted on --card: 3\.\d to 1, in 12 rules \(e\.g\. \.hint\)$/)
  assert.match(muted.say, /bring it to 4\.5 for body text, or to 3 if it is only large text or a control's edge; if it is neither/)
  assert.match(low[2]!.title, /by their names$/)

  // Twenty at most.
  const many = Array.from({ length: 30 }, (_, i) => col(`--t${i}x`, "#cccccc"))
  assert.equal(in_(suggest([col("--card", "#ffffff"), ...many], [], many.map((t) => ({ fg: t.name, bg: "--card", rules: 1, where: [] }))), "Low contrast").length, 20)
})

test("a theme that leaves out a use the root writes a colour for: one line for the theme", () => {
  const themed = (name: string, i: number) => col(name, `#f${i}f${i}f${i}`, [at(":root", `#f${i}f${i}f${i}`), at(".dark", `#1${i}1${i}1${i}`)])
  const tokens = [
    ...["--background", "--foreground", "--card", "--border", "--input"].map(themed),
    col("--ring", "#3b82f6"),
    col("--sidebar", "#f7f7f7", [at(":root", "var(--card)")]),
    col("--blue-500", "#3b82f6"),
  ]
  const [t, ...rest] = in_(suggest(tokens, [], []), "Missing in a theme")
  assert.deepEqual(rest, [])
  assert.deepEqual(t!.names, ["--ring"])
  assert.match(t!.say, /^`\.dark` declares 5 of the page's colour variables and not `--ring`, .*if it is meant to be the same in both, leave it\.$/)
  // A rule that sets two of them is a component, not a theme.
  const few = tokens.map((x) => (x.where.length === 2 && x.name !== "--card" && x.name !== "--border" ? { ...x, where: x.where.slice(0, 1) } : x))
  assert.deepEqual(in_(suggest(few, [], []), "Missing in a theme"), [])
})

test("scales: a step smaller than the one before, and two scales of the same sizes", () => {
  const space = [4, 8, 16, 12, 24].map((px, i) => size(`--space-${i + 1}`, px))
  const gap = [4, 8, 12].map((px, i) => size(`--gap-${i + 1}`, px))
  const pad = [4, 8, 12].map((px, i) => size(`--pad-${i + 1}`, px))
  const falling = [32, 24, 16, 8].map((px, i) => size(`--inset-${i + 1}`, px))
  const unknown = [1, 2, 3].map((n) => size(`--fluid-${n}`, 0, { size: undefined, value: "clamp(1rem, 2vw, 2rem)" }))
  const scales = in_(suggest([...space, ...gap, ...pad, ...falling, ...unknown], [], []), "Scales")
  assert.deepEqual(scales.map((s) => s.id).sort(), ["order --space", "scales --gap --pad"])
  assert.deepEqual(scales.find((s) => s.id === "order --space")!.names, ["--space-4"])
  assert.match(scales.find((s) => s.id.startsWith("scales"))!.say, /`--gap-\*`, `--pad-\*` hold the same 3 sizes .* if they are meant as one scale\.$/)
})

test("not used: a family is one line, the loose names another", () => {
  const tomato = ramp("--tomato-", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 30, { uses: 0 })
  const jade = ramp("--jade-", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 170, { uses: 0 }).map((t, i) => (i < 3 ? { ...t, uses: 2 } : t))
  const sky = ramp("--sky-", [1, 2, 3, 4], 230, { uses: 3 }).map((t, i) => (i === 0 ? { ...t, uses: 0 } : t))
  const unused = in_(suggest([...tomato, ...jade, ...sky, col("--legacy", "#123456", undefined, { uses: 0 })], [], []), "Not used")
  assert.deepEqual(unused.map((s) => s.title), ["--tomato-*: none of its 12 steps is used", "--jade-*: 9 of 12 unused", "No rule uses 2 variables"])
  assert.match(unused[0]!.say, /import only the scales in use; otherwise remove them, unless something else \(a script, another page\) uses them\.$/)
  assert.doesNotMatch(unused[0]!.say, /--tomato-1`/)
  assert.deepEqual(unused[2]!.detail, "--sky-1 · --legacy")
  assert.equal(families(tomato).ramps[0]!.base, "--tomato")
})

test("the order: by heading as GROUPS has them, and under a heading the heaviest first", () => {
  assert.deepEqual(GROUPS, [
    "Low contrast", "A hair off a palette colour", "Written out where a variable says it", "A palette colour written out again", "One colour, two names in the palette",
    "Missing in a theme", "Written out, and no variable says it", "A colour the palette does not have", "Scales", "Not used",
  ])
  const tokens = [
    col("--legacy", "#123456", undefined, { uses: 0 }),
    ...[4, 8, 12].map((px, i) => size(`--gap-${i + 1}`, px)),
    ...[4, 8, 12].map((px, i) => size(`--pad-${i + 1}`, px)),
    col("--gray-100", "#f3f4f6"), col("--slate-100", "#f3f4f6"), col("--blue-500", "#3b82f6"),
    col("--one", "#aa0000"), col("--two", "#aa0000"), col("--three", "#aa0000"),
    col("--accent", "#3b82f6"),
    col("--almost", "#3b82f7"),
    col("--card", "#ffffff"), col("--muted", "#9ca3af"),
  ]
  const loose: LooseValue[] = [
    { kind: "colour", value: "#ff00ff", rules: 9, where: [".a"], tokens: [] },
    { kind: "colour", value: "#3b82f6", rules: 2, where: [".b"], tokens: ["--blue-500", "--accent"] },
    { kind: "colour", value: "rgb(243, 244, 246)", lch: lch("#f3f4f6"), rules: 7, where: [".c"], tokens: ["--gray-100"] },
    { kind: "space", value: "6px", rules: 3, where: [".d"], tokens: [] },
  ]
  const all = suggest(tokens, loose, [{ fg: "--muted", bg: "--card", rules: 4, where: [".hint"] }])
  const groups = all.map((s) => s.group)
  assert.deepEqual([...new Set(groups)], GROUPS.filter((g) => g !== "Missing in a theme"))
  assert.deepEqual(groups, [...groups].sort((a, b) => GROUPS.indexOf(a) - GROUPS.indexOf(b)))
  // The most rules first; the engine's rgb() said as the hex; the first variable as given, the others named.
  const use = in_(all, "Written out where a variable says it")
  assert.deepEqual(use.map((s) => s.short), ["#f3f4f6 → --gray-100", "#3b82f6 → --blue-500"])
  assert.match(use[1]!.say, /use `var\(--blue-500\)` there \(or `--accent`, whichever fits what it is for\)\.$/)
  assert.deepEqual(in_(all, "Written out, and no variable says it").map((s) => s.short), ["#ff00ff: a new variable", "6px: onto the scale"])
  assert.match(in_(all, "A hair off a palette colour")[0]!.say, /^`--almost` \(`#3b82f7`\) is almost `--blue-500` \(`#3b82f6`\): use the palette's colour if the difference is not meant\.$/)
  assert.deepEqual(in_(all, NO_PALETTE)[0]!.names, ["--one", "--two", "--three"])
})

test("a variable the reviewer is editing takes no part; nor does a colour that could not be read", () => {
  const base = [col("--bs-blue", "#0d6efd"), col("--bs-primary", "#0d6efd"), col("--bs-link-color", "#0d6efd"), col("--card", "#ffffff"), col("--muted", "#9ca3af")]
  const pairs: TokenPair[] = [{ fg: "--muted", bg: "--card", rules: 4, where: [".hint"] }]
  const loose: LooseValue[] = [{ kind: "colour", value: "#9ca3af", rules: 3, where: [".x"], tokens: ["--muted"] }]
  const edit = (name: string, how: (t: Token) => Token) => base.map((t) => (t.name === name ? how(t) : t))
  const named = (ts: Token[]) => suggest(ts, loose, pairs).flatMap((s) => s.names)

  assert.deepEqual(named(base), ["--muted", "--card", "--muted", "--bs-primary", "--bs-link-color"])
  // Set on the root element; and set in one of its rules.
  const onRoot = edit("--bs-primary", (t) => ({ ...t, value: "#0d6efe", set: "#0d6efe", was: "#0d6efd", lch: lch("#0d6efe"), where: [at(":root", "#0d6efe")] }))
  assert.deepEqual(named(onRoot), ["--muted", "--card", "--muted", "--bs-link-color"])
  const inRule = edit("--muted", (t) => ({ ...t, value: "#9ca3b0", lch: lch("#9ca3b0"), where: [{ ...at(":root", "#9ca3b0"), set: "#9ca3b0", was: "#9ca3af" }] }))
  assert.deepEqual(named(inRule), ["--bs-primary", "--bs-link-color"])
  // The palette's own, edited: nothing is measured against it, and nothing new is said for its absence.
  const blue = edit("--bs-blue", (t) => ({ ...t, value: "#0d6eff", set: "#0d6eff", was: "#0d6efd", lch: lch("#0d6eff"), where: [at(":root", "#0d6eff")] }))
  assert.deepEqual(named(blue), ["--muted", "--card", "--muted"])

  // light-dark() and the like, which the page has not said a colour for.
  const unread = edit("--bs-primary", (t) => ({ ...t, value: "light-dark(#0d6efd, #fff)", lch: undefined, where: [{ scope: ":root", value: "light-dark(#0d6efd, #fff)" }] }))
  assert.deepEqual(named(unread), ["--muted", "--card", "--muted", "--bs-link-color"])
  const unreadCard = edit("--card", (t) => ({ ...t, lch: undefined, where: [{ scope: ":root", value: "light-dark(#fff, #000)" }] }))
  assert.deepEqual(named(unreadCard), ["--muted", "--bs-primary", "--bs-link-color"])
})

// ── whole pages ─────────────────────────────────────────────────────────────────────────────────
// Token sets as the page side sends them for real stylesheets (Tailwind 4 with shadcn, shadcn's
// older bare HSL, Radix, Bootstrap 5.3, Open Props, Material 3): `page()` reads rules as
// overlay/src/tokens/host.js does, closely enough to shape the tokens (a value of numbers only is
// `bare`, a rule's value has its own `lch`, a variable counts the rules that use it).
const sys = (sheet: Sheet, css = "", loose: LooseValue[] = [], extra: Record<string, number> = {}) => {
  const { tokens, pairs } = page(sheet, css, extra)
  return suggest(tokens, loose, pairs)
}
const titles = (all: Suggestion[]) => all.map((s) => s.title)
const NEAR = "A hair off a palette colour", THEME = "Missing in a theme", LOW = "Low contrast", UNUSED = "Not used", USE = "Written out where a variable says it"
const num = (s: string, whole = 1) => (s.endsWith("%") ? (parseFloat(s) / 100) * whole : parseFloat(s))
function hsl2rgb(h: number, s: number, l: number) {
  const k = (n: number) => (n + h / 30) % 12, a = s * Math.min(l, 1 - l)
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return { r: f(0), g: f(8), b: f(4) }
}
function parse(v: string): Lch | null {
  v = v.trim().toLowerCase()
  if (v === "white") v = "#fff"; if (v === "black") v = "#000"
  let m = /^#([0-9a-f]{3,8})$/.exec(v)
  if (m) {
    let h = m[1]!
    if (h.length === 3 || h.length === 4) h = [...h].map((c) => c + c).join("")
    if (h.length !== 6 && h.length !== 8) return null
    const p = (i: number) => parseInt(h.slice(i, i + 2), 16) / 255
    const o = toOklch({ r: p(0), g: p(2), b: p(4), a: 1 })
    return [o.l, o.c < 2e-4 ? 0 : o.c, o.h, h.length === 8 ? p(6) : 1]
  }
  m = /^(rgba?|hsla?|oklch)\((.*)\)$/.exec(v)
  if (!m) return null
  const [body, al] = m[2]!.includes("/") ? m[2]!.split("/").map((s) => s.trim()) : [m[2]!, undefined]
  const ps = body!.split(/\s*,\s*|\s+/).filter(Boolean)
  let alpha = al !== undefined ? num(al) : 1
  if (ps.length === 4) alpha = num(ps.pop()!)
  if (ps.length !== 3 || ps.some((p) => !/^-?[\d.]+(%|deg)?$/.test(p))) return null
  if (m[1] === "oklch") { const c = num(ps[1]!, 0.4); return [num(ps[0]!), c < 2e-4 ? 0 : c, parseFloat(ps[2]!), alpha] }
  const rgb = m[1]!.startsWith("rgb") ? { r: num(ps[0]!, 255) / 255, g: num(ps[1]!, 255) / 255, b: num(ps[2]!, 255) / 255 } : hsl2rgb(parseFloat(ps[0]!), num(ps[1]!), num(ps[2]!))
  const o = toOklch({ ...rgb, a: 1 })
  return [o.l, o.c < 2e-4 ? 0 : o.c, o.h, alpha]
}
const HUE = "red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|magenta|pink|rose|brown|slate|gray|grey|zinc|neutral|stone|black|white"
const COLOUR_NAME = new RegExp(`colou?r|rgb|hsl|bg|fg|text|ink|surface|brand|primary|secondary|accent|background|foreground|border|muted|${HUE}`, "i")
const HSL_PARTS = /^-?[\d.]+(deg|turn|rad)?[\s,]+[\d.]+%[\s,]+[\d.]+%(\s*\/\s*[\d.]+%?)?$/
const RGB_PARTS = /^\d{1,3}[\s,]+\d{1,3}[\s,]+\d{1,3}(\s*\/\s*[\d.]+%?)?$/
const OKLCH_PARTS = /^(\d*\.?\d+)(%?)\s+(\d*\.?\d+)\s+-?\d*\.?\d+(deg)?(\s*\/\s*[\d.]+%?)?$/
const PART = /^-?(\d+\.?\d*|\.\d+)(%|deg|turn|rad)?$/
function bareOf(name: string, v: string, fn: string) {
  const body = v.replace(/\s*\/\s*[\d.]+%?$/, "")
  const parts = body.split(/\s*,\s*|\s+/)
  if (parts.length !== 3 || !parts.every((p) => PART.test(p))) return null
  const commas = body.includes(","), named = COLOUR_NAME.test(name)
  let told = ""
  if (HSL_PARTS.test(v)) told = "hsl"
  else if (named && RGB_PARTS.test(v)) told = "rgb"
  else if (named && !commas) { const m = OKLCH_PARTS.exec(v); if (m && (m[2] || Number(m[1]) <= 1) && Number(m[3]) < 0.5) told = "oklch" }
  for (const f of [fn, told]) { if (!f || !parse(`${f}(${v})`)) continue; return { kind: "colour", css: `${f}(${v})`, bare: commas ? { fn: f, commas: true } : { fn: f } } }
  return null
}
function sizeOf(v: string) { const m = /^(-?[\d.]+)(px|rem|em)$/.exec(v); return m ? parseFloat(m[1]!) * (m[2] === "px" ? 1 : 16) : NaN }
function kindOf(name: string, value: string, fn: string): any {
  const v = value.trim()
  if (!v || v.includes("var(")) return { kind: "other" }
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(v)) return { kind: "number", size: Number(v) }
  if (parse(v)) return { kind: "colour" }
  const bare = bareOf(name, v, fn); if (bare) return bare
  if (/^[+-]?(\d+\.?\d*|\.\d+)m?s$/.test(v)) return { kind: "time" }
  if (/^(cubic-bezier|linear|steps)\(/.test(v)) return { kind: "ease" }
  if (/^-?[\d.]+(px|rem|em|ch|vw|%)$/.test(v) || /^(clamp|calc|min|max)\(/.test(v)) { const s = sizeOf(v); return Number.isFinite(s) ? { kind: "size", size: s } : { kind: "size" } }
  return { kind: "other" }
}
type Sheet = Array<{ scope: string; live?: boolean; decls: string }>
/** `sheet`: rules that declare variables (live: the root matches; default by scope). `css`: other rules' text. */
function page(sheet: Sheet, css = "", extraUses: Record<string, number> = {}): { tokens: Token[]; pairs: TokenPair[] } {
  const found = new Map<string, { decls: Array<{ scope: string; value: string; live: boolean }>; uses: number; fn: string }>()
  const entry = (n: string) => found.get(n) ?? found.set(n, { decls: [], uses: 0, fn: "" }).get(n)!
  const countUses = (text: string) => {
    const names = new Set<string>(); for (const m of text.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)/g)) names.add(m[1]!)
    for (const n of names) entry(n).uses++
    for (const m of text.matchAll(/\b(hsla?|rgba?|oklch)\(\s*var\(\s*(--[a-zA-Z0-9_-]+)/gi)) entry(m[2]!).fn ||= m[1]!.toLowerCase().replace(/a$/, "")
  }
  for (const r of sheet) {
    const live = r.live ?? /(^|\s)(:root|html)(\s*,|$)/.test(r.scope.replace(/^(@layer \S+ )+/, ""))
    for (const d of r.decls.split(";")) { const i = d.indexOf(":"); if (i < 0) continue; const name = d.slice(0, i).trim(), value = d.slice(i + 1).trim().replace(/\s+/g, " "); if (!name.startsWith("--")) continue; entry(name).decls.push({ scope: r.scope, value, live }) }
    countUses(r.decls)
  }
  const pairs = new Map<string, TokenPair>()
  for (const rule of css.split("}")) {
    const [sel, body] = rule.split("{"); if (!body) continue
    countUses(body)
    const fg = /(?:^|;)\s*color:\s*var\(\s*(--[\w-]+)\s*\)/.exec(body)?.[1], bg = /background(?:-color)?:\s*var\(\s*(--[\w-]+)\s*\)/.exec(body)?.[1]
    if (fg && bg) { const p = pairs.get(`${fg} ${bg}`) ?? pairs.set(`${fg} ${bg}`, { fg, bg, rules: 0, where: [] }).get(`${fg} ${bg}`)!; p.rules++; if (p.where.length < 3) p.where.push(sel!.trim()) }
  }
  for (const [n, u] of Object.entries(extraUses)) if (found.has(n)) found.get(n)!.uses += u
  const resolve = (name: string, depth = 0): string => {
    const e = found.get(name); if (!e || depth > 20) return ""
    const d = [...e.decls].reverse().find((d) => d.live); if (!d) return ""
    return d.value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/g, (_, n, fb) => resolve(n, depth + 1) || fb || "")
  }
  const tokens: Token[] = []
  for (const name of [...found.keys()].sort((a, b) => a.localeCompare(b, "en", { numeric: true }))) {
    const e = found.get(name)!; if (!e.decls.length) continue
    let value = resolve(name); const local = !value; if (local) value = e.decls[0]!.value
    let t: any = { name, ...kindOf(name, value, e.fn), value }
    if (t.kind === "colour") { const l = parse(t.css || value); if (l) t.lch = l; else t = { name, kind: "other", value } }
    const on = e.decls.map((d) => d.live).lastIndexOf(true)
    t.where = e.decls.map((d, i) => { const w: TokenWhere = { scope: d.scope, value: d.value }; if (i === on && !local) w.on = true; if (t.kind === "colour" && !d.value.includes("var(")) { const l = parse(d.value) || (t.bare ? parse(`${t.bare.fn}(${d.value})`) : null); if (l) w.lch = l } return w })
    t.uses = e.uses; if (local) t.local = true
    tokens.push(t)
  }
  return { tokens, pairs: [...pairs.values()].filter((p) => tokens.some((t) => t.name === p.fg && t.kind === "colour") && tokens.some((t) => t.name === p.bg && t.kind === "colour")) }
}

const steps = (base: string, ns: (number | string)[], vals: string[]) => ns.map((n, i) => `${base}${n}: ${vals[i]}`).join("; ")

// ── shadcn new (oklch, neutral), Tailwind 4 ───────────────────────────────────────────────
const SH_LIGHT = `--radius: 0.625rem; --background: oklch(1 0 0); --foreground: oklch(0.145 0 0); --card: oklch(1 0 0); --card-foreground: oklch(0.145 0 0); --popover: oklch(1 0 0); --popover-foreground: oklch(0.145 0 0); --primary: oklch(0.205 0 0); --primary-foreground: oklch(0.985 0 0); --secondary: oklch(0.97 0 0); --secondary-foreground: oklch(0.205 0 0); --muted: oklch(0.97 0 0); --muted-foreground: oklch(0.556 0 0); --accent: oklch(0.97 0 0); --accent-foreground: oklch(0.205 0 0); --destructive: oklch(0.577 0.245 27.325); --border: oklch(0.922 0 0); --input: oklch(0.922 0 0); --ring: oklch(0.708 0 0); --chart-1: oklch(0.646 0.222 41.116); --chart-2: oklch(0.6 0.118 184.704); --chart-3: oklch(0.398 0.07 227.392); --chart-4: oklch(0.828 0.189 84.429); --chart-5: oklch(0.769 0.188 70.08); --sidebar: oklch(0.985 0 0); --sidebar-foreground: oklch(0.145 0 0); --sidebar-primary: oklch(0.205 0 0); --sidebar-primary-foreground: oklch(0.985 0 0); --sidebar-accent: oklch(0.97 0 0); --sidebar-accent-foreground: oklch(0.205 0 0); --sidebar-border: oklch(0.922 0 0); --sidebar-ring: oklch(0.708 0 0)`
const SH_DARK = `--background: oklch(0.145 0 0); --foreground: oklch(0.985 0 0); --card: oklch(0.205 0 0); --card-foreground: oklch(0.985 0 0); --popover: oklch(0.205 0 0); --popover-foreground: oklch(0.985 0 0); --primary: oklch(0.922 0 0); --primary-foreground: oklch(0.205 0 0); --secondary: oklch(0.269 0 0); --secondary-foreground: oklch(0.985 0 0); --muted: oklch(0.269 0 0); --muted-foreground: oklch(0.708 0 0); --accent: oklch(0.269 0 0); --accent-foreground: oklch(0.985 0 0); --destructive: oklch(0.704 0.191 22.216); --border: oklch(1 0 0 / 10%); --input: oklch(1 0 0 / 15%); --ring: oklch(0.556 0 0); --chart-1: oklch(0.488 0.243 264.376); --chart-2: oklch(0.696 0.17 162.48); --chart-3: oklch(0.769 0.188 70.08); --chart-4: oklch(0.627 0.265 303.9); --chart-5: oklch(0.645 0.246 16.439); --sidebar: oklch(0.205 0 0); --sidebar-foreground: oklch(0.985 0 0); --sidebar-primary: oklch(0.488 0.243 264.376); --sidebar-primary-foreground: oklch(0.985 0 0); --sidebar-accent: oklch(0.269 0 0); --sidebar-accent-foreground: oklch(0.985 0 0); --sidebar-border: oklch(1 0 0 / 10%); --sidebar-ring: oklch(0.556 0 0)`
const names = SH_LIGHT.split(";").map((d) => d.split(":")[0]!.trim()).filter((n) => n !== "--radius")
const THEME_INLINE = names.map((n) => `--color-${n.slice(2)}: var(${n})`).join("; ") + `; --radius-sm: calc(var(--radius) - 4px); --radius-md: calc(var(--radius) - 2px); --radius-lg: var(--radius); --radius-xl: calc(var(--radius) + 4px)`
// Tailwind 4 emits only the theme variables the build uses.
const TW = `--font-sans: ui-sans-serif, system-ui, sans-serif; --color-red-500: oklch(63.7% 0.237 25.331); --color-neutral-100: oklch(97% 0 0); --color-neutral-200: oklch(92.2% 0 0); --color-neutral-500: oklch(55.6% 0 0); --color-neutral-900: oklch(20.5% 0 0); --color-black: #000; --color-white: #fff; --spacing: 0.25rem; --container-md: 28rem; --text-xs: 0.75rem; --text-xs--line-height: calc(1 / 0.75); --text-sm: 0.875rem; --text-sm--line-height: calc(1.25 / 0.875); --text-base: 1rem; --text-2xl: 1.5rem; --font-weight-medium: 500; --radius-2xl: 1rem; --default-transition-duration: 150ms; --default-transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1)`
const TW_UTILS = names.map((n) => `.bg-${n.slice(2)}{background-color:var(--color-${n.slice(2)})} .text-${n.slice(2)}{color:var(--color-${n.slice(2)})}`).join(" ") +
  ` .p-4{padding:calc(var(--spacing) * 4)} .text-xs{font-size:var(--text-xs);line-height:var(--text-xs--line-height)} .text-sm{font-size:var(--text-sm);line-height:var(--text-sm--line-height)} .text-2xl{font-size:var(--text-2xl)} .rounded-md{border-radius:var(--radius-md)} .rounded-lg{border-radius:var(--radius-lg)} .rounded-sm{border-radius:var(--radius-sm)} .rounded-xl{border-radius:var(--radius-xl)} .rounded-2xl{border-radius:var(--radius-2xl)} .bg-white{background-color:var(--color-white)} .bg-black\\/50{background-color:color-mix(in oklab,var(--color-black) 50%,transparent)} .text-red-500{color:var(--color-red-500)} .bg-neutral-100{background-color:var(--color-neutral-100)} .border-neutral-200{border-color:var(--color-neutral-200)} .text-neutral-500{color:var(--color-neutral-500)} .bg-neutral-900{background-color:var(--color-neutral-900)} .max-w-md{max-width:var(--container-md)} .font-medium{font-weight:var(--font-weight-medium)} .text-base{font-size:var(--text-base)} body{font-family:var(--font-sans)} .transition{transition-duration:var(--default-transition-duration);transition-timing-function:var(--default-transition-timing-function)} body{background-color:var(--color-background);color:var(--color-foreground)}`
const stack_1 = () => sys([
  { scope: "@layer theme :root, :host", live: true, decls: TW + "; " + THEME_INLINE },
  { scope: ":root", decls: SH_LIGHT },
  { scope: ".dark", decls: SH_DARK },
], TW_UTILS, [
  { kind: "colour", value: "rgb(255, 255, 255)", lch: [1, 0, 0, 1], rules: 3, where: [".hero", ".logo"], tokens: ["--color-background", "--color-card", "--color-popover", "--background"] },
])

// ── shadcn old (bare HSL, Tailwind 3, @layer base) ──────────────────────────────────────
const OLD_L = `--background: 0 0% 100%; --foreground: 222.2 84% 4.9%; --card: 0 0% 100%; --card-foreground: 222.2 84% 4.9%; --popover: 0 0% 100%; --popover-foreground: 222.2 84% 4.9%; --primary: 222.2 47.4% 11.2%; --primary-foreground: 210 40% 98%; --secondary: 210 40% 96.1%; --secondary-foreground: 222.2 47.4% 11.2%; --muted: 210 40% 96.1%; --muted-foreground: 215.4 16.3% 46.9%; --accent: 210 40% 96.1%; --accent-foreground: 222.2 47.4% 11.2%; --destructive: 0 84.2% 60.2%; --destructive-foreground: 210 40% 98%; --border: 214.3 31.8% 91.4%; --input: 214.3 31.8% 91.4%; --ring: 222.2 84% 4.9%; --radius: 0.5rem`
const OLD_D = `--background: 222.2 84% 4.9%; --foreground: 210 40% 98%; --card: 222.2 84% 4.9%; --card-foreground: 210 40% 98%; --popover: 222.2 84% 4.9%; --popover-foreground: 210 40% 98%; --primary: 210 40% 98%; --primary-foreground: 222.2 47.4% 11.2%; --secondary: 217.2 32.6% 17.5%; --secondary-foreground: 210 40% 98%; --muted: 217.2 32.6% 17.5%; --muted-foreground: 215 20.2% 65.1%; --accent: 217.2 32.6% 17.5%; --accent-foreground: 210 40% 98%; --destructive: 0 62.8% 30.6%; --destructive-foreground: 210 40% 98%; --border: 217.2 32.6% 17.5%; --input: 217.2 32.6% 17.5%`
const oldNames = OLD_L.split(";").map((d) => d.split(":")[0]!.trim()).filter((n) => n !== "--radius")
const OLD_UTILS = oldNames.map((n) => `.bg-${n.slice(2)}{background-color:hsl(var(${n}))} .text-${n.slice(2)}{color:hsl(var(${n}))}`).join(" ") + ` .rounded-lg{border-radius:var(--radius)} .rounded-md{border-radius:calc(var(--radius) - 2px)} .bg-primary\\/90{background-color:hsl(var(--primary) / 0.9)}`
const stack_2a = () => sys([{ scope: "@layer base :root", decls: OLD_L }, { scope: "@layer base .dark", decls: OLD_D }], OLD_UTILS)
const stack_2b = () => sys([{ scope: ":root", decls: OLD_L }, { scope: ".dark", decls: OLD_D }], OLD_UTILS)

// ── Radix colours ───────────────────────────────────────────────────────────────────────
const N12 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
const R = {
  tomatoL: "#fffcfc #fff8f7 #feebe7 #ffdcd3 #ffcdc2 #fdbdaf #f5a898 #ec8e7b #e54d2e #dd4425 #d13415 #5c271f".split(" "),
  tomatoD: "#181111 #1f1513 #391714 #4e1511 #5e1c16 #6e2920 #853a2d #ac4d39 #e54d2e #ec6142 #ff977d #fbd3cb".split(" "),
  tomatoAL: "#ff000003 #ff200008 #f52b0018 #ff35002c #ff2e003d #f92d0050 #e7280067 #db230084 #df2600d1 #d72400da #cd2200ea #460900e0".split(" "),
  grayL: "#fcfcfc #f9f9f9 #f0f0f0 #e8e8e8 #e0e0e0 #d9d9d9 #cecece #bbbbbb #8d8d8d #838383 #646464 #202020".split(" "),
  grayD: "#111111 #191919 #222222 #2a2a2a #313131 #3a3a3a #484848 #606060 #6e6e6e #7b7b7b #b4b4b4 #eeeeee".split(" "),
  blueL: "#fbfdff #f4faff #e6f4fe #d5efff #c2e5ff #acd8fc #8ec8f6 #5eb1ef #0090ff #0588f0 #0d74ce #113264".split(" "),
  blueD: "#0d1520 #111927 #0d2847 #003362 #004074 #104d87 #205d9e #2870bd #0090ff #3b9eff #70b8ff #c2e6ff".split(" "),
  blackA: "#0000000d #0000001a #00000026 #00000033 #0000004d #00000066 #00000080 #00000099 #000000b3 #000000cc #000000e6 #000000f2".split(" "),
}
const RL = [steps("--tomato-", N12, R.tomatoL), steps("--tomato-a", N12, R.tomatoAL), steps("--gray-", N12, R.grayL), steps("--blue-", N12, R.blueL), steps("--black-a", N12, R.blackA)].join("; ")
const RD = [steps("--tomato-", N12, R.tomatoD), steps("--gray-", N12, R.grayD), steps("--blue-", N12, R.blueD)].join("; ")
const stack_3 = () => sys([
  { scope: ":root, .light, .light-theme", decls: RL },
  { scope: ".dark, .dark-theme", decls: RD },
  { scope: ":root", decls: `--bg: var(--gray-1); --panel: #f9f9f9; --text: var(--gray-12); --text-dim: var(--gray-9); --line: var(--gray-6); --accent: var(--blue-9); --accent-text: #0d74cf; --on-accent: #ffffff; --overlay: var(--black-a8); --surface-raised: #fafafa` },
  { scope: ".dark", decls: `--panel: #191919; --accent-text: #70b8ff; --surface-raised: #1c1c1c` },
], `.app{background:var(--bg);color:var(--text)} .card{background:var(--panel);color:var(--text);border-color:var(--line)} .hint{color:var(--text-dim);background:var(--panel)} .btn{background:var(--accent);color:var(--on-accent)} a{color:var(--accent-text)} .scrim{background:var(--overlay)} .hover{background:var(--gray-3)} .active{background:var(--gray-4);border-color:var(--gray-7)} .info{background:var(--blue-3);color:var(--blue-11)} .pop{background:var(--surface-raised)}`)

// ── Bootstrap 5.3 ───────────────────────────────────────────────────────────────────────
const BS_L = `--bs-blue: #0d6efd; --bs-indigo: #6610f2; --bs-purple: #6f42c1; --bs-pink: #d63384; --bs-red: #dc3545; --bs-orange: #fd7e14; --bs-yellow: #ffc107; --bs-green: #198754; --bs-teal: #20c997; --bs-cyan: #0dcaf0; --bs-black: #000; --bs-white: #fff; --bs-gray: #6c757d; --bs-gray-dark: #343a40; --bs-gray-100: #f8f9fa; --bs-gray-200: #e9ecef; --bs-gray-300: #dee2e6; --bs-gray-400: #ced4da; --bs-gray-500: #adb5bd; --bs-gray-600: #6c757d; --bs-gray-700: #495057; --bs-gray-800: #343a40; --bs-gray-900: #212529; --bs-primary: #0d6efd; --bs-secondary: #6c757d; --bs-success: #198754; --bs-info: #0dcaf0; --bs-warning: #ffc107; --bs-danger: #dc3545; --bs-light: #f8f9fa; --bs-dark: #212529; --bs-primary-rgb: 13, 110, 253; --bs-secondary-rgb: 108, 117, 125; --bs-success-rgb: 25, 135, 84; --bs-danger-rgb: 220, 53, 69; --bs-light-rgb: 248, 249, 250; --bs-dark-rgb: 33, 37, 41; --bs-primary-text-emphasis: #052c65; --bs-primary-bg-subtle: #cfe2ff; --bs-primary-border-subtle: #9ec5fe; --bs-danger-text-emphasis: #58151c; --bs-danger-bg-subtle: #f8d7da; --bs-white-rgb: 255, 255, 255; --bs-black-rgb: 0, 0, 0; --bs-font-sans-serif: system-ui, -apple-system, "Segoe UI", Roboto; --bs-body-font-size: 1rem; --bs-body-font-weight: 400; --bs-body-line-height: 1.5; --bs-body-color: #212529; --bs-body-color-rgb: 33, 37, 41; --bs-body-bg: #fff; --bs-body-bg-rgb: 255, 255, 255; --bs-emphasis-color: #000; --bs-emphasis-color-rgb: 0, 0, 0; --bs-secondary-color: rgba(33, 37, 41, 0.75); --bs-secondary-color-rgb: 33, 37, 41; --bs-secondary-bg: #e9ecef; --bs-secondary-bg-rgb: 233, 236, 239; --bs-tertiary-color: rgba(33, 37, 41, 0.5); --bs-tertiary-bg: #f8f9fa; --bs-heading-color: inherit; --bs-link-color: #0d6efd; --bs-link-color-rgb: 13, 110, 253; --bs-link-hover-color: #0a58ca; --bs-link-hover-color-rgb: 10, 88, 202; --bs-code-color: #d63384; --bs-highlight-color: #212529; --bs-highlight-bg: #fff3cd; --bs-border-width: 1px; --bs-border-color: #dee2e6; --bs-border-color-translucent: rgba(0, 0, 0, 0.175); --bs-border-radius: 0.375rem; --bs-border-radius-sm: 0.25rem; --bs-border-radius-lg: 0.5rem; --bs-border-radius-xl: 1rem; --bs-border-radius-xxl: 2rem; --bs-border-radius-pill: 50rem; --bs-focus-ring-width: 0.25rem; --bs-focus-ring-color: rgba(13, 110, 253, 0.25); --bs-form-valid-color: #198754; --bs-form-invalid-color: #dc3545`
const BS_D = `--bs-body-color: #dee2e6; --bs-body-color-rgb: 222, 226, 230; --bs-body-bg: #212529; --bs-body-bg-rgb: 33, 37, 41; --bs-emphasis-color: #fff; --bs-emphasis-color-rgb: 255, 255, 255; --bs-secondary-color: rgba(222, 226, 230, 0.75); --bs-secondary-color-rgb: 222, 226, 230; --bs-secondary-bg: #343a40; --bs-secondary-bg-rgb: 52, 58, 64; --bs-tertiary-color: rgba(222, 226, 230, 0.5); --bs-tertiary-bg: #2b3035; --bs-primary-text-emphasis: #6ea8fe; --bs-danger-text-emphasis: #ea868f; --bs-primary-bg-subtle: #031633; --bs-danger-bg-subtle: #2c0b0e; --bs-primary-border-subtle: #084298; --bs-heading-color: inherit; --bs-link-color: #6ea8fe; --bs-link-hover-color: #8bb9fe; --bs-link-color-rgb: 110, 168, 254; --bs-link-hover-color-rgb: 139, 185, 254; --bs-code-color: #e685b5; --bs-highlight-color: #dee2e6; --bs-highlight-bg: #664d03; --bs-border-color: #495057; --bs-border-color-translucent: rgba(255, 255, 255, 0.15); --bs-form-valid-color: #75b798; --bs-form-invalid-color: #ea868f`
const BS_CSS = `body{color:var(--bs-body-color);background-color:var(--bs-body-bg);font-family:var(--bs-font-sans-serif);font-size:var(--bs-body-font-size);font-weight:var(--bs-body-font-weight);line-height:var(--bs-body-line-height)} a{color:rgba(var(--bs-link-color-rgb),var(--bs-link-opacity,1))} a:hover{--bs-link-color-rgb:var(--bs-link-hover-color-rgb)} code{color:var(--bs-code-color)} mark{color:var(--bs-highlight-color);background-color:var(--bs-highlight-bg)} .text-primary{color:rgba(var(--bs-primary-rgb),var(--bs-text-opacity))} .bg-primary{background-color:rgba(var(--bs-primary-rgb),var(--bs-bg-opacity))} .bg-danger{background-color:rgba(var(--bs-danger-rgb),var(--bs-bg-opacity))} .bg-light{background-color:rgba(var(--bs-light-rgb),1)} .bg-dark{background-color:rgba(var(--bs-dark-rgb),1)} .bg-white{background-color:rgba(var(--bs-white-rgb),1)} .text-black{color:rgba(var(--bs-black-rgb),1)} .text-secondary{color:rgba(var(--bs-secondary-rgb),1)} .text-success{color:rgba(var(--bs-success-rgb),1)} .text-body-secondary{color:var(--bs-secondary-color)} .text-body-tertiary{color:var(--bs-tertiary-color)} .bg-body-secondary{background-color:rgba(var(--bs-secondary-bg-rgb),1)} .bg-body-tertiary{background-color:var(--bs-tertiary-bg)} .text-primary-emphasis{color:var(--bs-primary-text-emphasis)} .bg-primary-subtle{background-color:var(--bs-primary-bg-subtle)} .border-primary-subtle{border-color:var(--bs-primary-border-subtle)} .text-danger-emphasis{color:var(--bs-danger-text-emphasis)} .bg-danger-subtle{background-color:var(--bs-danger-bg-subtle)} .border{border:var(--bs-border-width) solid var(--bs-border-color)} .rounded{border-radius:var(--bs-border-radius)} .rounded-1{border-radius:var(--bs-border-radius-sm)} .rounded-3{border-radius:var(--bs-border-radius-lg)} .rounded-4{border-radius:var(--bs-border-radius-xl)} .rounded-5{border-radius:var(--bs-border-radius-xxl)} .rounded-pill{border-radius:var(--bs-border-radius-pill)} .focus-ring{box-shadow:0 0 0 var(--bs-focus-ring-width) var(--bs-focus-ring-color)} .valid-feedback{color:var(--bs-form-valid-color)} .invalid-feedback{color:var(--bs-form-invalid-color)} h1{color:var(--bs-heading-color)} .text-body{color:rgba(var(--bs-body-color-rgb),1)} .bg-body{background-color:rgba(var(--bs-body-bg-rgb),1)} .text-body-emphasis{color:rgba(var(--bs-emphasis-color-rgb),1)} .hr{border-color:var(--bs-border-color-translucent)} .alert-primary{color:var(--bs-primary-text-emphasis);background-color:var(--bs-primary-bg-subtle)} .alert-danger{color:var(--bs-danger-text-emphasis);background-color:var(--bs-danger-bg-subtle)}`
const stack_4 = () => sys([{ scope: ":root, [data-bs-theme=light]", decls: BS_L }, { scope: "[data-bs-theme=dark]", decls: BS_D }], BS_CSS)

// ── Open Props ──────────────────────────────────────────────────────────────────────────
const OP_GRAY = "#f8f9fa #f1f3f5 #e9ecef #dee2e6 #ced4da #adb5bd #868e96 #495057 #343a40 #212529 #16191d #0d0f12 #030507".split(" ")
const OP_RED = "#fff5f5 #ffe3e3 #ffc9c9 #ffa8a8 #ff8787 #ff6b6b #fa5252 #f03e3e #e03131 #c92a2a #b02525 #962020 #7d1a1a".split(" ")
const OP_INDIGO = "#edf2ff #dbe4ff #bac8ff #91a7ff #748ffc #5c7cfa #4c6ef5 #4263eb #3b5bdb #364fc7 #2f44ad #283a94 #21307a".split(" ")
const N13 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
const SZ = ["-.5rem", "-.25rem", ".25rem", ".5rem", "1rem", "1.25rem", "1.5rem", "1.75rem", "2rem", "3rem", "4rem", "5rem", "7.5rem", "10rem", "15rem", "20rem", "30rem"]
const SZPX = ["-8px", "-4px", "4px", "8px", "16px", "20px", "24px", "28px", "32px", "48px", "64px", "80px", "120px", "160px", "240px", "320px", "480px"]
const SN = ["000", "00", 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
const OP = [steps("--gray-", N13, OP_GRAY), steps("--red-", N13, OP_RED), steps("--indigo-", N13, OP_INDIGO), steps("--size-", SN, SZ), steps("--size-px-", SN, SZPX),
  steps("--size-fluid-", [1, 2, 3], ["clamp(.5rem, 1vw, 1rem)", "clamp(1rem, 2vw, 1.5rem)", "clamp(1.5rem, 3vw, 2rem)"]),
  steps("--font-size-", ["00", 0, 1, 2, 3, 4, 5, 6, 7, 8], [".5rem", ".75rem", "1rem", "1.1rem", "1.25rem", "1.5rem", "2rem", "2.5rem", "3rem", "3.5rem"]),
  steps("--font-weight-", [1, 2, 3, 4, 5, 6, 7, 8, 9], ["100", "200", "300", "400", "500", "600", "700", "800", "900"]),
  steps("--font-lineheight-", ["00", 0, 1, 2, 3, 4, 5], [".95", "1.1", "1.25", "1.375", "1.5", "1.75", "2"]),
  steps("--radius-", [1, 2, 3, 4, 5, 6], ["2px", "5px", "1rem", "2rem", "4rem", "8rem"]), "--radius-round: 1e5px",
  steps("--border-size-", [1, 2, 3, 4, 5], ["1px", "2px", "5px", "10px", "25px"]),
  steps("--layer-", [1, 2, 3, 4, 5], ["1", "2", "3", "4", "5"]), "--layer-important: 2147483647",
  steps("--ease-", [1, 2, 3, 4, 5], ["cubic-bezier(.25, 0, .5, 1)", "cubic-bezier(.25, 0, .4, 1)", "cubic-bezier(.25, 0, .3, 1)", "cubic-bezier(.25, 0, .2, 1)", "cubic-bezier(.25, 0, .1, 1)"]),
].join("; ")
const stack_5 = () => sys([
  { scope: ":where(html)", live: true, decls: OP },
  { scope: ":root", decls: `--brand: var(--indigo-7); --text-1: var(--gray-9); --text-2: var(--gray-7); --surface-1: var(--gray-0); --surface-2: var(--gray-1); --surface-3: var(--gray-2)` },
  { scope: "@media (prefers-color-scheme: dark) :root", live: false, decls: `--brand: var(--indigo-3); --text-1: var(--gray-1); --text-2: var(--gray-4); --surface-1: var(--gray-9); --surface-2: var(--gray-8); --surface-3: var(--gray-7)` },
], `body{background:var(--surface-1);color:var(--text-1);font-size:var(--font-size-1)} .card{background:var(--surface-2);color:var(--text-2);padding:var(--size-3);border-radius:var(--radius-2);gap:var(--size-2)} .btn{background:var(--brand);color:var(--gray-0);padding:var(--size-2) var(--size-4);font-weight:var(--font-weight-6)} h1{font-size:var(--font-size-5);line-height:var(--font-lineheight-1)} .well{background:var(--surface-3);border:var(--border-size-1) solid var(--gray-3)} .err{color:var(--red-7)}`,
  [{ kind: "space", value: "12px", rules: 5, where: [".nav", ".row"], tokens: [] }, { kind: "space", value: "1rem", rules: 4, where: [".x"], tokens: ["--size-3", "--size-px-3"] }])

// ── Material 3 ──────────────────────────────────────────────────────────────────────────
const T = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 95, 99, 100]
const M = {
  primary: "#000000 #21005d #381e72 #4f378b #6750a4 #7f67be #9a82db #b69df8 #d0bcff #eaddff #f6edff #fffbfe #ffffff".split(" "),
  secondary: "#000000 #1d192b #332d41 #4a4458 #625b71 #7a7289 #958da5 #b0a7c0 #ccc2dc #e8def8 #f6edff #fffbfe #ffffff".split(" "),
  neutral: "#000000 #1d1b20 #322f35 #48464c #605d64 #79767d #938f96 #aea9b1 #cac5cd #e6e0e9 #f5eff7 #fffbff #ffffff".split(" "),
  nv: "#000000 #1d1a22 #322f37 #49454f #605d66 #79747e #938f99 #aea9b4 #cac4d0 #e7e0ec #f5eefa #fffbfe #ffffff".split(" "),
  error: "#000000 #410e0b #601410 #8c1d18 #b3261e #dc362e #e46962 #ec928e #f2b8b5 #f9dedc #fceeee #fffbf9 #ffffff".split(" "),
}
const MREF = [steps("--md-ref-palette-primary", T, M.primary), steps("--md-ref-palette-secondary", T, M.secondary), steps("--md-ref-palette-neutral", T, M.neutral), steps("--md-ref-palette-neutral-variant", T, M.nv), steps("--md-ref-palette-error", T, M.error)].join("; ")
const MSYS_L = `--md-sys-color-primary: #6750a4; --md-sys-color-on-primary: #ffffff; --md-sys-color-primary-container: #eaddff; --md-sys-color-on-primary-container: #21005d; --md-sys-color-secondary: #625b71; --md-sys-color-on-secondary: #ffffff; --md-sys-color-secondary-container: #e8def8; --md-sys-color-on-secondary-container: #1d192b; --md-sys-color-error: #b3261e; --md-sys-color-on-error: #ffffff; --md-sys-color-surface: #fef7ff; --md-sys-color-on-surface: #1d1b20; --md-sys-color-surface-variant: #e7e0ec; --md-sys-color-on-surface-variant: #49454f; --md-sys-color-outline: #79747e; --md-sys-color-outline-variant: #cac4d0; --md-sys-color-inverse-surface: #322f35; --md-sys-color-inverse-on-surface: #f5eff7; --md-sys-color-surface-container: #f3edf7; --md-sys-color-scrim: #000000; --md-sys-color-shadow: #000000`
const MSYS_D = `--md-sys-color-primary: #d0bcff; --md-sys-color-on-primary: #381e72; --md-sys-color-primary-container: #4f378b; --md-sys-color-on-primary-container: #eaddff; --md-sys-color-secondary: #ccc2dc; --md-sys-color-on-secondary: #332d41; --md-sys-color-secondary-container: #4a4458; --md-sys-color-on-secondary-container: #e8def8; --md-sys-color-error: #f2b8b5; --md-sys-color-on-error: #601410; --md-sys-color-surface: #141218; --md-sys-color-on-surface: #e6e0e9; --md-sys-color-surface-variant: #49454f; --md-sys-color-on-surface-variant: #cac4d0; --md-sys-color-outline: #938f99; --md-sys-color-outline-variant: #49454f; --md-sys-color-inverse-surface: #e6e0e9; --md-sys-color-inverse-on-surface: #322f35; --md-sys-color-surface-container: #211f26`
const MCSS = MSYS_L.split(";").map((d) => `.x{color:var(${d.split(":")[0]!.trim()})}`).join(" ") + ` .btn{background-color:var(--md-sys-color-primary);color:var(--md-sys-color-on-primary)} .card{background-color:var(--md-sys-color-surface-container);color:var(--md-sys-color-on-surface)} .hint{background-color:var(--md-sys-color-surface);color:var(--md-sys-color-outline)}`
const stack_6a = () => sys([{ scope: ":root", decls: MREF + "; " + MSYS_L }, { scope: ".dark", decls: MSYS_D }], MCSS)
const alias = (s: string) => s.split(";").map((d) => { const [n, v] = d.split(":").map((x) => x.trim()); for (const [k, vals] of Object.entries(M)) { const i = vals.indexOf(v!); if (i >= 0) return `${n}: var(--md-ref-palette-${k === "nv" ? "neutral-variant" : k}${T[i]})` } return `${n}: ${v}` }).join("; ")
const stack_6b = () => sys([{ scope: ":root", decls: MREF + "; " + alias(MSYS_L) }, { scope: ".dark", decls: alias(MSYS_D) }], MCSS)

// A. Tailwind 4 purges the palette: a custom ramp with only two steps emitted.
const stack_A = () => sys([{ scope: "@layer theme :root, :host", live: true, decls: `--color-brand-500: oklch(0.62 0.19 260); --color-brand-600: oklch(0.55 0.2 260); --color-ink: #111827` }, { scope: ":root", decls: `--button: oklch(0.62 0.19 260); --link: oklch(0.62 0.19 260); --focus: oklch(0.62 0.19 260); --button-hover: oklch(0.55 0.2 260)` }], `.a{color:var(--button);border-color:var(--link);outline-color:var(--focus)} .b{background:var(--button-hover)} .c{color:var(--color-brand-500);background:var(--color-brand-600);fill:var(--color-ink)}`)
// B. Tailwind 4 spacing: one multiplier; the host says 4px has a variable and 16px has none.
const stack_B = () => sys([{ scope: "@layer theme :root, :host", live: true, decls: `--spacing: 0.25rem` }], `.p-4{padding:calc(var(--spacing) * 4)}`, [{ kind: "space", value: "16px", rules: 6, where: [".hero", ".card"], tokens: [] }, { kind: "space", value: "4px", rules: 3, where: [".chip"], tokens: ["--spacing"] }])
// C. Contrast that fails only in the dark theme.
const stack_C = () => sys([{ scope: ":root", decls: `--bg: #ffffff; --fg: #111111; --muted: #6b7280; --a: #fff; --b: #eee; --c: #ddd` }, { scope: ".dark", decls: `--bg: #0a0a0a; --fg: #ededed; --muted: #3f3f46; --a: #111; --b: #222; --c: #333` }], `body{background:var(--bg);color:var(--fg)} .hint{background:var(--bg);color:var(--muted)} .x{fill:var(--a);stroke:var(--b);outline-color:var(--c)}`)
// D. Radix: a use that writes a themed step out — same scope text vs the app's own.
const g = "#fcfcfc #f9f9f9 #f0f0f0 #e8e8e8 #e0e0e0 #d9d9d9 #cecece #bbbbbb #8d8d8d #838383 #646464 #202020".split(" "), d = "#111111 #191919 #222222 #2a2a2a #313131 #3a3a3a #484848 #606060 #6e6e6e #7b7b7b #b4b4b4 #eeeeee".split(" ")
const st = (v: string[]) => v.map((x, i) => `--gray-${i + 1}: ${x}`).join("; ")
const uses = `.x{color:var(--panel);background:var(--gray-1);fill:var(--gray-2);stroke:var(--gray-3);outline-color:var(--gray-4);border-color:var(--gray-5)} .y{color:var(--gray-6);background:var(--gray-7);fill:var(--gray-8);stroke:var(--gray-9);outline-color:var(--gray-10);border-color:var(--gray-11);caret-color:var(--gray-12)}`
const stack_D1 = () => sys([{ scope: ":root, .light, .light-theme", decls: st(g) }, { scope: ".dark, .dark-theme", decls: st(d) }, { scope: ":root", decls: `--panel: #f9f9f9` }, { scope: ".dark", decls: `--panel: #191919` }], uses)
const stack_D2 = () => sys([{ scope: ":root", decls: st(g) }, { scope: ".dark", decls: st(d) }, { scope: ":root", decls: `--panel: #f9f9f9` }, { scope: ".dark", decls: `--panel: #191919` }], uses)
// E. old shadcn with a bare palette step: the use is told to refer to a bare triple.
const stack_E = () => sys([{ scope: ":root", decls: `--blue-500: 217 91% 60%; --blue-600: 221 83% 53%; --blue-700: 224 76% 48%; --link: hsl(217 91% 60%); --primary: 217 91% 60%` }], `.a{color:hsl(var(--blue-500));background:hsl(var(--blue-600));fill:hsl(var(--blue-700))} a{color:var(--link)} .b{background:hsl(var(--primary))}`)
// F. near threshold: neighbouring steps of real ramps, as OKLab distance.

test("1. numbers only and a whole colour do not stand in for each other", () => {
  const bs = stack_4()
  // `rgba(var(--bs-primary-rgb), …)` would break on `var(--bs-blue)`.
  const refer = in_(bs, REFER)
  assert.ok(refer.length > 0)
  for (const s of refer) assert.ok(!s.names.some((n) => n.endsWith("-rgb")), s.names.join())
  assert.ok(!bs.some((s) => /-rgb`[^:]*write/.test(s.say) || /`--bs-black-rgb` writes out/.test(s.say)))
  assert.ok(refer[0]!.detail.includes("--bs-primary → --bs-blue"), refer[0]!.detail)
  assert.ok(refer[0]!.names.includes("--bs-primary"))
  // …nor are numbers "a colour the palette lacks" beside the whole colours that share it.
  assert.deepEqual(in_(bs, NO_PALETTE), [])

  // The other way: the palette holds the numbers. The whole colour wraps it; numbers refer to numbers.
  const says = in_(stack_E(), REFER).map((s) => s.say)
  assert.deepEqual(says, [
    "`--link` writes out `hsl(217 91% 60%)`, which is `--blue-500` (which holds its numbers): make it refer to it, `hsl(var(--blue-500))`, unless the build writes the values in on purpose.",
    "`--primary` writes out `217 91% 60%`, which is `--blue-500`: make it refer to it, `var(--blue-500)`, unless the build writes the values in on purpose.",
  ])
  // A hex has no function to wrap the numbers in: no line, and not "a hair off" either.
  const bare = (name: string, v: string): Token => ({ name, kind: "colour", value: v, css: `hsl(${v})`, lch: lch("#3c83f6"), bare: { fn: "hsl" }, where: [{ scope: ":root", value: v, lch: lch("#3c83f6") }], uses: 1 })
  const hex = suggest([bare("--blue-500", "217 91% 60%"), col("--link", "#3c83f6"), col("--link-2", "#3c83f7")], [], [])
  assert.deepEqual([...in_(hex, REFER), ...in_(hex, NEAR), ...in_(hex, SAME)], [])
  // Two palette names, one whole and one its numbers, are not one name too many.
  assert.deepEqual(in_(suggest([col("--blue", "#3c83f6"), bare("--blue-500", "217 91% 60%")], [], []), SAME), [])

  // A rule's literal: the variable that holds the colour whole first; one of numbers, in its function.
  const rgb: Token = { name: "--bs-primary-rgb", kind: "colour", value: "13, 110, 253", css: "rgb(13, 110, 253)", lch: lch("#0d6efd"), bare: { fn: "rgb", commas: true }, where: [{ scope: ":root", value: "13, 110, 253", lch: lch("#0d6efd") }], uses: 3 }
  const lit = (tokens: string[]): LooseValue[] => [{ kind: "colour", value: "#0d6efd", rules: 4, where: [".cta"], tokens }]
  const both = suggest([rgb, col("--bs-primary", "#0d6efd")], lit(["--bs-primary-rgb", "--bs-primary"]), [])
  assert.match(in_(both, USE)[0]!.say, /use `var\(--bs-primary\)` there \(or `--bs-primary-rgb`, whichever fits what it is for\)\.$/)
  const only = in_(suggest([rgb], lit(["--bs-primary-rgb"]), []), USE)[0]!
  assert.match(only.say, /use `rgb\(var\(--bs-primary-rgb\)\)` there\.$/)
  assert.equal(only.title, "#0d6efd is written out in 4 rules; rgb(var(--bs-primary-rgb)) says it")
})

test("2. a hair off is under the gap between a ramp's steps", () => {
  // Eleven variables at oklch(0.985 0 0) are not "almost --color-white": that is neutral-50.
  assert.deepEqual(in_(stack_1(), NEAR), [])
  // Material's surface (#fef7ff) is tone 98, not a slip of neutral99.
  assert.deepEqual(in_(stack_6a(), NEAR), [])
  // A digit off is still said.
  assert.deepEqual(in_(stack_3(), NEAR).map((s) => s.short), ["--accent-text ≈ --blue-11", "--surface-raised ≈ --gray-2"])
  // 0.004 from a step is a slip in a ramp whose steps are far apart, and not in one whose steps
  // are 0.006 apart (half the gap is the most); a digit off (0.0026) is one in both.
  const ramp_ = (hexes: string[]) => hexes.map((hex, i) => col(`--gray-${i + 1}`, hex))
  const wide = ramp_(["#fafafa", "#f0f0f0", "#e0e0e0", "#d0d0d0"]), close = ramp_(["#fcfcfc", "#fafafa", "#f8f8f8", "#f6f6f6"])
  assert.deepEqual(in_(suggest([...wide, col("--tinted", "#fafaf7")], [], []), NEAR).map((s) => s.short), ["--tinted ≈ --gray-1"])
  assert.deepEqual(in_(suggest([...close, col("--tinted", "#fafaf7")], [], []), NEAR), [])
  assert.deepEqual(in_(suggest([...close, col("--slip", "#faf9fa")], [], []), NEAR).map((s) => s.short), ["--slip ≈ --gray-2"])
})

test("3. many lines of one kind are one line", () => {
  for (const all of [stack_4(), stack_6a(), stack_1()]) {
    const refer = in_(all, REFER)
    assert.equal(refer.length, 1)
    assert.equal(refer[0]!.id, "refer *")
  }
  const m3 = in_(stack_6a(), REFER)[0]!
  assert.equal(m3.title, "19 variables write out a colour the palette has")
  assert.match(m3.say, /^19 variables write out a colour the palette has \(e\.g\. `--md-sys-color-inverse-surface` in `\.dark` is `--md-ref-palette-neutral90`, .*\): make them refer to the palette's variables, unless the build writes the values in on purpose\.$/)
  assert.equal(m3.names.length, 19)
  // Six or fewer stay as they are.
  assert.equal(in_(stack_3(), REFER).length, 3)
  // Literals too.
  const loose: LooseValue[] = Array.from({ length: 8 }, (_, i) => ({ kind: "colour", value: `#0000${i}${i}`, rules: 2 + i, where: [".a"], tokens: [] }))
  const add = in_(suggest([], loose, []), "Written out, and no variable says it")
  assert.equal(add.length, 1)
  assert.match(add[0]!.say, /^8 values are written out literally in several rules and no variable has them \(`#000077` in 9 rules, /)
})

test("4. tonal palettes: the same tone of two palettes is not a name too many, and a use is told the step of its own name", () => {
  const m3 = stack_6a()
  assert.deepEqual(in_(m3, SAME), [])
  assert.deepEqual(in_(stack_6b(), SAME), [])
  const detail = in_(m3, REFER)[0]!.detail.split(" · ")
  assert.ok(detail.includes("--md-sys-color-on-primary → --md-ref-palette-primary100"), detail.join("\n"))
  assert.ok(detail.includes("--md-sys-color-on-error → --md-ref-palette-error100"))
  assert.ok(detail.includes("--md-sys-color-on-secondary → --md-ref-palette-secondary100"))
  // Nothing to choose by: all are named, not the first of the alphabet.
  assert.ok(detail.some((d) => d.startsWith("--md-sys-color-scrim, --md-sys-color-shadow → one of --md-ref-palette-error0, --md-ref-palette-neutral-variant0, ")))
  const tone = (p: string) => [col(`--ref-${p}0`, "#000000"), col(`--ref-${p}50`, p === "a" ? "#777788" : "#887777"), col(`--ref-${p}100`, "#ffffff")]
  const few = suggest([...tone("a"), ...tone("b"), col("--scrim", "#000000"), col("--on-a", "#ffffff")], [], [])
  assert.deepEqual(in_(few, SAME), [])
  assert.deepEqual(in_(few, REFER).map((s) => s.say), [
    "`--scrim` writes out `#000000`, which is one of `--ref-a0`, `--ref-b0`: make it refer to the one that fits what it is for, with var(), unless the build writes the values in on purpose.",
    "`--on-a` writes out `#ffffff`, which is `--ref-a100`: make it refer to it, `var(--ref-a100)`, unless the build writes the values in on purpose.",
  ])
  // By uses, when the names say nothing.
  const used = suggest([col("--gray-0", "#ffffff", undefined, { uses: 0 }), col("--white", "#ffffff", undefined, { uses: 7 }), col("--gray-1", "#eeeeee"), col("--gray-2", "#dddddd"), col("--card", "#ffffff")], [], [])
  assert.match(in_(used, REFER)[0]!.say, /which is `--white`:/)
  // White at a ramp's end and a white of its own are as palettes are made; two whites are one too many.
  assert.deepEqual(in_(used, SAME), [])
  assert.equal(in_(suggest([col("--white", "#ffffff"), col("--snow-white", "#ffffff")], [], []), SAME).length, 1)
})

test("5. the root's rule in a layer, or with another selector beside it, is the root's", () => {
  const theme = (all: Suggestion[]) => in_(all, THEME).map((s) => s.say)
  assert.deepEqual(theme(stack_2a()), ["`.dark` declares 18 of the page's colour variables and not `--ring`, which keeps the root's colour there: give it a value for that theme; if it is meant to be the same in both, leave it."])
  assert.deepEqual(theme(stack_2a()), theme(stack_2b()))
  // Bootstrap's `:root, [data-bs-theme=light]`: a theme that leaves out one is told; one that
  // leaves out twenty (as Bootstrap's dark does, of the brand colours) is made so.
  const themed = (name: string, i: number) => col(name, `#f${i}f${i}f${i}`, [at(":root, [data-bs-theme=light]", `#f${i}f${i}f${i}`), at("[data-bs-theme=dark]", `#1${i}1${i}1${i}`)])
  const tokens = [...["--bs-body-bg", "--bs-body-color", "--bs-border-color", "--bs-link-color", "--bs-code-color"].map(themed), col("--bs-focus-ring", "#3b82f6", [at(":root, [data-bs-theme=light]", "#3b82f6")])]
  assert.deepEqual(in_(suggest(tokens, [], []), THEME).map((s) => s.title), ["[data-bs-theme=dark] declares 5 of the colours and not --bs-focus-ring"])
  assert.deepEqual(in_(stack_4(), THEME), [])
})

test("6. contrast: under every theme's rule, the worst said with its rule; a pair of aliases is the pair it refers to", () => {
  const [c, ...rest] = in_(stack_C(), LOW)
  assert.deepEqual(rest, [])
  assert.equal(c!.title, "--muted on --bg: 1.8 to 1 in .dark, in 1 rule (e.g. .hint)")
  assert.match(c!.say, /^`--muted` on `--bg` has a contrast of 1\.8 to 1 in `\.dark` \(1 rule use them together, e\.g\. `\.hint`\): /)
  // --color-muted-foreground on --color-muted only refer to --muted-foreground on --muted.
  assert.deepEqual(in_(stack_1(), LOW).map((s) => s.short), ["--muted-foreground on --muted: 4.3"])
  // …and are the names said when the rules use them.
  const alias = (name: string, of: string, is: string) => col(name, is, [at("@layer theme :root, :host", `var(${of})`)])
  const themed = (name: string, light: string, dark: string) => col(name, light, [at(":root", light), at(".dark", dark)])
  const tokens = [themed("--muted", "#f5f5f5", "#262626"), themed("--muted-foreground", "#8a8a8a", "#4a4a4a"), alias("--color-muted", "--muted", "#f5f5f5"), alias("--color-muted-foreground", "--muted-foreground", "#8a8a8a")]
  const byRule = in_(suggest(tokens, [], [{ fg: "--color-muted-foreground", bg: "--color-muted", rules: 3, where: [".hint"] }]), LOW)
  assert.deepEqual(byRule.map((s) => s.names), [["--color-muted-foreground", "--color-muted"]])
  // The alias is followed into the theme; both fail, the worse is named and the other said beside it.
  assert.match(byRule[0]!.say, /has a contrast of 1\.\d to 1 in `\.dark`, and of 3\.\d to 1 as the page has them now \(3 rules use them together/)
  // A media query's root is a theme too (Open Props: the brand lightens in the dark, the text on it does not).
  assert.equal(in_(stack_5(), LOW)[0]!.title, "--gray-0 on --brand: 2.1 to 1 in @media (prefers-color-scheme: dark) :root, in 1 rule (e.g. .btn)")
})

test("7. a themed palette's rule and an app's are one place when they share a selector", () => {
  const refer = (all: Suggestion[]) => in_(all, REFER).map((s) => s.say)
  assert.deepEqual(refer(stack_D1()), [
    "in `:root`, `--panel` writes out `#f9f9f9`, which is `--gray-2`: make it refer to it, `var(--gray-2)`, unless the build writes the values in on purpose.",
    "in `.dark`, `--panel` writes out `#191919`, which is `--gray-2`: make it refer to it, `var(--gray-2)`, unless the build writes the values in on purpose.",
  ])
  assert.deepEqual(refer(stack_D1()), refer(stack_D2()))
  // Not across at-rules that differ, nor to the other theme's step.
  const steps = (scope: string, hexes: string[]) => hexes.map((hex) => at(scope, hex))
  const light = ["#fcfcfc", "#f0f0f0", "#e0e0e0"], dark = ["#111111", "#222222", "#313131"]
  const gray = light.map((hex, i) => col(`--gray-${i + 1}`, hex, [steps(":root, .light", light)[i]!, steps(".dark, .dark-theme", dark)[i]!]))
  assert.deepEqual(in_(suggest([...gray, col("--panel", "#fcfcfc", [at(":root", "#fcfcfc"), at("@media print .dark", "#222222"), at(".light", "#313131")])], [], []), REFER).map((s) => s.id), ["refer --gray-1 :root"])
})

test("8. Tailwind 4's --spacing says its multiples", () => {
  assert.deepEqual(stack_B().map((s) => s.say), [
    "6 rules write the spacing `16px` literally (e.g. `.hero`, `.card`): use `calc(var(--spacing) * 4)` there.",
    "3 rules write the spacing `4px` literally (e.g. `.chip`): use `var(--spacing)` there.",
  ])
  const spacing = size("--spacing", 4)
  const lit = (value: string): LooseValue[] => [{ kind: "space", value, rules: 3, where: [".a"], tokens: [] }]
  assert.match(suggest([spacing], lit("0.125rem"), [])[0]!.say, /use `calc\(var\(--spacing\) \* 0\.5\)` there\.$/)
  assert.equal(suggest([spacing], lit("4.5px"), [])[0]!.group, "Written out, and no variable says it")
  assert.equal(suggest([size("--space-1", 4)], lit("16px"), [])[0]!.group, "Written out, and no variable says it")
})

test("9. two steps a build emitted of a ramp are the palette's, by how the palette's names begin", () => {
  assert.deepEqual(in_(stack_A(), REFER).map((s) => s.say), [
    "`--button`, `--focus`, `--link` write out `oklch(0.62 0.19 260)`, which is `--color-brand-500`: make them refer to it, `var(--color-brand-500)`, unless the build writes the values in on purpose.",
    "`--button-hover` writes out `oklch(0.55 0.2 260)`, which is `--color-brand-600`: make it refer to it, `var(--color-brand-600)`, unless the build writes the values in on purpose.",
  ])
  // Not with no palette name to begin like, and not five colours under a number.
  assert.deepEqual(in_(suggest([col("--color-brand-500", "#3b5bdb"), col("--color-brand-600", "#364fc7"), col("--button", "#3b5bdb")], [], []), REFER), [])
  const chart = ["#e76e50", "#2a9d90", "#274754", "#e8c468", "#f4a462"].map((hex, i) => col(`--color-chart-${i + 1}`, hex))
  assert.deepEqual(in_(suggest([col("--color-red-500", "#ef4444"), ...chart, col("--series", "#2a9d90")], [], []), REFER), [])
})

test("10. not used: many scales used for a step or two are one line, and eight lines at most", () => {
  const op = in_(stack_5(), UNUSED)
  assert.deepEqual(op.map((s) => s.title), [
    "8 scales are mostly unused (68 variables)",
    "--size-px-*: none of its 17 steps is used",
    "--ease-*: none of its 5 steps is used",
    "--layer-*: none of its 5 steps is used",
    "--size-fluid-*: none of its 3 steps is used",
    "No rule uses 7 variables",
  ])
  assert.match(op[0]!.say, /^No rule on the page uses most of the steps of 8 scales \(`--size-\*`: 14 of 17, `--red-\*`: 12 of 13, .*\): if the scales come with a library, they come whole and the steps may stay; otherwise remove those that nothing else \(a script, another page\) uses either\.$/)
  // Six whole, six in part and a name in none: seven lines, and the rest counted in the last.
  const fam = (base: string, n: number, used: number) => Array.from({ length: n }, (_, i) => size(`--${base}-${i + 1}`, i + 1, { uses: i < used ? 1 : 0 }))
  const tokens = [...Array.from({ length: 6 }, (_, i) => fam(`w${"abcdef"[i]}`, 10 + i, 0)), ...Array.from({ length: 6 }, (_, i) => fam(`p${"abcdef"[i]}`, 4, 1)), [size("--legacy", 3, { uses: 0 })]].flat()
  const capped = in_(suggest(tokens, [], []), UNUSED)
  assert.equal(capped.length, 8)
  assert.equal(capped[0]!.title, "--wf-*: none of its 15 steps is used")
  assert.equal(capped[7]!.title, "No rule uses 16 variables")
  assert.ok(capped[7]!.detail.startsWith("--legacy · "))
})

// The whole of what is said of each: short lists, each line one to act on or to wave through at a
// glance. A line that comes or goes here is a change to weigh.
test("whole page: Tailwind 4 + shadcn (oklch)", () => {
  assert.deepEqual(titles(stack_1()), [
    "--muted-foreground on --muted: 4.3 to 1, by their names",
    "#ffffff is written out in 3 rules; --color-background says it",
    "20 variables write out a colour the palette has",
    "10 variables are oklch(0.985 0 0), and the palette has no such colour",
    "5 variables are oklch(0.145 0 0), and the palette has no such colour",
    "4 variables are oklch(0.269 0 0) in .dark, and the palette has no such colour",
    "3 variables are oklch(0.708 0 0), and the palette has no such colour",
  ])
})
test("whole page: shadcn, bare HSL in @layer base", () => {
  assert.deepEqual(titles(stack_2a()), [
    "--destructive-foreground on --destructive: 3.5 to 1, by their names",
    "--muted-foreground on --muted: 4.3 to 1, by their names",
    ".dark declares 18 of the colours and not --ring",
  ])
})
test("whole page: Radix, light and dark", () => {
  assert.deepEqual(titles(stack_3()), [
    "--text-dim on --panel: 3.1 to 1, in 1 rule (e.g. .hint)",
    "--on-accent on --accent: 3.2 to 1, in 1 rule (e.g. .btn)",
    "--blue-11 on --blue-3: 4.2 to 1, in 1 rule (e.g. .info)",
    "--accent-text (#0d74cf) is almost --blue-11 (#0d74ce) in :root",
    "--surface-raised (#fafafa) is almost --gray-2 (#f9f9f9) in :root",
    "--panel writes out #f9f9f9 in :root, which is --gray-2",
    "--panel writes out #191919 in .dark, which is --gray-2",
    "--accent-text writes out #70b8ff in .dark, which is --blue-11",
    "--tomato-*: none of its 12 steps is used",
    "--tomato-a*: none of its 12 steps is used",
    "--black-a*: 11 of 12 unused",
    "--blue-*: 9 of 12 unused",
    "No rule uses 5 variables",
  ])
})
test("whole page: Bootstrap 5.3", () => {
  assert.deepEqual(titles(stack_4()), [
    "19 variables write out a colour the palette has",
    "--bs-gray, --bs-gray-600 are the same colour",
    "--bs-gray-800, --bs-gray-dark are the same colour",
    "--bs-gray-*: none of its 9 steps is used",
    "No rule uses 27 variables",
  ])
})
test("whole page: Open Props", () => {
  assert.deepEqual(titles(stack_5()), [
    "--gray-0 on --brand: 2.1 to 1 in @media (prefers-color-scheme: dark) :root, in 1 rule (e.g. .btn)",
    "1rem is written out in 4 rules; --size-3 says it",
    "12px is written out in 5 rules, and no variable says it",
    "--size-*, --size-px-* hold the same 17 sizes",
    "8 scales are mostly unused (68 variables)",
    "--size-px-*: none of its 17 steps is used",
    "--ease-*: none of its 5 steps is used",
    "--layer-*: none of its 5 steps is used",
    "--size-fluid-*: none of its 3 steps is used",
    "No rule uses 7 variables",
  ])
})
test("whole page: Material 3, the system colours written out and referring", () => {
  assert.deepEqual(titles(stack_6a()), [
    "--md-sys-color-outline on --md-sys-color-surface: 4.3 to 1, in 1 rule (e.g. .hint)",
    "19 variables write out a colour the palette has",
    ".dark declares 19 of the colours and not 2 others",
    "--md-ref-palette-error*: none of its 13 steps is used",
    "--md-ref-palette-neutral-variant*: none of its 13 steps is used",
    "--md-ref-palette-neutral*: none of its 13 steps is used",
    "--md-ref-palette-primary*: none of its 13 steps is used",
    "--md-ref-palette-secondary*: none of its 13 steps is used",
  ])
  assert.deepEqual(titles(stack_6b()), [
    "--md-sys-color-outline on --md-sys-color-surface: 4.3 to 1, in 1 rule (e.g. .hint)",
    "--md-ref-palette-error*: 10 of 13 unused",
    "--md-ref-palette-neutral*: 9 of 13 unused",
    "--md-ref-palette-neutral-variant*: 8 of 13 unused",
    "--md-ref-palette-secondary*: 7 of 13 unused",
    "No rule uses 5 variables",
  ])
})

test("the cost: two thousand variables in well under a frame or three", () => {
  const hex = (n: number) => "#" + (n & 0xffffff).toString(16).padStart(6, "0")
  const big: Token[] = []
  for (let f = 0; f < 60; f++)
    for (let i = 0; i < 12; i++) {
      const v = hex(f * 2654435 + i * 917497), dark = hex(f * 99991 + i * 7919)
      big.push(col(`--c${f}x-${i + 1}`, v, [at(":root", v), ...(f % 3 ? [] : [at(".dark, .dark-theme", dark)])], { uses: i % 4 }))
    }
  for (let u = 0; u < 1000; u++) {
    const v = u % 3 ? big[(u * 7) % 720]!.value : hex(u * 104729)
    big.push(col(`--use-${["bg", "fg", "border", "ring"][u % 4]}-k${u}${u % 5 === 0 ? "-foreground" : ""}`, v, [at(":root", v), at(".dark", hex(u * 15485863))], { uses: u % 3 }))
  }
  for (let u = 0; u < 280; u++) big.push(size(`--size${u % 14}-${u}`, u, { uses: u % 2 }))
  const pairs: TokenPair[] = Array.from({ length: 200 }, (_, i) => ({ fg: big[720 + i]!.name, bg: big[1719 - i]!.name, rules: 1 + (i % 5), where: [".x"] }))
  const loose: LooseValue[] = Array.from({ length: 60 }, (_, i) => ({ kind: "colour", value: hex(i * 7777), rules: 2 + i, where: [".a"], tokens: i % 2 ? [big[i]!.name] : [] }))
  assert.equal(big.length, 2000)
  suggest(big, loose, pairs)
  const times = Array.from({ length: 7 }, () => {
    const t0 = performance.now()
    suggest(big, loose, pairs)
    return performance.now() - t0
  }).sort((a, b) => a - b)
  console.log(`suggest(), 2000 variables: ${times[3]!.toFixed(1)} ms (median of 7)`)
  // (Measured 20 ms; the bound is loose for a machine that is busy with the other suites.)
  assert.ok(times[0]! < 150, `${times[0]} ms`)
})
