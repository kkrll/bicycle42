// The Design system view's advice (src/renderer/ds-suggest.ts): what is a palette's variable and
// what a use's, and each kind of suggestion, on small sets of variables written out by hand after
// the libraries the advice was wrong about (Bootstrap, shadcn, Radix, Material, Open Props).
//
//   node scripts/build.mjs --tests && node --test dist/test/ds-suggest.test.cjs
import { test } from "node:test"
import assert from "node:assert/strict"
import type { Lch, LooseValue, Token, TokenPair, TokenWhere } from "../../overlay/protocol-tokens"
import { toOklch, write } from "../src/renderer/colour"
import { GROUPS, aliasName, contrastOf, families, paletteNames, stepFor, suggest, type Suggestion } from "../src/renderer/ds-suggest"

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
  assert.deepEqual(unused.map((s) => s.title), ["--tomato-*: none of its 12 steps is used", "No rule uses --legacy", "10 steps of the palette's scales are not used yet"])
  assert.match(unused[0]!.say, /import only the scales in use; otherwise remove them, unless something else \(a script, another page\) uses them\.$/)
  assert.doesNotMatch(unused[0]!.say, /--tomato-1`/)
  // A step left over of a ramp in use is not told to go, however many of its ramp are (--jade-*, nine of twelve): one quiet line, last.
  assert.equal(unused[2]!.say, "10 steps of the palette's scales are not used yet (e.g. `--jade-4`, `--jade-5`, `--jade-6`, `--jade-7`, `--jade-8`, `--jade-9` and 4 more): they may stay.")
  assert.equal(unused[1]!.say, "No rule on the page uses `--legacy`: remove it, unless something else (a script, another page) uses it.")
  assert.equal(families(tomato).ramps[0]!.base, "--tomato")
})

test("the order: by heading as GROUPS has them, and under a heading the heaviest first", () => {
  assert.deepEqual(GROUPS, [
    "Low contrast", "A hair off a palette colour", "Nearly the same colour", "Written out where a variable says it", "A palette colour written out again", "One colour, two names in the palette",
    "Missing in a theme", "Written out, and no variable says it", "A colour the palette does not have", "Scales", "Tiers", "Not used",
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
  assert.deepEqual([...new Set(groups)], GROUPS.filter((g) => g !== "Missing in a theme" && g !== "Nearly the same colour" && g !== "Tiers"))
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
const stack_B = () => sys([{ scope: "@layer theme :root, :host", live: true, decls: `--spacing: 0.25rem` }], `.p-4{padding:calc(var(--spacing) * 4)}`, [{ kind: "space", value: "1rem", rules: 6, where: [".hero", ".card"], tokens: [] }, { kind: "space", value: "4px", rules: 3, where: [".chip"], tokens: ["--spacing"] }])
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

// ── systems the advice had not seen: a hand-rolled product system, IBM Carbon (white; white and
// g100), a Primer-like functional set with no root rule, a legacy page with no palette. As a
// design-systems reviewer wrote them out (the rules that use them are a page's few, so "not
// used" is of that page).
const NEW = (() => {
  const L = (kind: any, value: string, rules: number, tokens: string[] = [], where = [".a", ".b"]) => ({ kind, value, rules, where, tokens })
  // N1 hand-rolled product system
  const GR = ["#f9fafb","#f3f4f6","#e5e7eb","#d1d5db","#9ca3af","#6b7280","#4b5563","#374151","#1f2937","#111827"], GN=[50,100,200,300,400,500,600,700,800,900]
  const BL = ["#eff6ff","#dbeafe","#bfdbfe","#93c5fd","#60a5fa","#3b82f6","#2563eb","#1d4ed8","#1e40af","#1e3a8a"]
  const pal = GR.map((v,i)=>`--gray-${GN[i]}: ${v}`).join("; ")+"; "+BL.map((v,i)=>`--blue-${GN[i]}: ${v}`).join("; ")+"; --white: #fff; --red-500: #ef4444; --red-600: #dc2626; --green-500: #22c55e"
  const sem = `--color-text-primary: var(--gray-900); --color-text-secondary: var(--gray-500); --color-text-disabled: var(--gray-400); --color-text-inverse: #ffffff; --color-text-link: var(--blue-600); --color-text-danger: #dc2626;
   --surface-default: var(--white); --surface-raised: #ffffff; --surface-sunken: var(--gray-50); --surface-overlay: rgba(17, 24, 39, 0.5); --surface-brand: var(--blue-600); --surface-brand-hover: #1d4fd8;
   --border-default: #e5e7eb; --border-strong: var(--gray-400); --border-focus: #2563eb; --color-success: #16a34a; --color-success-bg: #dcfce7; --color-warning: #d97706;
   --button-bg: var(--surface-brand); --button-text: var(--color-text-inverse); --input-border: var(--border-default); --input-placeholder: var(--color-text-disabled);
   --space-1: 4px; --space-2: 8px; --space-3: 12px; --space-4: 16px; --space-5: 20px; --space-6: 24px; --space-8: 32px; --radius-sm: 4px; --radius-md: 6px; --radius-lg: 12px; --font-size-sm: 14px; --font-size-md: 16px; --font-size-lg: 20px`
  const dark = `--color-text-primary: var(--gray-50); --color-text-secondary: var(--gray-400); --color-text-disabled: var(--gray-600); --color-text-link: var(--blue-400); --surface-default: var(--gray-900); --surface-raised: #1f2937; --surface-sunken: #0b0f19; --surface-brand: var(--blue-500); --border-default: #374151; --border-strong: var(--gray-500); --color-text-danger: #f87171; --color-success: #4ade80; --color-warning: #fbbf24`
  const css = `body{color:var(--color-text-primary);background:var(--surface-default)} .card{background:var(--surface-raised);color:var(--color-text-secondary);border-color:var(--border-default);padding:var(--space-4);border-radius:var(--radius-md)} .well{background:var(--surface-sunken);color:var(--color-text-secondary)} .btn{background:var(--button-bg);color:var(--button-text);padding:var(--space-2) var(--space-4)} .btn:hover{background:var(--surface-brand-hover)} input{border-color:var(--input-border)} input::placeholder{color:var(--input-placeholder);background:var(--surface-default)} a{color:var(--color-text-link)} .err{color:var(--color-text-danger);background:var(--surface-default)} .ok{color:var(--color-success);background:var(--color-success-bg)} .warn{color:var(--color-warning);background:var(--surface-default)} :focus{outline-color:var(--border-focus)} .scrim{background:var(--surface-overlay)} .strong{border-color:var(--border-strong)} .sm{font-size:var(--font-size-sm);gap:var(--space-1) var(--space-3)} .lg{font-size:var(--font-size-lg);border-radius:var(--radius-lg);margin:var(--space-6) var(--space-8)} .x{border-radius:var(--radius-sm);font-size:var(--font-size-md);gap:var(--space-5)} .badge{background:var(--red-500);color:var(--white)} .tag{background:var(--green-500)}`
  const stack_N1 = () => sys([{scope:":root",decls:pal+"; "+sem},{scope:'[data-theme="dark"]',decls:dark}], css,
   [L("colour","rgb(107, 114, 128)",7,["--gray-500"]), L("space","16px",9,["--space-4"]), L("space","10px",6), L("colour","#fafafa",4), L("radius","6px",5,["--radius-md"]), L("text","13px",8)].map((l:any)=>l.kind==="colour"?{...l,lch:undefined}:l))
  
  // N2 Carbon white theme only, then white + g100
  const CW = `--cds-background: #ffffff; --cds-background-hover: rgba(141, 141, 141, 0.12); --cds-layer-01: #f4f4f4; --cds-layer-02: #ffffff; --cds-layer-03: #f4f4f4; --cds-layer-accent-01: #e0e0e0; --cds-layer-accent-02: #e0e0e0; --cds-layer-accent-03: #e0e0e0; --cds-field-01: #f4f4f4; --cds-field-02: #ffffff; --cds-field-03: #f4f4f4; --cds-border-subtle-00: #e0e0e0; --cds-border-subtle-01: #c6c6c6; --cds-border-subtle-02: #e0e0e0; --cds-border-subtle-03: #c6c6c6; --cds-border-strong-01: #8d8d8d; --cds-border-strong-02: #8d8d8d; --cds-border-strong-03: #8d8d8d; --cds-text-primary: #161616; --cds-text-secondary: #525252; --cds-text-placeholder: rgba(22, 22, 22, 0.4); --cds-text-helper: #6f6f6f; --cds-text-on-color: #ffffff; --cds-text-disabled: rgba(22, 22, 22, 0.25); --cds-link-primary: #0f62fe; --cds-link-primary-hover: #0043ce; --cds-icon-primary: #161616; --cds-icon-secondary: #525252; --cds-button-primary: #0f62fe; --cds-button-primary-hover: #0050e6; --cds-button-secondary: #393939; --cds-button-danger-primary: #da1e28; --cds-support-error: #da1e28; --cds-support-success: #24a148; --cds-support-warning: #f1c21b; --cds-focus: #0f62fe; --cds-interactive: #0f62fe; --cds-spacing-01: 0.125rem; --cds-spacing-02: 0.25rem; --cds-spacing-03: 0.5rem; --cds-spacing-04: 0.75rem; --cds-spacing-05: 1rem; --cds-spacing-06: 1.5rem; --cds-spacing-07: 2rem`
  const CG = `--cds-background: #161616; --cds-layer-01: #262626; --cds-layer-02: #393939; --cds-layer-03: #525252; --cds-layer-accent-01: #393939; --cds-layer-accent-02: #525252; --cds-layer-accent-03: #6f6f6f; --cds-field-01: #262626; --cds-field-02: #393939; --cds-field-03: #525252; --cds-border-subtle-00: #393939; --cds-border-subtle-01: #525252; --cds-border-subtle-02: #6f6f6f; --cds-border-subtle-03: #6f6f6f; --cds-border-strong-01: #6f6f6f; --cds-border-strong-02: #8d8d8d; --cds-border-strong-03: #a8a8a8; --cds-text-primary: #f4f4f4; --cds-text-secondary: #c6c6c6; --cds-text-placeholder: rgba(244, 244, 244, 0.4); --cds-text-helper: #a8a8a8; --cds-text-on-color: #ffffff; --cds-text-disabled: rgba(244, 244, 244, 0.25); --cds-link-primary: #78a9ff; --cds-link-primary-hover: #a6c8ff; --cds-icon-primary: #f4f4f4; --cds-icon-secondary: #c6c6c6; --cds-button-primary: #0f62fe; --cds-button-primary-hover: #0050e6; --cds-button-secondary: #6f6f6f; --cds-button-danger-primary: #da1e28; --cds-support-error: #fa4d56; --cds-support-success: #42be65; --cds-support-warning: #f1c21b; --cds-focus: #ffffff; --cds-interactive: #4589ff`
  const ccss = `body{background-color:var(--cds-background);color:var(--cds-text-primary)} .cds--tile{background-color:var(--cds-layer-01);color:var(--cds-text-secondary)} .cds--btn--primary{background-color:var(--cds-button-primary);color:var(--cds-text-on-color)} .cds--btn--secondary{background-color:var(--cds-button-secondary);color:var(--cds-text-on-color)} .cds--btn--danger{background-color:var(--cds-button-danger-primary);color:var(--cds-text-on-color)} .cds--text-input{background-color:var(--cds-field-01);color:var(--cds-text-primary);border-color:var(--cds-border-strong-01)} .cds--text-input::placeholder{color:var(--cds-text-placeholder)} .cds--form__helper-text{color:var(--cds-text-helper);background-color:var(--cds-layer-01)} a{color:var(--cds-link-primary)} a:hover{color:var(--cds-link-primary-hover)} .cds--tag{background-color:var(--cds-layer-accent-01)} .warn{color:var(--cds-support-warning);background-color:var(--cds-background)} .err{color:var(--cds-support-error);background-color:var(--cds-layer-01)} .ok{color:var(--cds-support-success)} :focus{outline-color:var(--cds-focus)} .i{fill:var(--cds-icon-primary)} .i2{fill:var(--cds-icon-secondary)} .p{padding:var(--cds-spacing-05) var(--cds-spacing-03)} hr{border-color:var(--cds-border-subtle-01)} .dis{color:var(--cds-text-disabled)} .l2{background-color:var(--cds-layer-02)} .h{background-color:var(--cds-background-hover)} .bh{background-color:var(--cds-button-primary-hover)}`
  const stack_N2a = () => sys([{scope:":root",decls:CW}], ccss)
  const stack_N2b = () => sys([{scope:":root",decls:CW},{scope:".cds--g100",decls:CG}], ccss)
  
  // N3 Primer-like: functional only, no plain root rule
  const PL = `--fgColor-default: #1f2328; --fgColor-muted: #59636e; --fgColor-onEmphasis: #ffffff; --fgColor-accent: #0969da; --fgColor-danger: #d1242f; --fgColor-disabled: #818b98; --bgColor-default: #ffffff; --bgColor-muted: #f6f8fa; --bgColor-inset: #f6f8fa; --bgColor-emphasis: #25292e; --bgColor-accent-emphasis: #0969da; --bgColor-accent-muted: #ddf4ff; --bgColor-danger-emphasis: #cf222e; --bgColor-success-emphasis: #1f883d; --borderColor-default: #d1d9e0; --borderColor-muted: #d1d9e0b3; --button-primary-bgColor-rest: #1f883d; --button-primary-fgColor-rest: #ffffff; --button-default-bgColor-rest: #f6f8fa; --base-size-4: 0.25rem; --base-size-8: 0.5rem; --base-size-16: 1rem; --borderRadius-medium: 0.375rem`
  const PD = `--fgColor-default: #f0f6fc; --fgColor-muted: #9198a1; --fgColor-onEmphasis: #ffffff; --fgColor-accent: #4493f8; --fgColor-danger: #f85149; --fgColor-disabled: #656c7699; --bgColor-default: #0d1117; --bgColor-muted: #151b23; --bgColor-inset: #010409; --bgColor-emphasis: #3d444d; --bgColor-accent-emphasis: #1f6feb; --bgColor-accent-muted: #388bfd1a; --bgColor-danger-emphasis: #da3633; --bgColor-success-emphasis: #238636; --borderColor-default: #3d444d; --borderColor-muted: #3d444db3; --button-primary-bgColor-rest: #238636; --button-primary-fgColor-rest: #ffffff; --button-default-bgColor-rest: #212830`
  const pcss = `body{color:var(--fgColor-default);background-color:var(--bgColor-default)} .muted{color:var(--fgColor-muted);background-color:var(--bgColor-muted)} .Label--accent{color:var(--fgColor-accent);background-color:var(--bgColor-accent-muted)} .btn-primary{color:var(--button-primary-fgColor-rest);background-color:var(--button-primary-bgColor-rest)} .State--closed{color:var(--fgColor-onEmphasis);background-color:var(--bgColor-danger-emphasis)} .btn{background-color:var(--button-default-bgColor-rest);border-color:var(--borderColor-default);padding:var(--base-size-4) var(--base-size-16);border-radius:var(--borderRadius-medium)} .well{background-color:var(--bgColor-inset);border-color:var(--borderColor-muted)} .d{color:var(--fgColor-danger)} .dis{color:var(--fgColor-disabled);background-color:var(--bgColor-default)} .em{background-color:var(--bgColor-emphasis);color:var(--fgColor-onEmphasis)} .ae{background-color:var(--bgColor-accent-emphasis);color:var(--fgColor-onEmphasis)} .s{background-color:var(--bgColor-success-emphasis);color:var(--fgColor-onEmphasis);gap:var(--base-size-8)}`
  const stack_N3 = () => sys([{scope:'[data-color-mode="light"][data-light-theme="light"], [data-color-mode="auto"][data-light-theme="light"]',live:true,decls:PL},{scope:'[data-color-mode="dark"][data-dark-theme="dark"], [data-color-mode="auto"][data-light-theme="dark"]',live:false,decls:PD},{scope:'@media (prefers-color-scheme: dark) [data-color-mode="auto"][data-dark-theme="dark"]',live:false,decls:PD}], pcss)
  
  // N4 messy legacy
  const leg = `--main-color: #333; --text-color: #333333; --header-bg: #333; --dark-grey: #343434; --grey: #666; --grey2: #676767; --light-grey: #eee; --lightgray: #eeeeee; --border-color: #ddd; --link: #0066cc; --link-hover: #0066cb; --white: #fff; --bg: #ffffff; --accent: #e74c3c; --accent2: #e74c3c; --padding: 10px; --big-padding: 20px; --old-brand: #ff6600; --font: Arial, sans-serif`
  const lcss = `body{color:var(--text-color);background:var(--bg);font-family:var(--font)} header{background:var(--header-bg);color:var(--white)} a{color:var(--link)} a:hover{color:var(--link-hover)} .box{border-color:var(--border-color);padding:var(--padding)} .note{color:var(--grey);background:var(--light-grey)} .btn{background:var(--accent);color:var(--white)} .foot{color:var(--grey2);background:var(--dark-grey)} .big{padding:var(--big-padding)} .h{color:var(--main-color)}`
  const stack_N4 = () => sys([{scope:":root",decls:leg}], lcss, [
   {kind:"colour",value:"#333",rules:23,where:[".nav a",".title"],tokens:["--main-color","--text-color","--header-bg"]} as any,
   {kind:"colour",value:"#323232",rules:4,where:[".sidebar"],tokens:[]},{kind:"colour",value:"#343434",rules:3,where:[".x"],tokens:["--dark-grey"]},{kind:"colour",value:"#666",rules:14,where:[".meta"],tokens:["--grey"]},{kind:"colour",value:"#656565",rules:2,where:[".y"],tokens:[]},{kind:"colour",value:"#999",rules:9,where:[".z"],tokens:[]},{kind:"colour",value:"#f5f5f5",rules:8,where:[".row"],tokens:[]},{kind:"colour",value:"#f4f4f4",rules:5,where:[".alt"],tokens:[]},{kind:"colour",value:"#f6f6f6",rules:3,where:[".q"],tokens:[]},{kind:"colour",value:"#e74c3c",rules:6,where:[".err"],tokens:["--accent","--accent2"]},{kind:"colour",value:"#ddd",rules:11,where:["td"],tokens:["--border-color"]},{kind:"colour",value:"#ccc",rules:7,where:["th"],tokens:[]},{kind:"colour",value:"#0066cc",rules:5,where:[".more"],tokens:["--link"]},{kind:"colour",value:"#06c",rules:3,where:[".w"],tokens:[]},
   {kind:"space",value:"10px",rules:31,where:[".a"],tokens:["--padding"]},{kind:"space",value:"15px",rules:12,where:[".b"],tokens:[]},{kind:"space",value:"12px",rules:6,where:[".c"],tokens:[]},{kind:"space",value:"20px",rules:9,where:[".d"],tokens:["--big-padding"]}])
  return { N1: stack_N1, N2a: stack_N2a, N2b: stack_N2b, N3: stack_N3, N4: stack_N4 }
})()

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
  assert.match(m3.say, /^19 variables write out a colour the palette has \(in `\.dark`: `--md-sys-color-inverse-surface`, `--md-sys-color-on-surface` are `--md-ref-palette-neutral90`; .*; in `:root`: .*; `--md-sys-color-primary` is `--md-ref-palette-primary40`; .*; and 21 more of the same kind\): make them refer to the palette's variables, unless the build writes the values in on purpose\.$/)
  assert.equal(m3.names.length, 19)
  // Twelve are said, each with its rule where the variable has more than one, as the other folds do.
  assert.equal(m3.say.split("; ").length, 13)
  assert.match(in_(stack_4(), REFER)[0]!.say, /\(`--bs-danger` is `--bs-red`; `--bs-dark` is `--bs-gray-900`; in `:root, \[data-bs-theme=light\]`: .*; in `\[data-bs-theme=dark\]`: .*; and 11 more of the same kind\)/)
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
    "6 rules write the spacing `1rem` literally (e.g. `.hero`, `.card`): use `calc(var(--spacing) * 4)` there.",
    "3 rules write the spacing `4px` literally (e.g. `.chip`): use `var(--spacing)` there.",
  ])
  const spacing = size("--spacing", 4)
  const lit = (value: string): LooseValue[] => [{ kind: "space", value, rules: 3, where: [".a"], tokens: [] }]
  assert.match(suggest([spacing], lit("2px"), [])[0]!.say, /use `calc\(var\(--spacing\) \* 0\.5\)` there\.$/)
  // Only in the unit --spacing is written in: at a root of 20px, three margins of 1rem are 20px,
  // five of `--spacing: 4px` and not the four that 16px to a rem would say. In one unit the ratio
  // holds whatever the root's size.
  const NONE = "Written out, and no variable says it"
  assert.equal(suggest([spacing], lit("1rem"), [])[0]!.group, NONE)
  assert.equal(suggest([spacing], lit("0.125rem"), [])[0]!.group, NONE)
  const rem = size("--spacing", 4, { value: "4px", where: [{ scope: ":root", value: "0.25rem", on: true }] })
  // A value in px beside a --spacing in rem: by the px --spacing comes to on the page (4 at a
  // root of 16px: four of it; 5 at a root of 20px: 16px is no multiple, 20px is four).
  assert.match(suggest([rem], lit("16px"), [])[0]!.say, /use `calc\(var\(--spacing\) \* 4\)` there\.$/)
  assert.equal(suggest([{ ...rem, value: "5px", size: 5 }], lit("16px"), [])[0]!.group, NONE)
  assert.match(suggest([{ ...rem, value: "5px", size: 5 }], lit("20px"), [])[0]!.say, /\* 4\)` there\.$/)
  assert.match(suggest([rem], lit("1rem"), [])[0]!.say, /use `calc\(var\(--spacing\) \* 4\)` there\.$/)
  assert.match(suggest([rem], lit("0.75rem"), [])[0]!.say, /use `calc\(var\(--spacing\) \* 3\)` there\.$/)
  // (What it comes to is not what is weighed: 5px at a root of 20px, written 0.25rem.)
  assert.match(suggest([{ ...rem, value: "5px", size: 5 }], lit("1rem"), [])[0]!.say, /\* 4\)` there\.$/)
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
    // (The palette's own ramps, --gray-* and --red-* and --indigo-*, are in the last line: their steps may stay.)
    "6 scales are mostly unused (45 variables)",
    "--size-px-*: none of its 17 steps is used",
    "--ease-*: none of its 5 steps is used",
    "--layer-*: none of its 5 steps is used",
    "--size-fluid-*: none of its 3 steps is used",
    "No rule uses 2 variables",
    "28 steps of the palette's scales are not used yet",
  ])
  assert.match(op[0]!.say, /^No rule on the page uses most of the steps of 6 scales \(`--size-\*`: 14 of 17, `--font-size-\*`: 8 of 10, .*\): if the scales come with a library, they come whole and the steps may stay; otherwise remove those that nothing else \(a script, another page\) uses either\.$/)
  // Six whole, three in part and a name in none: seven lines, and the rest counted in the last.
  const fam = (base: string, n: number, used: number) => Array.from({ length: n }, (_, i) => size(`--${base}-${i + 1}`, i + 1, { uses: i < used ? 1 : 0 }))
  const tokens = [...Array.from({ length: 6 }, (_, i) => fam(`w${"abcdef"[i]}`, 10 + i, 0)), ...Array.from({ length: 3 }, (_, i) => fam(`p${"abc"[i]}`, 4, 1)), [size("--legacy", 3, { uses: 0 })]].flat()
  const capped = in_(suggest(tokens, [], []), UNUSED)
  assert.equal(capped.length, 8)
  assert.equal(capped[0]!.title, "--wf-*: none of its 15 steps is used")
  assert.equal(capped[7]!.title, "No rule uses 7 variables")
  // (Four in part or more are one line themselves.)
  const four = [...Array.from({ length: 4 }, (_, i) => fam(`p${"abcd"[i]}`, 4, 1))].flat()
  assert.deepEqual(in_(suggest(four, [], []), UNUSED).map((s) => s.title), ["4 scales are mostly unused (12 variables)"])
  assert.ok(capped[7]!.detail.startsWith("--legacy · "))
})

// The whole of what is said of each: short lists, each line one to act on or to wave through at a
// glance. A line that comes or goes here is a change to weigh.
test("whole page: Tailwind 4 + shadcn (oklch)", () => {
  assert.deepEqual(titles(stack_1()), [
    "--muted-foreground on --muted: 4.3 to 1, by their names",
    "#ffffff is written out in 3 rules; --color-background says it",
    "20 variables write out a colour the palette has",
    // (Tailwind's neutral steps the build left out: one line for the four, not a line each.)
    "4 colours are shared by three variables or more, and the palette has none of them",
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
    // (No palette ramp in use is said to be mostly unused, --black-a* with one step of twelve used neither.)
    "24 steps of the palette's scales are not used yet",
  ])
})
test("whole page: Bootstrap 5.3", () => {
  assert.deepEqual(titles(stack_4()), [
    "19 variables write out a colour the palette has",
    "--bs-gray, --bs-gray-600 are the same colour",
    "--bs-gray-800, --bs-gray-dark are the same colour",
    // (Most of --bs-gray-* and the colours' names are what the first line says to refer to.)
    // (Not the nineteen the first line says to make refer to the palette: six others.)
    "No rule uses 6 variables",
    "2 steps of the palette's scales are not used yet",
  ])
})
test("whole page: Open Props", () => {
  assert.deepEqual(titles(stack_5()), [
    "--gray-0 on --brand: 2.1 to 1 in @media (prefers-color-scheme: dark) :root, in 1 rule (e.g. .btn)",
    "1rem is written out in 4 rules; --size-3 says it",
    "12px is written out in 5 rules, and no variable says it",
    "--size-*, --size-px-* hold the same 17 sizes",
    // (The palette's own ramps, --gray-* and --red-* and --indigo-*, are in the last line: their steps may stay.)
    "6 scales are mostly unused (45 variables)",
    "--size-px-*: none of its 17 steps is used",
    "--ease-*: none of its 5 steps is used",
    "--layer-*: none of its 5 steps is used",
    "--size-fluid-*: none of its 3 steps is used",
    "No rule uses 2 variables",
    "28 steps of the palette's scales are not used yet",
  ])
})
test("whole page: Material 3, the system colours written out and referring", () => {
  assert.deepEqual(titles(stack_6a()), [
    "--md-sys-color-outline on --md-sys-color-surface: 4.3 to 1, in 1 rule (e.g. .hint)",
    "19 variables write out a colour the palette has",
    // (The scrim and the shadow are black in both themes by design; and the palette the second
    // line says to refer to is not said to be unused.)
    "33 steps of the palette's scales are not used yet",
  ])
  assert.deepEqual(titles(stack_6b()), [
    "--md-sys-color-outline on --md-sys-color-surface: 4.3 to 1, in 1 rule (e.g. .hint)",
    // (A page uses a few tones of each tonal palette: one line for all that are left, not one a palette.)
    "39 steps of the palette's scales are not used yet",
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
  // (Measured 30 ms; the bound is loose for a machine that is busy with the other suites.)
  assert.ok(times[0]! < 150, `${times[0]} ms`)
})


// ── a design-systems reviewer's round: systems the tests had not seen ───────────────────────────
test("a. a numbered family of uses is not a palette: --surface-1 … -3, Carbon's -01 … -03", () => {
  // Three surfaces and three texts written out, and uses that share their colours: only the pair hard to read.
  const p1 = sys([{ scope: ":root", decls: `--text-1: #111111; --text-2: #555555; --text-3: #999999; --surface-1: #ffffff; --surface-2: #f5f5f5; --surface-3: #eeeeee; --border: #eeeeee; --card: #f5f5f5; --brand: #2563eb; --link: #2563eb; --focus: #2563eb` }, { scope: ".dark", decls: `--text-1: #eeeeee; --text-2: #aaaaaa; --text-3: #777777; --surface-1: #111111; --surface-2: #1a1a1a; --surface-3: #222222; --border: #222222; --card: #1a1a1a` }], `body{color:var(--text-1);background:var(--surface-1)} .c{color:var(--text-2);background:var(--card);border-color:var(--border)} .m{color:var(--text-3);background:var(--surface-2)} .w{background:var(--surface-3)} a{color:var(--link);outline-color:var(--focus);fill:var(--brand)}`)
  assert.deepEqual(titles(p1), ["--text-3 on --surface-2: 2.6 to 1, in 1 rule (e.g. .m)"])
  // Carbon: no "the same colour: keep one", no "make them refer".
  for (const all of [NEW.N2a(), NEW.N2b()]) assert.deepEqual([...in_(all, SAME), ...in_(all, REFER), ...in_(all, NO_PALETTE)], [])
  // By its colours alone a family is a palette only of five steps or more, each its own colour, lightness one way.
  const greys = ["#f5f5f5", "#e0e0e0", "#bdbdbd", "#8a8a8a", "#555555", "#2b2b2b", "#111111"]
  const fam = (base: string, n: number, pad = false, vals = greys) => vals.slice(0, n).map((v, i) => col(`${base}${pad ? "0" : ""}${i + 1}`, v))
  const refers = (ts: Token[]) => in_(suggest([...ts, col("--line", ts[1]!.value)], [], []), REFER).length
  assert.equal(refers(fam("--tone-", 5)), 1)
  assert.equal(refers(fam("--tone-", 4)), 0)
  assert.equal(refers(fam("--layer-", 5)), 0)
  assert.equal(refers(fam("--tone-", 5, true)), 0)
  assert.equal(refers(fam("--tone-", 5, false, ["#f5f5f5", "#e0e0e0", "#e0e0e0", "#8a8a8a", "#555555"])), 0)
  // One step against the run only of seven or more.
  const swap = (n: number) => { const v = greys.slice(0, n); [v[2], v[3]] = [v[3]!, v[2]!]; return v }
  assert.equal(refers(fam("--tone-", 6, false, swap(6))), 0)
  assert.equal(refers(fam("--tone-", 7, false, swap(7))), 1)
  // A colour's name or a tier's is a palette as before, of three steps and level ones too.
  assert.equal(refers(fam("--grey-", 3)), 1)
  assert.equal(refers(fam("--core-tone-", 3)), 1)
})

test("b. a name a line says to refer to is not said to be unused; a ramp's spare steps are one quiet line", () => {
  const all = sys([{ scope: ":root", decls: `--gray-100: #f3f4f6; --gray-200: #e5e7eb; --gray-300: #d1d5db; --gray-400: #9ca3af; --gray-500: #6b7280; --gray-600: #4b5563; --border: #e5e7eb` }], `.a{border-color:var(--border);color:var(--gray-600);background:var(--gray-100);fill:var(--gray-300);stroke:var(--gray-400)}`)
  assert.deepEqual(titles(all), ["--border writes out #e5e7eb, which is --gray-200", "1 step of the palette's scales is not used yet"])
  assert.equal(all[1]!.say, "1 step of the palette's scales is not used yet (e.g. `--gray-500`): it may stay.")
  // On every stack: nothing a line points at is in a line under "Not used".
  for (const f of [stack_1, stack_3, stack_4, stack_5, stack_6a, stack_6b, NEW.N1, NEW.N2b, NEW.N4]) {
    const got = f(), idle = new Set(in_(got, UNUSED).flatMap((s) => s.detail.split(" · ")))
    const told = [...in_(got, REFER), ...in_(got, NEAR)].flatMap((s) => [...s.say.matchAll(/(?:which is|is almost|are almost|\b(?:is|are)) `(--[\w-]+)`/g)].map((m) => m[1]!))
    assert.ok(told.length > 0 || !in_(got, REFER).length)
    assert.deepEqual(told.filter((n) => idle.has(n)), [])
  }
  // A literal's variable too, and a whole scale nothing uses is still said.
  const lit = suggest([col("--ink", "#123456", undefined, { uses: 0 }), col("--old", "#654321", undefined, { uses: 0 })], [{ kind: "colour", value: "#123456", rules: 3, where: [".a"], tokens: ["--ink"] }], [])
  assert.deepEqual(in_(lit, UNUSED).map((s) => s.title), ["No rule uses --old"])
})

test("d. two colours a hair apart, neither the palette's: variables, a state, literals", () => {
  const all = sys([{ scope: ":root", decls: `--link: #0066cc; --link-hover: #0066cb; --grey: #666666; --grey2: #676767; --gray-dark: #333; --charcoal: #343434` }], `a{color:var(--link)} a:hover{color:var(--link-hover)} .x{color:var(--grey);fill:var(--grey2);stroke:var(--gray-dark);background:var(--charcoal)}`)
  const alike = in_(all, "Nearly the same colour")
  assert.deepEqual(alike.map((s) => s.say), [
    "`--gray-dark` (`#333`) and `--charcoal` (`#343434`) are almost the same colour: make them one colour, if the difference is not meant.",
    "`--grey` (`#666666`) and `--grey2` (`#676767`) are almost the same colour: make them one colour, if the difference is not meant.",
    "`--link-hover` (`#0066cb`) is a hair off `--link` (`#0066cc`): if a hover colour is meant, it does not show; if not, make them one colour.",
  ])
  // A state two digits off is a state; two colours that far apart, or the same, are not said.
  const two = (a: string, b: string, x = "--link", y = "--link-hover") => in_(suggest([col(x, a), col(y, b)], [], []), "Nearly the same colour").length
  assert.equal(two("#0066cc", "#0066ca"), 0)
  assert.equal(two("#0066cc", "#0066ca", "--link", "--anchor"), 1)
  assert.equal(two("#666666", "#6a6a6a", "--a", "--b"), 0)
  assert.equal(two("#666666", "#666666", "--a", "--b"), 0)
  // Where the palette has a step as near, that is the line (a hair off a palette colour), not this.
  const withStep = suggest([...["#eff6ff", "#bfdbfe", "#3b82f6", "#1d4ed8", "#1e3a8a"].map((v, i) => col(`--blue-${i + 1}`, v)), col("--a", "#3b82f7"), col("--b", "#3b83f6")], [], [])
  assert.equal(in_(withStep, "Nearly the same colour").length, 0)
  assert.equal(in_(withStep, NEAR).length, 2)
  // Literals, each in two rules or more: one line, the most written first; a variable one of them has is the one to use.
  const L = (value: string, rules: number, tokens: string[] = []): LooseValue => ({ kind: "colour", value, rules, where: [".a"], tokens })
  const lits = in_(suggest([col("--ink", "#333333")], [L("#f4f4f4", 6), L("#f5f5f5", 4), L("#f6f6f6", 2), L("#333333", 9, ["--ink"]), L("#343434", 2), L("#ff0000", 5), L("#0000ff", 5)], []), "Nearly the same colour")
  assert.deepEqual(lits.map((s) => s.say), [
    "Three near-greys are written out: `#f4f4f4` (6 rules), `#f5f5f5` (4), `#f6f6f6` (2): one variable for the three, if the difference is not meant.",
    "Two near-greys are written out: `#333333` (9 rules), `#343434` (2): use `var(--ink)` (`#333333`) for the two, if the difference is not meant.",
  ])
  // Six of a kind at most: more are one line.
  const many = Array.from({ length: 8 }, (_, i) => [col(`--a${"abcdefgh"[i]}`, `#${i}${i}66cc`), col(`--b${"abcdefgh"[i]}`, `#${i}${i}66cd`)]).flat()
  const folded = in_(suggest(many, [], []), "Nearly the same colour")
  assert.deepEqual(folded.map((s) => s.title), ["8 pairs of variables are almost the same colour"])
})

test("e. stepFor: the palette's variable a colour is exactly, in a rule", () => {
  const grey = ["#fcfcfc", "#f9f9f9", "#f0f0f0", "#e8e8e8", "#e0e0e0"], dark = ["#111111", "#191919", "#222222", "#2a2a2a", "#313131"]
  const themed = grey.map((v, i) => col(`--gray-${i + 1}`, v, [at(":root, .light", v), at(".dark, .dark-theme", dark[i]!)], { uses: 2 }))
  const tokens = [...themed, col("--white", "#ffffff"), col("--surface-1", "#f0f0f0"), col("--panel", "#e8e8e8"), col("--blue-500", "#3b82f6", [at(":root", "#3b82f6")], { bare: { fn: "rgb" } })]
  const name = (hex: string, scope?: string, bare?: Token["bare"], forName?: string) => stepFor(tokens, lch(hex), scope, bare, forName)?.name
  assert.equal(name("#f0f0f0", undefined, undefined), "--gray-3")
  assert.equal(name("#f0f0f0", ":root", undefined), "--gray-3")
  // A themed step is each colour under its own rule (an app's `.dark` is Radix's `.dark, .dark-theme`).
  assert.equal(name("#222222", ".dark", undefined), "--gray-3")
  assert.equal(name("#222222", ":root", undefined), undefined)
  assert.equal(name("#222222", undefined, undefined), undefined)
  // A step that is one colour everywhere is that in any rule; a use that has the colour is never named.
  assert.equal(name("#ffffff", ".dark", undefined), "--white")
  assert.equal(name("#e8e8e8", undefined, undefined), "--gray-4")
  assert.equal(stepFor([col("--surface-1", "#f0f0f0"), col("--panel", "#f0f0f0")], lch("#f0f0f0"), undefined, undefined), undefined)
  // The same shape only: a whole colour is not a variable of numbers, nor the other way.
  assert.equal(name("#3b82f6", undefined, undefined), undefined)
  assert.equal(name("#3b82f6", undefined, { fn: "rgb" }), "--blue-500")
  assert.equal(name("#3b82f6", undefined, { fn: "rgb", commas: true }), undefined)
  // Exactly: a digit off is not it.
  assert.equal(name("#f0f0f1", undefined, undefined), undefined)
  // Of several, the one that shares most words with the name, then the most used; nothing to choose by: none.
  const twice = [col("--blue-100", "#ffffff"), col("--neutral-100", "#ffffff"), col("--blue-50", "#3b82f6"), col("--blue-0", "#000000"), col("--neutral-50", "#777777"), col("--neutral-0", "#000001")]
  assert.equal(stepFor(twice, lch("#ffffff"), undefined, undefined), undefined)
  assert.equal(stepFor(twice, lch("#ffffff"), undefined, undefined, "--on-blue")?.name, "--blue-100")
  assert.equal(stepFor(twice.map((t) => (t.name === "--neutral-100" ? { ...t, uses: 5 } : t)), lch("#ffffff"), undefined, undefined)?.name, "--neutral-100")
  // One being edited is not what to point at.
  assert.equal(stepFor(tokens.map((t) => (t.name === "--white" ? { ...t, set: "#fffffe" } : t)), lch("#ffffff"), undefined, undefined), undefined)
})

test("f. contrast is not asked of a disabled pair: by a name, or by every rule that uses it", () => {
  const sheet = [{ scope: ":root", decls: `--bg: #fff; --text-disabled: #b0b0b0; --btn-disabled-bg: #eee; --btn-disabled-fg: #aaa` }]
  assert.deepEqual(titles(sys(sheet, `.d{color:var(--text-disabled);background:var(--bg)} button:disabled{color:var(--btn-disabled-fg);background:var(--btn-disabled-bg)}`)), [])
  const low = (where: string[]) => in_(suggest([col("--bg", "#ffffff"), col("--hint", "#b0b0b0")], [], [{ fg: "--hint", bg: "--bg", rules: where.length, where }]), LOW).length
  assert.equal(low(["button:disabled", ".btn[disabled]"]), 0)
  assert.equal(low(['.x[aria-disabled="true"]', ".tab.is-inactive"]), 0)
  assert.equal(low(["button:disabled", ".hint"]), 1)
  assert.equal(low([]), 1)
  assert.deepEqual(titles(NEW.N3()), [])
})

test("g. a theme is not told it leaves out what is one colour in every theme: black, white, nothing, a scrim", () => {
  const root = `--bg: #ffffff; --fg: #111111; --muted: #666666; --line: #dddddd; --card: #fafafa; --accent: #0a58ca`
  const dark = `--bg: #111111; --fg: #eeeeee; --muted: #999999; --line: #333333; --card: #1a1a1a; --accent: #6ea8fe`
  const theme = (more: string) => in_(sys([{ scope: ":root", decls: `${root}; ${more}` }, { scope: ".dark", decls: dark }]), THEME).map((s) => s.title)
  assert.deepEqual(theme("--ring: #0a58ca"), [".dark declares 6 of the colours and not --ring"])
  assert.deepEqual(theme("--scrim: #000000; --on-accent: #ffffff; --none: rgba(10, 20, 30, 0)"), [])
  assert.deepEqual(theme("--modal-backdrop: #1f2937; --card-shadow: #0f172a; --overlay: #334155"), [])
  assert.deepEqual(in_(stack_6a(), THEME), [])
})

test("h. colours the palette lacks: more than three are one line", () => {
  const lack = in_(stack_1(), NO_PALETTE)
  assert.equal(lack.length, 1)
  assert.match(lack[0]!.say, /^4 colours are each shared by three variables or more and no palette variable has them \(`oklch\(0\.985 0 0\)`: .*\): add to the palette those that are colours of the design, and make the variables refer to them\.$/)
  // Three or fewer stay a line each.
  const pal = ["#eff6ff", "#bfdbfe", "#3b82f6", "#1d4ed8", "#1e3a8a"].map((v, i) => col(`--blue-${i + 1}`, v))
  const shared = (n: number) => Array.from({ length: n }, (_, i) => ["a", "b", "c"].map((x) => col(`--${x}${i}`, `#${i + 2}0${i + 2}000`))).flat()
  assert.equal(in_(suggest([...pal, ...shared(3)], [], []), NO_PALETTE).length, 3)
  assert.equal(in_(suggest([...pal, ...shared(4)], [], []), NO_PALETTE).length, 1)
})

test("whole page: a hand-rolled product system (uses over a small palette, a dark theme)", () => {
  assert.deepEqual(titles(NEW.N1()), [
    '--color-success on --color-success-bg: 1.5 to 1 in [data-theme="dark"], in 1 rule (e.g. .ok)',
    '--input-placeholder on --surface-default: 2.3 to 1 in [data-theme="dark"], in 1 rule (e.g. input::placeholder)',
    "--color-warning on --surface-default: 3.1 to 1, in 1 rule (e.g. .warn)",
    '--button-text on --button-bg: 3.6 to 1 in [data-theme="dark"], in 1 rule (e.g. .btn)',
    "--white on --red-500: 3.7 to 1, in 1 rule (e.g. .badge)",
    "--surface-brand-hover (#1d4fd8) is almost --blue-700 (#1d4ed8)",
    "16px is written out in 9 rules; --space-4 says it",
    "rgb(107, 114, 128) is written out in 7 rules; --gray-500 says it",
    "6px is written out in 5 rules; --radius-md says it",
    "5 variables write out a colour the palette has",
    '[data-theme="dark"] declares 13 of the colours and not 3 others',
    "13px is written out in 8 rules, and no variable says it",
    "10px is written out in 6 rules, and no variable says it",
    "#fafafa is written out in 4 rules, and no variable says it",
    "8 steps of the palette's scales are not used yet",
  ])
})
test("whole page: IBM Carbon, white; white and g100", () => {
  // (The page uses a few of Carbon's variables: "not used" is of that page, and hedged.)
  const unused = ["--cds-spacing-*: 5 of 7 unused", "--cds-border-subtle-*: 3 of 4 unused", "No rule uses 8 variables"]
  assert.deepEqual(titles(NEW.N2a()), ["--cds-support-warning on --cds-background: 1.6 to 1, in 1 rule (e.g. .warn)", ...unused])
  assert.deepEqual(titles(NEW.N2b()), [
    "--cds-support-warning on --cds-background: 1.6 to 1, in 1 rule (e.g. .warn)",
    ".cds--g100 declares 36 of the colours and not --cds-background-hover",
    ...unused,
  ])
})
test("whole page: a Primer-like set (uses only, themes by attribute, no root rule)", () => {
  // (Its one pair under 4.5 is --fgColor-disabled's: nothing to say.)
  assert.deepEqual(titles(NEW.N3()), [])
})
test("whole page: a legacy page with no palette", () => {
  assert.deepEqual(titles(NEW.N4()), [
    "--grey2 on --dark-grey: 2.2 to 1, in 1 rule (e.g. .foot)",
    "--white on --accent: 3.8 to 1, in 1 rule (e.g. .btn)",
    "#333, #323232, #343434 are written out, and are almost the same colour",
    "#666, #656565 are written out, and are almost the same colour",
    "#f5f5f5, #f4f4f4, #f6f6f6 are written out, and are almost the same colour",
    // (With no ramp on the page, --dark-grey is one more name, not the palette's colour the three are a slip of.)
    "--header-bg, --main-color, --text-color (#333) and --dark-grey (#343434) are almost the same colour",
    "--grey (#666) and --grey2 (#676767) are almost the same colour",
    "--link-hover (#0066cb) is a hair off --link (#0066cc)",
    "8 values are written out where a variable says them",
    "--bg writes out #ffffff, which is --white",
    "--lightgray writes out #eeeeee, which is --light-grey",
    "10 values are written out in several rules, and no variable says them",
    // (--lightgray, told two lines up to refer to --light-grey, is not told to go here.)
    "No rule uses 2 variables",
  ])
})


// ── a fourth round: systems nobody had tried (the reviewer's token sets, as he wrote them) ──────
// Shopify Polaris, Atlassian, GitHub Primer (its uses written out, and referring), Chakra 2,
// Mantine 7, Pico, and a three-tier export (references kept, and written flat).
type Probe = { sheet: Sheet; css: string; loose: LooseValue[] }
const R4 = (() => {
  const run = (_title: string, sheet: Sheet, css = "", loose: LooseValue[] = []): Probe => ({ sheet, css, loose })
  const ramp = (pre: string, vals: string[], steps?: (number|string)[]) => vals.map((v, i) => `${pre}${steps ? steps[i] : i}: ${v}`).join("; ")
  const T = [50,100,200,300,400,500,600,700,800,900]

  // ── A. Shopify Polaris (semantic only, no primitives in CSS; one scope) ──
  const POL = `--p-color-bg: #f1f1f1; --p-color-bg-inverse: #1a1a1a; --p-color-bg-surface: #ffffff; --p-color-bg-surface-hover: #f7f7f7; --p-color-bg-surface-active: #f3f3f3; --p-color-bg-surface-selected: #f1f1f1; --p-color-bg-surface-disabled: rgba(0, 0, 0, 0.05); --p-color-bg-surface-secondary: #f7f7f7; --p-color-bg-surface-secondary-hover: #f1f1f1; --p-color-bg-surface-tertiary: #f3f3f3; --p-color-bg-surface-brand: #e3e3e3; --p-color-bg-surface-success: #cdfee1; --p-color-bg-surface-critical: #fee9e8; --p-color-bg-surface-caution: #fff1e3; --p-color-bg-surface-info: #eaf4ff; --p-color-bg-fill: #ffffff; --p-color-bg-fill-hover: #fafafa; --p-color-bg-fill-active: #f7f7f7; --p-color-bg-fill-disabled: rgba(0, 0, 0, 0.05); --p-color-bg-fill-brand: #303030; --p-color-bg-fill-brand-hover: #1a1a1a; --p-color-bg-fill-brand-active: #1a1a1a; --p-color-bg-fill-brand-disabled: rgba(0, 0, 0, 0.17); --p-color-bg-fill-success: #29845a; --p-color-bg-fill-critical: #e51c00; --p-color-bg-fill-critical-hover: #c70a24; --p-color-bg-fill-caution: #ffb800; --p-color-bg-fill-info: #91d0ff; --p-color-text: #303030; --p-color-text-secondary: #616161; --p-color-text-disabled: #b5b5b5; --p-color-text-link: #005bd3; --p-color-text-link-hover: #004299; --p-color-text-brand-on-bg-fill: #ffffff; --p-color-text-brand-on-bg-fill-disabled: #ffffff; --p-color-text-success: #0c5132; --p-color-text-critical: #8e1f0b; --p-color-text-caution: #5e4200; --p-color-text-info: #003a5a; --p-color-text-critical-on-bg-fill: #fbfbfb; --p-color-text-caution-on-bg-fill: #332e00; --p-color-text-info-on-bg-fill: #002133; --p-color-text-success-on-bg-fill: #f8fffb; --p-color-text-inverse: #e3e3e3; --p-color-border: #e3e3e3; --p-color-border-hover: #cccccc; --p-color-border-disabled: #ebebeb; --p-color-border-secondary: #ebebeb; --p-color-border-focus: #005bd3; --p-color-border-critical: #8e1f0b; --p-color-icon: #4a4a4a; --p-color-icon-secondary: #8a8a8a; --p-color-icon-disabled: #cccccc; --p-color-backdrop-bg: rgba(0, 0, 0, 0.71); --p-color-input-bg-surface: #fdfdfd; --p-color-input-border: #8a8a8a; --p-color-input-border-hover: #616161;
   --p-space-0: 0rem; --p-space-025: 0.0625rem; --p-space-050: 0.125rem; --p-space-100: 0.25rem; --p-space-150: 0.375rem; --p-space-200: 0.5rem; --p-space-300: 0.75rem; --p-space-400: 1rem; --p-space-500: 1.25rem; --p-space-600: 1.5rem; --p-space-800: 2rem; --p-border-radius-0: 0rem; --p-border-radius-050: 0.125rem; --p-border-radius-100: 0.25rem; --p-border-radius-150: 0.375rem; --p-border-radius-200: 0.5rem; --p-border-radius-300: 0.75rem; --p-border-radius-full: 624.9375rem; --p-font-size-275: 0.6875rem; --p-font-size-300: 0.75rem; --p-font-size-325: 0.8125rem; --p-font-size-350: 0.875rem; --p-font-size-400: 1rem; --p-font-size-500: 1.25rem; --p-height-100: 0.25rem; --p-height-200: 0.5rem; --p-height-300: 0.75rem; --p-height-400: 1rem; --p-width-100: 0.25rem; --p-width-200: 0.5rem; --p-width-300: 0.75rem; --p-width-400: 1rem`
  const pcss = `body{color:var(--p-color-text);background-color:var(--p-color-bg)} .Polaris-Card{background-color:var(--p-color-bg-surface);color:var(--p-color-text);padding:var(--p-space-400);border-radius:var(--p-border-radius-300)} .Polaris-Text--subdued{color:var(--p-color-text-secondary);background-color:var(--p-color-bg-surface-secondary)} .Polaris-Button--primary{background-color:var(--p-color-bg-fill-brand);color:var(--p-color-text-brand-on-bg-fill)} .Polaris-Button--primary:hover{background-color:var(--p-color-bg-fill-brand-hover)} .Polaris-Button--primary:active{background-color:var(--p-color-bg-fill-brand-active)} .Polaris-Button--primary.Polaris-Button--disabled{background-color:var(--p-color-bg-fill-brand-disabled);color:var(--p-color-text-brand-on-bg-fill-disabled)} .Polaris-Button{background-color:var(--p-color-bg-fill);color:var(--p-color-text)} .Polaris-Button:hover{background-color:var(--p-color-bg-fill-hover)} .Polaris-Button:active{background-color:var(--p-color-bg-fill-active)} .Polaris-Button--critical{background-color:var(--p-color-bg-fill-critical);color:var(--p-color-text-critical-on-bg-fill)} .Polaris-Badge--success{background-color:var(--p-color-bg-fill-success);color:var(--p-color-text-success-on-bg-fill)} .Polaris-Badge--attention{background-color:var(--p-color-bg-fill-caution);color:var(--p-color-text-caution-on-bg-fill)} .Polaris-Badge--info{background-color:var(--p-color-bg-fill-info);color:var(--p-color-text-info-on-bg-fill)} .Polaris-Banner--critical{background-color:var(--p-color-bg-surface-critical);color:var(--p-color-text-critical)} .Polaris-Banner--success{background-color:var(--p-color-bg-surface-success);color:var(--p-color-text-success)} .Polaris-Banner--warning{background-color:var(--p-color-bg-surface-caution);color:var(--p-color-text-caution)} .Polaris-Banner--info{background-color:var(--p-color-bg-surface-info);color:var(--p-color-text-info)} .Polaris-Link{color:var(--p-color-text-link)} .Polaris-Link:hover{color:var(--p-color-text-link-hover)} .Polaris-TextField__Input{background-color:var(--p-color-input-bg-surface);border-color:var(--p-color-input-border);color:var(--p-color-text)} .Polaris-TextField__Input:hover{border-color:var(--p-color-input-border-hover)} .Polaris-TextField--disabled .Polaris-TextField__Input{background-color:var(--p-color-bg-surface-disabled);color:var(--p-color-text-disabled);border-color:var(--p-color-border-disabled)} .Polaris-Divider{border-color:var(--p-color-border)} .Polaris-Icon{fill:var(--p-color-icon)} .Polaris-Icon--subdued{fill:var(--p-color-icon-secondary)} .Polaris-Row:hover{background-color:var(--p-color-bg-surface-hover)} .Polaris-Row--selected{background-color:var(--p-color-bg-surface-selected)} .Polaris-Backdrop{background-color:var(--p-color-backdrop-bg)} :focus-visible{outline-color:var(--p-color-border-focus)} .Polaris-Tooltip{background-color:var(--p-color-bg-inverse);color:var(--p-color-text-inverse)} .s{gap:var(--p-space-200);margin:var(--p-space-100) var(--p-space-300);font-size:var(--p-font-size-325);border-radius:var(--p-border-radius-200)} .t{font-size:var(--p-font-size-350);padding:var(--p-space-150) var(--p-space-600)} .ph{color:var(--p-color-icon-secondary);background-color:var(--p-color-bg-surface)}`
  const A = run("A. Polaris", [{scope:":root",decls:POL}], pcss, [
   {kind:"colour",value:"#e3e3e3",rules:6,where:[".app-divider",".sidebar"],tokens:["--p-color-border","--p-color-bg-surface-brand","--p-color-text-inverse"]},
   {kind:"space",value:"16px",rules:12,where:[".page",".stack"],tokens:["--p-space-400"]},
   {kind:"colour",value:"#6d7175",rules:5,where:[".legacy-subdued"],tokens:[]},
   {kind:"radius",value:"8px",rules:4,where:[".thumb"],tokens:["--p-border-radius-200"]}])

  // ── B. Atlassian (semantic only, attribute theme scopes, no plain :root) ──
  const AL = `--ds-text: #172B4D; --ds-text-subtle: #44546F; --ds-text-subtlest: #626F86; --ds-text-disabled: #091E424F; --ds-text-inverse: #FFFFFF; --ds-text-brand: #0C66E4; --ds-text-selected: #0C66E4; --ds-text-danger: #AE2A19; --ds-text-warning: #A54800; --ds-text-success: #216E4E; --ds-text-accent-blue: #0055CC; --ds-text-accent-red: #AE2A19; --ds-text-accent-gray: #44546F; --ds-link: #0C66E4; --ds-link-pressed: #0055CC; --ds-icon: #44546F; --ds-icon-subtle: #626F86; --ds-icon-brand: #0C66E4; --ds-icon-accent-blue: #1D7AFC; --ds-icon-accent-gray: #758195; --ds-border: #091E4224; --ds-border-bold: #758195; --ds-border-focused: #388BFF; --ds-border-input: #8590A2; --ds-border-accent-blue: #1D7AFC; --ds-border-accent-gray: #758195; --ds-background-accent-blue-subtlest: #E9F2FF; --ds-background-accent-blue-subtle: #579DFF; --ds-background-accent-gray-subtlest: #F1F2F4; --ds-background-brand-bold: #0C66E4; --ds-background-brand-bold-hovered: #0055CC; --ds-background-brand-bold-pressed: #09326C; --ds-background-neutral: #091E420F; --ds-background-neutral-hovered: #091E4224; --ds-background-neutral-bold: #44546F; --ds-background-danger: #FFECEB; --ds-background-danger-bold: #C9372C; --ds-background-warning: #FFF7D6; --ds-background-warning-bold: #F5CD47; --ds-background-success: #DCFFF1; --ds-background-success-bold: #1F845A; --ds-background-input: #FFFFFF; --ds-background-disabled: #091E4208; --ds-surface: #FFFFFF; --ds-surface-overlay: #FFFFFF; --ds-surface-raised: #FFFFFF; --ds-surface-sunken: #F7F8F9; --ds-blanket: #091E427D; --ds-skeleton: #091E420F; --ds-text-warning-inverse: #172B4D; --ds-chart-categorical-1: #2898BD; --ds-chart-categorical-2: #5E4DB2; --ds-chart-categorical-3: #E56910; --ds-chart-categorical-4: #943D73; --ds-elevation-surface-current: #FFFFFF`
  const AD = `--ds-text: #B6C2CF; --ds-text-subtle: #9FADBC; --ds-text-subtlest: #8C9BAB; --ds-text-disabled: #BFDBF847; --ds-text-inverse: #1D2125; --ds-text-brand: #579DFF; --ds-text-selected: #579DFF; --ds-text-danger: #FD9891; --ds-text-warning: #F5CD47; --ds-text-success: #7EE2B8; --ds-text-accent-blue: #85B8FF; --ds-text-accent-red: #FD9891; --ds-text-accent-gray: #9FADBC; --ds-link: #579DFF; --ds-link-pressed: #85B8FF; --ds-icon: #9FADBC; --ds-icon-subtle: #8C9BAB; --ds-icon-brand: #579DFF; --ds-icon-accent-blue: #388BFF; --ds-icon-accent-gray: #738496; --ds-border: #A6C5E229; --ds-border-bold: #738496; --ds-border-focused: #85B8FF; --ds-border-input: #738496; --ds-border-accent-blue: #388BFF; --ds-border-accent-gray: #738496; --ds-background-accent-blue-subtlest: #1C2B41; --ds-background-accent-blue-subtle: #0055CC; --ds-background-accent-gray-subtlest: #2C333A; --ds-background-brand-bold: #579DFF; --ds-background-brand-bold-hovered: #85B8FF; --ds-background-brand-bold-pressed: #CCE0FF; --ds-background-neutral: #A1BDD914; --ds-background-neutral-hovered: #A6C5E229; --ds-background-neutral-bold: #9FADBC; --ds-background-danger: #42221F; --ds-background-danger-bold: #F87168; --ds-background-warning: #332E1B; --ds-background-warning-bold: #F5CD47; --ds-background-success: #1C3329; --ds-background-success-bold: #4BCE97; --ds-background-input: #22272B; --ds-background-disabled: #BCD6F00A; --ds-surface: #1D2125; --ds-surface-overlay: #282E33; --ds-surface-raised: #22272B; --ds-surface-sunken: #161A1D; --ds-blanket: #10121499; --ds-skeleton: #A1BDD914; --ds-text-warning-inverse: #1D2125; --ds-chart-categorical-1: #2898BD; --ds-chart-categorical-2: #8270DB; --ds-chart-categorical-3: #E56910; --ds-chart-categorical-4: #943D73`
  const ASP = `--ds-space-0: 0rem; --ds-space-025: 0.125rem; --ds-space-050: 0.25rem; --ds-space-075: 0.375rem; --ds-space-100: 0.5rem; --ds-space-150: 0.75rem; --ds-space-200: 1rem; --ds-space-300: 1.5rem; --ds-space-400: 2rem; --ds-border-radius-100: 0.25rem; --ds-border-radius-200: 0.5rem; --ds-border-radius-300: 0.75rem`
  const acss = `body{color:var(--ds-text);background-color:var(--ds-surface)} .sub{color:var(--ds-text-subtle);background-color:var(--ds-surface-sunken)} .subtlest{color:var(--ds-text-subtlest);background-color:var(--ds-surface-sunken)} .btn-primary{background-color:var(--ds-background-brand-bold);color:var(--ds-text-inverse)} .btn-primary:hover{background-color:var(--ds-background-brand-bold-hovered)} .btn-primary:active{background-color:var(--ds-background-brand-bold-pressed)} .btn{background-color:var(--ds-background-neutral);color:var(--ds-text)} .btn:hover{background-color:var(--ds-background-neutral-hovered)} .btn[disabled]{background-color:var(--ds-background-disabled);color:var(--ds-text-disabled)} a{color:var(--ds-link)} a:active{color:var(--ds-link-pressed)} .lozenge-blue{color:var(--ds-text-accent-blue);background-color:var(--ds-background-accent-blue-subtlest)} .lozenge-gray{color:var(--ds-text-accent-gray);background-color:var(--ds-background-accent-gray-subtlest)} .danger{color:var(--ds-text-danger);background-color:var(--ds-background-danger)} .dangerbold{color:var(--ds-text-inverse);background-color:var(--ds-background-danger-bold)} .warn{color:var(--ds-text-warning);background-color:var(--ds-background-warning)} .warnbold{color:var(--ds-text-warning-inverse);background-color:var(--ds-background-warning-bold)} .ok{color:var(--ds-text-success);background-color:var(--ds-background-success)} .okbold{color:var(--ds-text-inverse);background-color:var(--ds-background-success-bold)} input{background-color:var(--ds-background-input);border-color:var(--ds-border-input);color:var(--ds-text)} :focus{outline-color:var(--ds-border-focused)} hr{border-color:var(--ds-border)} .i{fill:var(--ds-icon)} .ib{fill:var(--ds-icon-brand)} .is{fill:var(--ds-icon-subtle)} .modal{background-color:var(--ds-surface-overlay)} .card{background-color:var(--ds-surface-raised);padding:var(--ds-space-200);border-radius:var(--ds-border-radius-100)} .blanket{background-color:var(--ds-blanket)} .sk{background-color:var(--ds-skeleton)} .sel{color:var(--ds-text-selected)} .brand{color:var(--ds-text-brand)} .tag{background-color:var(--ds-background-accent-blue-subtle);border-color:var(--ds-border-accent-blue)} .c1{fill:var(--ds-chart-categorical-1)} .c2{fill:var(--ds-chart-categorical-2)} .g{gap:var(--ds-space-100) var(--ds-space-050);margin:var(--ds-space-300)} .bb{border-color:var(--ds-border-bold)} .nb{background-color:var(--ds-background-neutral-bold);color:var(--ds-text-inverse)}`
  const LS = 'html[data-color-mode="light"][data-theme~="light:light"]', DS = 'html[data-color-mode="dark"][data-theme~="dark:dark"]'
  const B = run("B. Atlassian (light + dark attribute themes)", [{scope:LS,live:true,decls:AL},{scope:DS,live:false,decls:AD},{scope:'html[data-theme~="spacing:spacing"]',live:true,decls:ASP}], acss)

  // ── C. Primer: primitives + functional ──
  const N = ["#ffffff","#f6f8fa","#eff2f5","#e6eaef","#e0e6eb","#dae0e7","#d1d9e0","#c8d1da","#818b98","#59636e","#454c54","#393f46","#25292e","#1f2328"]
  const BLU = ["#ddf4ff","#b6e3ff","#80ccff","#54aeff","#218bff","#0969da","#0550ae","#033d8b","#0a3069","#002155"]
  const GRN = ["#dafbe1","#aceebb","#6fdd8b","#4ac26b","#2da44e","#1a7f37","#116329","#044f1e","#003d16","#002d11"]
  const RED = ["#ffebe9","#ffcecb","#ffaba8","#ff8182","#fa4549","#cf222e","#a40e26","#82071e","#660018","#4c0014"]
  const YEL = ["#fff8c5","#fae17d","#eac54f","#d4a72c","#bf8700","#9a6700","#7d4e00","#633c01","#4d2d00","#3b2300"]
  const PB = [ramp("--base-color-neutral-",N),ramp("--base-color-blue-",BLU),ramp("--base-color-green-",GRN),ramp("--base-color-red-",RED),ramp("--base-color-yellow-",YEL)].join("; ")
  // as primer/primitives ships it: functional written as literals per theme
  const PFL = `--fgColor-default: #1f2328; --fgColor-muted: #59636e; --fgColor-onEmphasis: #ffffff; --fgColor-onInverse: #ffffff; --fgColor-white: #ffffff; --fgColor-black: #1f2328; --fgColor-disabled: #818b98; --fgColor-link: #0969da; --fgColor-accent: #0969da; --fgColor-success: #1a7f37; --fgColor-attention: #9a6700; --fgColor-danger: #d1242f; --bgColor-default: #ffffff; --bgColor-muted: #f6f8fa; --bgColor-inset: #f6f8fa; --bgColor-emphasis: #25292e; --bgColor-inverse: #25292e; --bgColor-white: #ffffff; --bgColor-black: #1f2328; --bgColor-disabled: #eff2f5; --bgColor-accent-muted: #ddf4ff; --bgColor-accent-emphasis: #0969da; --bgColor-success-muted: #dafbe1; --bgColor-success-emphasis: #1f883d; --bgColor-attention-muted: #fff8c5; --bgColor-attention-emphasis: #9a6700; --bgColor-danger-muted: #ffebe9; --bgColor-danger-emphasis: #cf222e; --borderColor-default: #d1d9e0; --borderColor-muted: #d1d9e0b3; --borderColor-emphasis: #818b98; --borderColor-accent-emphasis: #0969da; --borderColor-danger-emphasis: #cf222e; --button-primary-fgColor-rest: #ffffff; --button-primary-bgColor-rest: #1f883d; --button-primary-bgColor-hover: #1c8139; --button-default-bgColor-rest: #f6f8fa; --button-default-bgColor-hover: #eff2f5; --control-borderColor-rest: #d1d9e0; --focus-outlineColor: #0969da; --overlay-backdrop-bgColor: #c8d1da66; --shadow-resting-small: 0 1px 1px 0 #1f23280a`
  const PFD = `--fgColor-default: #f0f6fc; --fgColor-muted: #9198a1; --fgColor-onEmphasis: #ffffff; --fgColor-onInverse: #010409; --fgColor-white: #ffffff; --fgColor-black: #010409; --fgColor-disabled: #656c7699; --fgColor-link: #4493f8; --fgColor-accent: #4493f8; --fgColor-success: #3fb950; --fgColor-attention: #d29922; --fgColor-danger: #f85149; --bgColor-default: #0d1117; --bgColor-muted: #151b23; --bgColor-inset: #010409; --bgColor-emphasis: #3d444d; --bgColor-inverse: #ffffff; --bgColor-white: #ffffff; --bgColor-black: #010409; --bgColor-disabled: #212830; --bgColor-accent-muted: #388bfd1a; --bgColor-accent-emphasis: #1f6feb; --bgColor-success-muted: #2ea04326; --bgColor-success-emphasis: #238636; --bgColor-attention-muted: #bb800926; --bgColor-attention-emphasis: #9e6a03; --bgColor-danger-muted: #f851491a; --bgColor-danger-emphasis: #da3633; --borderColor-default: #3d444d; --borderColor-muted: #3d444db3; --borderColor-emphasis: #656c76; --borderColor-accent-emphasis: #1f6feb; --borderColor-danger-emphasis: #da3633; --button-primary-fgColor-rest: #ffffff; --button-primary-bgColor-rest: #238636; --button-primary-bgColor-hover: #29903b; --button-default-bgColor-rest: #212830; --button-default-bgColor-hover: #262c36; --control-borderColor-rest: #3d444d; --focus-outlineColor: #1f6feb; --overlay-backdrop-bgColor: #21283066`
  const PSZ = `--base-size-2: 0.125rem; --base-size-4: 0.25rem; --base-size-6: 0.375rem; --base-size-8: 0.5rem; --base-size-12: 0.75rem; --base-size-16: 1rem; --base-size-20: 1.25rem; --base-size-24: 1.5rem; --base-size-32: 2rem; --borderRadius-small: 0.1875rem; --borderRadius-medium: 0.375rem; --borderRadius-large: 0.75rem; --stack-gap-condensed: 0.5rem; --stack-gap-normal: 1rem; --stack-gap-spacious: 1.5rem; --control-medium-paddingInline-normal: 0.75rem; --text-body-size-medium: 0.875rem; --text-body-size-small: 0.75rem; --text-title-size-medium: 1.25rem`
  const prcss = `body{color:var(--fgColor-default);background-color:var(--bgColor-default)} .color-fg-muted{color:var(--fgColor-muted)} .Box--muted{color:var(--fgColor-muted);background-color:var(--bgColor-muted)} .Label--accent{color:var(--fgColor-accent);background-color:var(--bgColor-accent-muted)} .Label--success{color:var(--fgColor-success);background-color:var(--bgColor-success-muted)} .Label--attention{color:var(--fgColor-attention);background-color:var(--bgColor-attention-muted)} .Label--danger{color:var(--fgColor-danger);background-color:var(--bgColor-danger-muted)} .btn-primary{color:var(--button-primary-fgColor-rest);background-color:var(--button-primary-bgColor-rest)} .btn-primary:hover{background-color:var(--button-primary-bgColor-hover)} .State--closed{color:var(--fgColor-onEmphasis);background-color:var(--bgColor-danger-emphasis)} .State--open{color:var(--fgColor-onEmphasis);background-color:var(--bgColor-success-emphasis)} .btn{background-color:var(--button-default-bgColor-rest);border-color:var(--control-borderColor-rest);padding:var(--base-size-4) var(--base-size-16);border-radius:var(--borderRadius-medium);color:var(--fgColor-default)} .btn:hover{background-color:var(--button-default-bgColor-hover)} .btn:disabled{color:var(--fgColor-disabled);background-color:var(--bgColor-disabled)} .well{background-color:var(--bgColor-inset);border-color:var(--borderColor-muted)} a{color:var(--fgColor-link)} .em{background-color:var(--bgColor-emphasis);color:var(--fgColor-onEmphasis)} .ae{background-color:var(--bgColor-accent-emphasis);color:var(--fgColor-onEmphasis);border-color:var(--borderColor-accent-emphasis)} .att{background-color:var(--bgColor-attention-emphasis);color:var(--fgColor-onEmphasis)} .tip{background-color:var(--bgColor-inverse);color:var(--fgColor-onInverse)} :focus{outline-color:var(--focus-outlineColor)} hr{border-color:var(--borderColor-default)} .bd{border-color:var(--borderColor-emphasis)} .de{border-color:var(--borderColor-danger-emphasis)} .ov{background-color:var(--overlay-backdrop-bgColor)} .st{gap:var(--stack-gap-normal);font-size:var(--text-body-size-medium);padding:var(--base-size-8) var(--control-medium-paddingInline-normal)} .sm{font-size:var(--text-body-size-small);gap:var(--stack-gap-condensed);border-radius:var(--borderRadius-small)} .logo{color:var(--fgColor-white);background-color:var(--bgColor-black)}`
  const PLs = '[data-color-mode="light"][data-light-theme="light"], [data-color-mode="auto"][data-light-theme="light"]', PDs = '[data-color-mode="dark"][data-dark-theme="dark"], [data-color-mode="auto"][data-light-theme="dark"]'
  const C1 = run("C1. Primer primitives + functional (functional written as literals, as shipped)", [{scope:":root",decls:PB+"; "+PSZ},{scope:PLs,live:true,decls:PFL},{scope:PDs,live:false,decls:PFD}], prcss, [
   {kind:"colour",value:"#59636e",rules:9,where:[".note",".meta"],tokens:["--base-color-neutral-9","--fgColor-muted"]},
   {kind:"colour",value:"#0969da",rules:4,where:[".more"],tokens:["--base-color-blue-5","--fgColor-link","--fgColor-accent","--bgColor-accent-emphasis","--borderColor-accent-emphasis","--focus-outlineColor"]},
   {kind:"space",value:"8px",rules:14,where:[".d-flex"],tokens:["--base-size-8","--stack-gap-condensed"]},
   {kind:"colour",value:"#57606a",rules:3,where:[".old"],tokens:[]}])
  // the same, functional referring to the primitives
  const al = (s: string) => { const m = new Map<string,string>(); for (const [pre, vs] of [["neutral",N],["blue",BLU],["green",GRN],["red",RED],["yellow",YEL]] as const) vs.forEach((v,i)=>{ if(!m.has(v)) m.set(v,`var(--base-color-${pre}-${i})`) }); return s.replace(/#[0-9a-f]{6}\b(?![0-9a-f])/g, (h) => m.get(h) ?? h) }
  const C2 = run("C2. Primer, light functional referring to primitives", [{scope:":root",decls:PB+"; "+PSZ},{scope:PLs,live:true,decls:al(PFL)}], prcss)

  // ── D. Chakra v2 ──
  const CG = ["#F7FAFC","#EDF2F7","#E2E8F0","#CBD5E0","#A0AEC0","#718096","#4A5568","#2D3748","#1A202C","#171923"]
  const CB = ["#ebf8ff","#bee3f8","#90cdf4","#63b3ed","#4299e1","#3182ce","#2b6cb0","#2c5282","#2a4365","#1A365D"]
  const CR = ["#FFF5F5","#FED7D7","#FEB2B2","#FC8181","#F56565","#E53E3E","#C53030","#9B2C2C","#822727","#63171B"]
  const CT = ["#E6FFFA","#B2F5EA","#81E6D9","#4FD1C5","#38B2AC","#319795","#2C7A7B","#285E61","#234E52","#1D4044"]
  const WA = [0.04,0.06,0.08,0.16,0.24,0.36,0.48,0.64,0.80,0.92]
  const NUMS = [1,2,3,4,5,6,7,8,9,10,12,14,16,20,24,32]
  const CH = [ramp("--chakra-colors-gray-",CG,T),ramp("--chakra-colors-blue-",CB,T),ramp("--chakra-colors-red-",CR,T),ramp("--chakra-colors-teal-",CT,T),ramp("--chakra-colors-whiteAlpha-",WA.map(a=>`rgba(255, 255, 255, ${a})`),T),ramp("--chakra-colors-blackAlpha-",WA.map(a=>`rgba(0, 0, 0, ${a})`),T),
   `--chakra-colors-transparent: transparent; --chakra-colors-current: currentColor; --chakra-colors-black: #000000; --chakra-colors-white: #FFFFFF`,
   ramp("--chakra-space-",NUMS.map(n=>`${n*0.25}rem`),NUMS), `--chakra-space-px: 1px; --chakra-space-0-5: 0.125rem; --chakra-space-1-5: 0.375rem; --chakra-space-2-5: 0.625rem; --chakra-space-3-5: 0.875rem`,
   ramp("--chakra-sizes-",NUMS.map(n=>`${n*0.25}rem`),NUMS), `--chakra-sizes-px: 1px; --chakra-sizes-0-5: 0.125rem; --chakra-sizes-1-5: 0.375rem; --chakra-sizes-full: 100%; --chakra-sizes-xs: 20rem; --chakra-sizes-sm: 24rem; --chakra-sizes-md: 28rem; --chakra-sizes-container-sm: 640px; --chakra-sizes-container-md: 768px`,
   `--chakra-radii-none: 0; --chakra-radii-sm: 0.125rem; --chakra-radii-base: 0.25rem; --chakra-radii-md: 0.375rem; --chakra-radii-lg: 0.5rem; --chakra-radii-full: 9999px; --chakra-fontSizes-xs: 0.75rem; --chakra-fontSizes-sm: 0.875rem; --chakra-fontSizes-md: 1rem; --chakra-fontSizes-lg: 1.125rem; --chakra-fontSizes-xl: 1.25rem; --chakra-fontSizes-2xl: 1.5rem; --chakra-fontSizes-3xl: 1.875rem; --chakra-zIndices-modal: 1400; --chakra-ring-color: rgba(66, 153, 225, 0.6)`].join("; ")
  const CSL = `--chakra-colors-chakra-body-text: var(--chakra-colors-gray-800); --chakra-colors-chakra-body-bg: var(--chakra-colors-white); --chakra-colors-chakra-border-color: var(--chakra-colors-gray-200); --chakra-colors-chakra-inverse-text: var(--chakra-colors-white); --chakra-colors-chakra-subtle-bg: var(--chakra-colors-gray-100); --chakra-colors-chakra-subtle-text: var(--chakra-colors-gray-600); --chakra-colors-chakra-placeholder-color: var(--chakra-colors-gray-500); --chakra-colors-brand-primary: #3182ce; --chakra-colors-brand-surface: #F7FAFD`
  const CSD = `--chakra-colors-chakra-body-text: var(--chakra-colors-whiteAlpha-900); --chakra-colors-chakra-body-bg: var(--chakra-colors-gray-800); --chakra-colors-chakra-border-color: var(--chakra-colors-whiteAlpha-300); --chakra-colors-chakra-inverse-text: var(--chakra-colors-gray-800); --chakra-colors-chakra-subtle-bg: var(--chakra-colors-gray-700); --chakra-colors-chakra-subtle-text: var(--chakra-colors-gray-400); --chakra-colors-chakra-placeholder-color: var(--chakra-colors-whiteAlpha-400)`
  const chcss = `body{color:var(--chakra-colors-chakra-body-text);background:var(--chakra-colors-chakra-body-bg)} *{border-color:var(--chakra-colors-chakra-border-color)} ::placeholder{color:var(--chakra-colors-chakra-placeholder-color)} .css-1{background:var(--chakra-colors-blue-500);color:var(--chakra-colors-white);padding:var(--chakra-space-4);border-radius:var(--chakra-radii-md);font-size:var(--chakra-fontSizes-md)} .css-1:hover{background:var(--chakra-colors-blue-600)} .css-2{color:var(--chakra-colors-gray-500);background:var(--chakra-colors-gray-50);font-size:var(--chakra-fontSizes-sm)} .css-3{background:var(--chakra-colors-red-500);color:var(--chakra-colors-white);width:var(--chakra-sizes-10);height:var(--chakra-sizes-10)} .css-4{color:var(--chakra-colors-teal-500);background:var(--chakra-colors-white)} .css-5{background:var(--chakra-colors-gray-100);gap:var(--chakra-space-2);margin:var(--chakra-space-6)} .css-6{background:var(--chakra-colors-blackAlpha-600)} .css-7{box-shadow:0 0 0 3px var(--chakra-ring-color);max-width:var(--chakra-sizes-container-md)} .css-8{color:var(--chakra-colors-brand-primary);background:var(--chakra-colors-brand-surface)} .css-9{color:var(--chakra-colors-chakra-subtle-text);background:var(--chakra-colors-chakra-subtle-bg);border-radius:var(--chakra-radii-lg)} .css-10{color:var(--chakra-colors-gray-700);z-index:var(--chakra-zIndices-modal);font-size:var(--chakra-fontSizes-2xl)}`
  const D = run("D. Chakra v2", [{scope:":host, :root, [data-theme]",decls:CH},{scope:".chakra-ui-light :host:not([data-theme]), .chakra-ui-light :root:not([data-theme]), .chakra-ui-light [data-theme]:not([data-theme]), [data-theme=light] :host:not([data-theme]), [data-theme=light] :root:not([data-theme]), [data-theme=light] [data-theme]:not([data-theme]), :host[data-theme=light], :root[data-theme=light], [data-theme][data-theme=light]",live:true,decls:CSL},{scope:".chakra-ui-dark :host:not([data-theme]), .chakra-ui-dark :root:not([data-theme]), .chakra-ui-dark [data-theme]:not([data-theme]), [data-theme=dark] :host:not([data-theme]), [data-theme=dark] :root:not([data-theme]), [data-theme=dark] [data-theme]:not([data-theme]), :host[data-theme=dark], :root[data-theme=dark], [data-theme][data-theme=dark]",live:false,decls:CSD}], chcss)

  // ── E. Mantine v7 ──
  const MG = ["#f8f9fa","#f1f3f5","#e9ecef","#dee2e6","#ced4da","#adb5bd","#868e96","#495057","#343a40","#212529"]
  const MB = ["#e7f5ff","#d0ebff","#a5d8ff","#74c0fc","#4dabf7","#339af0","#228be6","#1c7ed6","#1971c2","#1864ab"]
  const MR = ["#fff5f5","#ffe3e3","#ffc9c9","#ffa8a8","#ff8787","#ff6b6b","#fa5252","#f03e3e","#e03131","#c92a2a"]
  const MD = ["#C9C9C9","#b8b8b8","#828282","#696969","#424242","#3b3b3b","#2e2e2e","#242424","#1f1f1f","#141414"]
  const MRoot = [ramp("--mantine-color-gray-",MG),ramp("--mantine-color-blue-",MB),ramp("--mantine-color-red-",MR),ramp("--mantine-color-dark-",MD),`--mantine-color-white: #fff; --mantine-color-black: #000; --mantine-primary-color-filled: var(--mantine-color-blue-filled); --mantine-primary-color-filled-hover: var(--mantine-color-blue-filled-hover); --mantine-primary-color-light: var(--mantine-color-blue-light); --mantine-primary-color-light-hover: var(--mantine-color-blue-light-hover); --mantine-primary-color-light-color: var(--mantine-color-blue-light-color)`,
   [0,1,2,3,4,5,6,7,8,9].map(i=>`--mantine-primary-color-${i}: var(--mantine-color-blue-${i})`).join("; "),
   `--mantine-spacing-xs: 0.625rem; --mantine-spacing-sm: 0.75rem; --mantine-spacing-md: 1rem; --mantine-spacing-lg: 1.25rem; --mantine-spacing-xl: 2rem; --mantine-radius-xs: 0.125rem; --mantine-radius-sm: 0.25rem; --mantine-radius-md: 0.5rem; --mantine-radius-default: 0.25rem; --mantine-font-size-xs: 0.75rem; --mantine-font-size-sm: 0.875rem; --mantine-font-size-md: 1rem; --mantine-font-size-lg: 1.125rem; --mantine-h1-font-size: 2.125rem; --mantine-h2-font-size: 1.625rem; --mantine-scale: 1`].join("; ")
  const ML = `--mantine-color-scheme: light; --mantine-color-bright: var(--mantine-color-black); --mantine-color-text: #000; --mantine-color-body: #fff; --mantine-color-error: var(--mantine-color-red-6); --mantine-color-placeholder: var(--mantine-color-gray-5); --mantine-color-anchor: var(--mantine-color-blue-6); --mantine-color-default: var(--mantine-color-white); --mantine-color-default-hover: var(--mantine-color-gray-0); --mantine-color-default-color: var(--mantine-color-black); --mantine-color-default-border: var(--mantine-color-gray-4); --mantine-color-dimmed: var(--mantine-color-gray-6); --mantine-color-disabled: var(--mantine-color-gray-2); --mantine-color-disabled-color: var(--mantine-color-gray-5); --mantine-color-blue-text: var(--mantine-color-blue-filled); --mantine-color-blue-filled: var(--mantine-color-blue-6); --mantine-color-blue-filled-hover: var(--mantine-color-blue-7); --mantine-color-blue-light: rgba(34, 139, 230, 0.1); --mantine-color-blue-light-hover: rgba(34, 139, 230, 0.12); --mantine-color-blue-light-color: var(--mantine-color-blue-6); --mantine-color-blue-outline: var(--mantine-color-blue-6); --mantine-color-red-text: var(--mantine-color-red-filled); --mantine-color-red-filled: var(--mantine-color-red-6); --mantine-color-red-filled-hover: var(--mantine-color-red-7); --mantine-color-red-light: rgba(250, 82, 82, 0.1); --mantine-color-red-light-color: var(--mantine-color-red-6); --mantine-color-gray-filled: var(--mantine-color-gray-6); --mantine-color-gray-light: rgba(134, 142, 150, 0.1); --mantine-color-gray-light-color: var(--mantine-color-gray-6); --mantine-color-dark-filled: var(--mantine-color-dark-6)`
  const MDk = `--mantine-color-scheme: dark; --mantine-color-bright: var(--mantine-color-white); --mantine-color-text: var(--mantine-color-dark-0); --mantine-color-body: var(--mantine-color-dark-7); --mantine-color-error: var(--mantine-color-red-8); --mantine-color-placeholder: var(--mantine-color-dark-3); --mantine-color-anchor: var(--mantine-color-blue-4); --mantine-color-default: var(--mantine-color-dark-6); --mantine-color-default-hover: var(--mantine-color-dark-5); --mantine-color-default-color: var(--mantine-color-white); --mantine-color-default-border: var(--mantine-color-dark-4); --mantine-color-dimmed: var(--mantine-color-dark-2); --mantine-color-disabled: var(--mantine-color-dark-6); --mantine-color-disabled-color: var(--mantine-color-dark-3); --mantine-color-blue-text: var(--mantine-color-blue-4); --mantine-color-blue-filled: var(--mantine-color-blue-8); --mantine-color-blue-filled-hover: var(--mantine-color-blue-9); --mantine-color-blue-light: rgba(34, 139, 230, 0.15); --mantine-color-blue-light-hover: rgba(34, 139, 230, 0.2); --mantine-color-blue-light-color: var(--mantine-color-blue-3); --mantine-color-blue-outline: var(--mantine-color-blue-4); --mantine-color-red-text: var(--mantine-color-red-4); --mantine-color-red-filled: var(--mantine-color-red-8); --mantine-color-red-filled-hover: var(--mantine-color-red-9); --mantine-color-red-light: rgba(250, 82, 82, 0.15); --mantine-color-red-light-color: var(--mantine-color-red-3); --mantine-color-gray-filled: var(--mantine-color-gray-8); --mantine-color-gray-light: rgba(134, 142, 150, 0.15); --mantine-color-gray-light-color: var(--mantine-color-gray-3); --mantine-color-dark-filled: var(--mantine-color-dark-8)`
  const mcss = `body{color:var(--mantine-color-text);background-color:var(--mantine-color-body);font-size:var(--mantine-font-size-md)} .m-btn{background:var(--mantine-primary-color-filled);color:var(--mantine-color-white);padding:var(--mantine-spacing-md);border-radius:var(--mantine-radius-default)} .m-btn:hover{background:var(--mantine-primary-color-filled-hover)} .m-btn[data-variant=light]{background:var(--mantine-primary-color-light);color:var(--mantine-primary-color-light-color)} .m-btn[data-variant=light]:hover{background:var(--mantine-primary-color-light-hover)} .m-btn[data-variant=default]{background:var(--mantine-color-default);color:var(--mantine-color-default-color);border-color:var(--mantine-color-default-border)} .m-btn[data-variant=default]:hover{background:var(--mantine-color-default-hover)} .m-btn:disabled{background:var(--mantine-color-disabled);color:var(--mantine-color-disabled-color)} .m-dim{color:var(--mantine-color-dimmed);background:var(--mantine-color-body);font-size:var(--mantine-font-size-sm)} .m-err{color:var(--mantine-color-error);background:var(--mantine-color-body)} a{color:var(--mantine-color-anchor)} ::placeholder{color:var(--mantine-color-placeholder)} .m-badge-red{background:var(--mantine-color-red-filled);color:var(--mantine-color-white)} .m-badge-red-l{background:var(--mantine-color-red-light);color:var(--mantine-color-red-light-color)} .m-t{color:var(--mantine-color-blue-text)} .m-o{border-color:var(--mantine-color-blue-outline)} .m-g{background:var(--mantine-color-gray-1);gap:var(--mantine-spacing-xs) var(--mantine-spacing-sm);border-radius:var(--mantine-radius-md)} .m-g2{border-color:var(--mantine-color-gray-3);color:var(--mantine-color-gray-7);background:var(--mantine-color-gray-0)} h1{font-size:var(--mantine-h1-font-size);color:var(--mantine-color-bright)} .app-hero{background:var(--mantine-color-blue-6);color:var(--mantine-color-white);margin:var(--mantine-spacing-xl)} .app-pill{background:var(--mantine-primary-color-0);color:var(--mantine-primary-color-9)}`
  const E = run("E. Mantine v7", [{scope:":root",decls:MRoot},{scope:':root[data-mantine-color-scheme="light"]',live:true,decls:ML},{scope:':root[data-mantine-color-scheme="dark"]',live:false,decls:MDk}], mcss, [
   {kind:"colour",value:"#228be6",rules:5,where:[".app-link",".app-icon"],tokens:["--mantine-color-blue-6"]},
   {kind:"space",value:"16px",rules:8,where:[".app-card"],tokens:["--mantine-spacing-md"]},
   {kind:"radius",value:"4px",rules:6,where:[".app-chip"],tokens:["--mantine-radius-sm","--mantine-radius-default"]}])

  // ── F. Pico (classless) ──
  const PIL = `--pico-background-color: #fff; --pico-color: #373c44; --pico-text-selection-color: rgba(2, 154, 232, 0.25); --pico-muted-color: #646b79; --pico-muted-border-color: #e7eaf0; --pico-primary: #0172ad; --pico-primary-background: #0172ad; --pico-primary-border: var(--pico-primary-background); --pico-primary-underline: rgba(1, 114, 173, 0.5); --pico-primary-hover: #015887; --pico-primary-hover-background: #02659a; --pico-primary-hover-border: var(--pico-primary-hover-background); --pico-primary-focus: rgba(2, 154, 232, 0.5); --pico-primary-inverse: #fff; --pico-secondary: #5d6b89; --pico-secondary-background: #525f7a; --pico-secondary-border: var(--pico-secondary-background); --pico-secondary-hover: #48536b; --pico-secondary-hover-background: #48536b; --pico-secondary-inverse: #fff; --pico-contrast: #181c25; --pico-contrast-background: #181c25; --pico-contrast-hover: #000; --pico-contrast-hover-background: #000; --pico-contrast-inverse: #fff; --pico-h1-color: #2d3138; --pico-h2-color: #373c44; --pico-h3-color: #424751; --pico-h4-color: #4d535e; --pico-h5-color: #5c6370; --pico-h6-color: #646b79; --pico-mark-background-color: #fde7c0; --pico-mark-color: #0f1114; --pico-ins-color: #1d6a54; --pico-del-color: #883935; --pico-blockquote-border-color: var(--pico-muted-border-color); --pico-blockquote-footer-color: var(--pico-muted-color); --pico-button-box-shadow: 0 0 0 rgba(0, 0, 0, 0); --pico-table-border-color: var(--pico-muted-border-color); --pico-table-row-stripped-background-color: rgba(111, 120, 135, 0.0375); --pico-code-background-color: #f3f5f7; --pico-code-color: #646b79; --pico-code-kbd-background-color: var(--pico-color); --pico-code-kbd-color: var(--pico-background-color); --pico-form-element-background-color: #fbfcfc; --pico-form-element-selected-background-color: #dfe3eb; --pico-form-element-border-color: #cfd5e2; --pico-form-element-color: #23262c; --pico-form-element-placeholder-color: var(--pico-muted-color); --pico-form-element-active-background-color: #fff; --pico-form-element-active-border-color: var(--pico-primary-border); --pico-form-element-focus-color: var(--pico-primary-border); --pico-form-element-disabled-opacity: 0.5; --pico-form-element-invalid-border-color: #b86a6b; --pico-form-element-invalid-active-border-color: #c84f48; --pico-form-element-valid-border-color: #4c9b8a; --pico-form-element-valid-active-border-color: #279977; --pico-switch-background-color: #bfc7d9; --pico-switch-checked-background-color: var(--pico-primary-background); --pico-switch-color: #fff; --pico-range-border-color: #dfe3eb; --pico-range-thumb-color: var(--pico-secondary-background); --pico-card-background-color: var(--pico-background-color); --pico-card-border-color: var(--pico-muted-border-color); --pico-card-sectioning-background-color: #fbfcfc; --pico-dropdown-background-color: #fff; --pico-dropdown-border-color: #eff1f4; --pico-dropdown-color: var(--pico-color); --pico-dropdown-hover-background-color: #eff1f4; --pico-modal-overlay-background-color: rgba(232, 234, 237, 0.75); --pico-progress-background-color: #dfe3eb; --pico-progress-color: var(--pico-primary-background); --pico-tooltip-background-color: var(--pico-contrast-background); --pico-tooltip-color: var(--pico-contrast-inverse)`
  const PID = `--pico-background-color: #13171f; --pico-color: #c2c7d0; --pico-text-selection-color: rgba(1, 170, 255, 0.1875); --pico-muted-color: #7b8495; --pico-muted-border-color: #202632; --pico-primary: #01aaff; --pico-primary-background: #0172ad; --pico-primary-border: var(--pico-primary-background); --pico-primary-underline: rgba(1, 170, 255, 0.5); --pico-primary-hover: #79c0ff; --pico-primary-hover-background: #017fc0; --pico-primary-hover-border: var(--pico-primary-hover-background); --pico-primary-focus: rgba(1, 170, 255, 0.375); --pico-primary-inverse: #fff; --pico-secondary: #969eaf; --pico-secondary-background: #525f7a; --pico-secondary-border: var(--pico-secondary-background); --pico-secondary-hover: #b3b9c5; --pico-secondary-hover-background: #5d6b89; --pico-secondary-inverse: #fff; --pico-contrast: #dfe3eb; --pico-contrast-background: #eff1f4; --pico-contrast-hover: #fff; --pico-contrast-hover-background: #fff; --pico-contrast-inverse: #000; --pico-h1-color: #f0f1f3; --pico-h2-color: #e0e3e7; --pico-h3-color: #c2c7d0; --pico-h4-color: #b3b9c5; --pico-h5-color: #a4acba; --pico-h6-color: #8891a4; --pico-mark-background-color: #014063; --pico-mark-color: #fff; --pico-ins-color: #62af9a; --pico-del-color: #ce7e7b; --pico-code-background-color: #1a1f28; --pico-code-color: #8891a4; --pico-form-element-background-color: #1c212c; --pico-form-element-selected-background-color: #2a3140; --pico-form-element-border-color: #2a3140; --pico-form-element-color: #e0e3e7; --pico-form-element-active-background-color: #1a1f28; --pico-form-element-invalid-border-color: #964a50; --pico-form-element-invalid-active-border-color: #b7403b; --pico-form-element-valid-border-color: #2a7b6f; --pico-form-element-valid-active-border-color: #16896a; --pico-switch-background-color: #333c4e; --pico-switch-color: #fff; --pico-range-border-color: #202632; --pico-card-background-color: #181c25; --pico-card-sectioning-background-color: #1a1f28; --pico-dropdown-background-color: #181c25; --pico-dropdown-border-color: #202632; --pico-dropdown-hover-background-color: #202632; --pico-modal-overlay-background-color: rgba(8, 9, 10, 0.75); --pico-progress-background-color: #202632`
  const PIS = `--pico-font-size: 100%; --pico-line-height: 1.5; --pico-border-radius: 0.25rem; --pico-border-width: 0.0625rem; --pico-outline-width: 0.125rem; --pico-spacing: 1rem; --pico-typography-spacing-vertical: 1rem; --pico-block-spacing-vertical: var(--pico-spacing); --pico-block-spacing-horizontal: var(--pico-spacing); --pico-form-element-spacing-vertical: 0.75rem; --pico-form-element-spacing-horizontal: 1rem; --pico-nav-element-spacing-vertical: 1rem; --pico-nav-element-spacing-horizontal: 0.5rem; --pico-transition: 0.2s ease-in-out`
  const picss = `body{color:var(--pico-color);background-color:var(--pico-background-color);font-size:var(--pico-font-size);line-height:var(--pico-line-height)} a{color:var(--pico-primary);text-decoration-color:var(--pico-primary-underline)} a:hover{color:var(--pico-primary-hover)} button{color:var(--pico-primary-inverse);background-color:var(--pico-primary-background);border-color:var(--pico-primary-border);border-radius:var(--pico-border-radius);padding:var(--pico-form-element-spacing-vertical) var(--pico-form-element-spacing-horizontal);box-shadow:var(--pico-button-box-shadow);transition:var(--pico-transition)} button:hover{background-color:var(--pico-primary-hover-background);border-color:var(--pico-primary-hover-border)} button:focus{box-shadow:0 0 0 var(--pico-outline-width) var(--pico-primary-focus)} .secondary{color:var(--pico-secondary-inverse);background-color:var(--pico-secondary-background);border-color:var(--pico-secondary-border)} .secondary:hover{background-color:var(--pico-secondary-hover-background)} .contrast{color:var(--pico-contrast-inverse);background-color:var(--pico-contrast-background)} .contrast:hover{background-color:var(--pico-contrast-hover-background)} a.secondary{color:var(--pico-secondary)} a.secondary:hover{color:var(--pico-secondary-hover)} a.contrast{color:var(--pico-contrast)} a.contrast:hover{color:var(--pico-contrast-hover)} h1{color:var(--pico-h1-color);margin-bottom:var(--pico-typography-spacing-vertical)} h2{color:var(--pico-h2-color)} h3{color:var(--pico-h3-color)} h4{color:var(--pico-h4-color)} h5{color:var(--pico-h5-color)} h6{color:var(--pico-h6-color)} mark{color:var(--pico-mark-color);background-color:var(--pico-mark-background-color)} ins{color:var(--pico-ins-color)} del{color:var(--pico-del-color)} blockquote{border-color:var(--pico-blockquote-border-color)} blockquote footer{color:var(--pico-blockquote-footer-color)} small{color:var(--pico-muted-color)} hr{border-color:var(--pico-muted-border-color)} ::selection{background-color:var(--pico-text-selection-color)} th,td{border-color:var(--pico-table-border-color)} tr:nth-child(odd){background-color:var(--pico-table-row-stripped-background-color)} code{color:var(--pico-code-color);background-color:var(--pico-code-background-color)} kbd{color:var(--pico-code-kbd-color);background-color:var(--pico-code-kbd-background-color)} input{color:var(--pico-form-element-color);background-color:var(--pico-form-element-background-color);border-color:var(--pico-form-element-border-color)} input:focus{background-color:var(--pico-form-element-active-background-color);border-color:var(--pico-form-element-active-border-color);box-shadow:0 0 0 var(--pico-outline-width) var(--pico-form-element-focus-color)} input::placeholder{color:var(--pico-form-element-placeholder-color)} input:disabled{opacity:var(--pico-form-element-disabled-opacity)} input[aria-invalid=true]{border-color:var(--pico-form-element-invalid-border-color)} input[aria-invalid=true]:focus{border-color:var(--pico-form-element-invalid-active-border-color)} input[aria-invalid=false]{border-color:var(--pico-form-element-valid-border-color)} input[aria-invalid=false]:focus{border-color:var(--pico-form-element-valid-active-border-color)} [type=checkbox][role=switch]{background-color:var(--pico-switch-background-color)} [type=checkbox][role=switch]:checked{background-color:var(--pico-switch-checked-background-color)} [type=checkbox][role=switch]::before{background-color:var(--pico-switch-color)} [type=range]{border-color:var(--pico-range-border-color)} [type=range]::-webkit-slider-thumb{background-color:var(--pico-range-thumb-color)} select option:checked{background-color:var(--pico-form-element-selected-background-color)} article{background-color:var(--pico-card-background-color);border-color:var(--pico-card-border-color);padding:var(--pico-block-spacing-vertical) var(--pico-block-spacing-horizontal)} article header{background-color:var(--pico-card-sectioning-background-color)} details ul{background-color:var(--pico-dropdown-background-color);border-color:var(--pico-dropdown-border-color);color:var(--pico-dropdown-color)} details li:hover{background-color:var(--pico-dropdown-hover-background-color)} dialog{background-color:var(--pico-modal-overlay-background-color)} progress{background-color:var(--pico-progress-background-color);color:var(--pico-progress-color)} [data-tooltip]::before{color:var(--pico-tooltip-color);background-color:var(--pico-tooltip-background-color)} nav li{padding:var(--pico-nav-element-spacing-vertical) var(--pico-nav-element-spacing-horizontal);border-width:var(--pico-border-width)}`
  const PLs2 = ':root:not([data-theme=dark]), [data-theme=light]'
  const F = run("F. Pico (classless)", [{scope:":root",decls:PIS},{scope:PLs2,live:true,decls:PIL},{scope:"@media only screen and (prefers-color-scheme: dark) :root:not([data-theme])",live:false,decls:PID},{scope:"[data-theme=dark]",live:false,decls:PID}], picss, [
   {kind:"colour",value:"#0172ad",rules:3,where:[".site-nav a",".cta"],tokens:["--pico-primary","--pico-primary-background"]},
   {kind:"space",value:"16px",rules:7,where:[".hero",".grid"],tokens:["--pico-spacing","--pico-typography-spacing-vertical","--pico-form-element-spacing-horizontal","--pico-nav-element-spacing-vertical"]},
   {kind:"colour",value:"#646b79",rules:4,where:[".byline"],tokens:["--pico-muted-color","--pico-h6-color","--pico-code-color"]}])

  // ── G. DTCG / Style Dictionary: ref / sys / comp ──
  const RB = ["#eff6ff","#dbeafe","#bfdbfe","#93c5fd","#60a5fa","#3b82f6","#2563eb","#1d4ed8","#1e40af","#1e3a8a"]
  const RN = ["#fafafa","#f5f5f5","#e5e5e5","#d4d4d4","#a3a3a3","#737373","#525252","#404040","#262626","#171717"]
  const RR = ["#fef2f2","#fee2e2","#fecaca","#fca5a5","#f87171","#ef4444","#dc2626","#b91c1c","#991b1b","#7f1d1d"]
  const REF = [ramp("--ref-color-blue-",RB,T),ramp("--ref-color-neutral-",RN,T),ramp("--ref-color-red-",RR,T),`--ref-color-white: #ffffff; --ref-color-black: #000000; --ref-space-1: 4px; --ref-space-2: 8px; --ref-space-3: 12px; --ref-space-4: 16px; --ref-space-6: 24px; --ref-space-8: 32px; --ref-radius-1: 2px; --ref-radius-2: 4px; --ref-radius-3: 8px; --ref-font-size-1: 12px; --ref-font-size-2: 14px; --ref-font-size-3: 16px; --ref-font-size-4: 20px`].join("; ")
  const SYS = `--sys-color-primary: var(--ref-color-blue-600); --sys-color-primary-hover: var(--ref-color-blue-700); --sys-color-on-primary: var(--ref-color-white); --sys-color-surface: var(--ref-color-white); --sys-color-surface-variant: var(--ref-color-neutral-100); --sys-color-on-surface: var(--ref-color-neutral-900); --sys-color-on-surface-variant: var(--ref-color-neutral-500); --sys-color-outline: var(--ref-color-neutral-300); --sys-color-error: var(--ref-color-red-600); --sys-color-on-error: var(--ref-color-white); --sys-color-error-container: var(--ref-color-red-100); --sys-color-on-error-container: var(--ref-color-red-900); --sys-color-scrim: rgba(0, 0, 0, 0.4); --sys-space-inset-md: var(--ref-space-4); --sys-space-stack-sm: var(--ref-space-2); --sys-radius-control: var(--ref-radius-2); --sys-font-size-body: var(--ref-font-size-2)`
  const SYSD = `--sys-color-primary: var(--ref-color-blue-400); --sys-color-primary-hover: var(--ref-color-blue-300); --sys-color-on-primary: var(--ref-color-neutral-900); --sys-color-surface: var(--ref-color-neutral-900); --sys-color-surface-variant: var(--ref-color-neutral-800); --sys-color-on-surface: var(--ref-color-neutral-50); --sys-color-on-surface-variant: var(--ref-color-neutral-400); --sys-color-outline: var(--ref-color-neutral-700); --sys-color-error: var(--ref-color-red-400); --sys-color-on-error: var(--ref-color-neutral-900); --sys-color-error-container: var(--ref-color-red-900)`
  const COMP = `--comp-button-primary-bg: var(--sys-color-primary); --comp-button-primary-bg-hover: var(--sys-color-primary-hover); --comp-button-primary-fg: var(--sys-color-on-primary); --comp-button-radius: var(--sys-radius-control); --comp-button-padding-x: var(--sys-space-inset-md); --comp-card-bg: var(--sys-color-surface); --comp-card-border: var(--sys-color-outline); --comp-input-border: var(--ref-color-neutral-400); --comp-input-placeholder: #a3a3a3; --comp-alert-error-bg: var(--sys-color-error-container); --comp-alert-error-fg: var(--sys-color-on-error-container); --comp-badge-bg: #2564eb; --comp-tooltip-bg: var(--ref-color-neutral-800)`
  const gcss = `body{color:var(--sys-color-on-surface);background-color:var(--sys-color-surface);font-size:var(--sys-font-size-body)} .btn{background-color:var(--comp-button-primary-bg);color:var(--comp-button-primary-fg);border-radius:var(--comp-button-radius);padding:var(--sys-space-stack-sm) var(--comp-button-padding-x)} .btn:hover{background-color:var(--comp-button-primary-bg-hover)} .card{background-color:var(--comp-card-bg);border-color:var(--comp-card-border);color:var(--sys-color-on-surface-variant)} input{border-color:var(--comp-input-border)} input::placeholder{color:var(--comp-input-placeholder);background-color:var(--sys-color-surface)} .alert{background-color:var(--comp-alert-error-bg);color:var(--comp-alert-error-fg)} .err{color:var(--sys-color-error);background-color:var(--sys-color-surface)} .errbtn{background-color:var(--sys-color-error);color:var(--sys-color-on-error)} .badge{background-color:var(--comp-badge-bg);color:var(--sys-color-on-primary)} .tip{background-color:var(--comp-tooltip-bg);color:var(--sys-color-surface)} .well{background-color:var(--sys-color-surface-variant);color:var(--sys-color-on-surface-variant)} .scrim{background-color:var(--sys-color-scrim)} .hack{color:var(--ref-color-blue-600);margin:var(--ref-space-6)}`
  const G1 = run("G1. DTCG ref/sys/comp with references kept, .dark", [{scope:":root",decls:REF+"; "+SYS+"; "+COMP},{scope:".dark",decls:SYSD}], gcss, [
   {kind:"colour",value:"#2563eb",rules:4,where:[".promo",".nav .active"],tokens:["--ref-color-blue-600"]},
   {kind:"space",value:"16px",rules:6,where:[".page"],tokens:["--ref-space-4"]}])
  // flattened: Style Dictionary with outputReferences off
  const flat = (decls: string, defs: string) => { const m = new Map<string,string>(); for (const d of defs.split(";")) { const i = d.indexOf(":"); if (i>0) m.set(d.slice(0,i).trim(), d.slice(i+1).trim()) } const res = (v: string, n=0): string => n>6? v : v.replace(/var\((--[\w-]+)\)/g, (_, k) => res(m.get(k) ?? `var(${k})`, n+1)); return decls.split(";").map(d => { const i = d.indexOf(":"); return d.slice(0,i)+": "+res(d.slice(i+1).trim()) }).join(";") }
  const ALL = REF+"; "+SYS+"; "+COMP
  const G2 = run("G2. DTCG flattened (outputReferences off): every tier written out", [{scope:":root",decls:flat(ALL, ALL)},{scope:".dark",decls:flat(SYSD, REF)}], gcss)
  return { A, B, C1, C2, D, E, F, G1, G2, LS, DS, PLs, PDs }
})()
const tokensOf = (p: Probe) => page(p.sheet, p.css).tokens
const said = (p: Probe) => { const { tokens, pairs } = page(p.sheet, p.css); return suggest(tokens, p.loose, pairs) }
// The principle the round holds to: when in doubt a name is a use, not a palette's. A palette
// taken for uses loses a line; uses taken for a palette make wrong lines under four headings and
// in stepFor.
test("the principle: no name of a use is taken for the palette's, and the palettes' own all are", () => {
  const USES = [
    "--ds-text", "--ds-text-accent-blue", "--ds-text-accent-gray", "--ds-background-neutral", "--ds-background-accent-blue-subtle", "--ds-icon-accent-blue", "--ds-border-accent-gray", "--ds-link-pressed", "--ds-surface", "--ds-background-brand-bold",
    "--fgColor-default", "--fgColor-white", "--fgColor-black", "--fgColor-neutral", "--bgColor-white", "--bgColor-black", "--bgColor-neutral-muted", "--borderColor-neutral-emphasis", "--button-primary-bgColor-rest",
    "--p-color-bg", "--p-color-bg-surface", "--p-color-bg-fill-brand", "--p-color-text", "--p-color-icon-secondary", "--p-color-border",
    "--cds-background", "--cds-layer-01", "--cds-layer-02", "--cds-layer-03", "--cds-text-primary", "--cds-border-strong-01", "--cds-support-error", "--cds-link-primary", "--cds-icon-primary", "--cds-field-01",
    "--background", "--foreground", "--primary", "--primary-foreground", "--muted-foreground", "--card", "--ring", "--destructive",
    "--md-sys-color-primary", "--md-sys-color-on-primary", "--md-sys-color-surface", "--md-sys-color-surface-container-high", "--md-sys-color-outline",
    "--mantine-color-text", "--mantine-color-body", "--mantine-primary-color-filled",
    // (…and those of the reviewer's own probes: a use's word before a colour's, a colour's word that is a use's, numbered uses.)
    "--text-neutral", "--text-white", "--bg-white", "--bg-black", "--icon-gold", "--badge-gold", "--ink", "--neutral", "--level-1", "--level-2", "--level-3",
    "--elevation-1", "--elevation-2", "--elevation-3", "--elevation-4", "--elevation-5",
  ]
  // (Each a colour of its own, and going one way as a ramp's would: only the names tell.)
  const uses = USES.map((name, i) => col(name, write("hex", { l: 0.96 - (0.8 * i) / USES.length, c: 0.03, h: 250 })))
  const N12 = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], TW = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950], H = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900], N10 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]
  const palette = [
    ...ramp("--color-red-", TW, 25), ...ramp("--color-neutral-", TW, 0), col("--color-white", "#ffffff"), col("--color-black", "#000000"),
    ...ramp("--tomato-", N12, 30), ...ramp("--gray-a", N12, 280), ...ramp("--black-a", N12, 0),
    ...ramp("--gray-", [0, ...N12], 250), ...ramp("--indigo-", [0, ...N12], 270),
    col("--bs-blue", "#0d6efd"), col("--bs-white", "#fffffe"), col("--bs-gray-dark", "#343a40"), ...ramp("--bs-gray-", [100, 200, 300, 400, 500, 600, 700, 800, 900], 240),
    ...ramp("--md-ref-palette-primary", [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 95, 99, 100].reverse(), 300), ...ramp("--md-ref-palette-neutral-variant", [10, 50, 90].reverse(), 290),
    ...ramp("--base-color-neutral-", [...N10, 10, 11, 12, 13], 255), ...ramp("--base-color-blue-", N10, 258),
    ...ramp("--chakra-colors-gray-", H, 245), ...ramp("--chakra-colors-whiteAlpha-", H, 0),
    ...ramp("--mantine-color-blue-", N10, 252), ...ramp("--mantine-color-dark-", N10, 0), col("--mantine-color-white", "#fefefe"),
    ...ramp("--ref-color-blue-", H, 262), col("--ref-color-white", "#fdfdfd"), col("--palette-text-500", "#777777"),
  ]
  assert.ok(USES.length >= 40 && palette.length >= 40)
  const names = (ts: Token[]) => ts.map((t) => t.name)
  // Alone, and beside palettes whose names begin as theirs do.
  assert.deepEqual([...paletteNames(uses)], [])
  const both = paletteNames([...palette, ...uses])
  assert.deepEqual(USES.filter((n) => both.has(n)), [])
  assert.deepEqual(names(palette).filter((n) => !both.has(n)), [])
  assert.deepEqual(names(palette).filter((n) => !paletteNames(palette).has(n)), [])
})

test("i. a use's word before a colour's makes a use: no palette of Atlassian's or Primer's uses, nor of --text-white", () => {
  // His K4: uses whose last word is a colour's, and no palette on the page. Nothing to say.
  const k4 = sys([{ scope: ":root", decls: `--text-white: #ffffff; --bg-white: #ffffff; --bg-black: #111111; --text-neutral: #555555; --border-neutral: #555555; --bg-neutral: #f4f4f4; --icon-gold: #b8860b; --badge-gold: #b8860b; --card: #ffffff; --page: #f4f4f4; --body: #555555` }], `body{color:var(--body);background:var(--page)} .c{background:var(--card);color:var(--text-neutral);border-color:var(--border-neutral)} .b{background:var(--bg-black);color:var(--text-white)} .g{fill:var(--icon-gold);background:var(--badge-gold)} .w{background:var(--bg-white)} .n{background:var(--bg-neutral)}`)
  assert.deepEqual(titles(k4), [])
  // Atlassian: `--ds-text-accent-blue` is no step to refer --ds-link-pressed to; nothing is "the palette's".
  const a = tokensOf(R4.B)
  assert.deepEqual([...paletteNames(a)], [])
  assert.equal(stepFor(a, parse("#0055CC")!, R4.LS, undefined, "--ds-link-pressed"), undefined)
  assert.equal(stepFor(a, parse("#44546F")!, R4.LS, undefined, "--ds-icon"), undefined)
  for (const g of [REFER, SAME, NO_PALETTE, NEAR]) assert.deepEqual(in_(said(R4.B), g), [])
  // Primer: the primitives are the palette, --fgColor-white and --bgColor-black are uses of it.
  const p = tokensOf(R4.C1)
  assert.deepEqual([...paletteNames(p)].filter((n) => !n.startsWith("--base-color-")), [])
  assert.equal(stepFor(p, parse("#ffffff")!, R4.PLs, undefined, "--bgColor-default")?.name, "--base-color-neutral-0")
  assert.equal(stepFor(p, parse("#1f2328")!, R4.PLs, undefined, "--fgColor-default")?.name, "--base-color-neutral-13")
  assert.deepEqual(in_(said(R4.C1), SAME), [])
  // His a1: --elevation-1 … -5 and --level-1 … -3 are tiers of uses, and --ink alone is a text's colour.
  const a1 = sys([{ scope: ":root", decls: `--surface-1: #ffffff; --surface-2: #f7f7f7; --surface-3: #efefef; --surface-4: #e5e5e5; --surface-5: #dcdcdc; --elevation-1: #1a1a1a; --elevation-2: #222222; --elevation-3: #2a2a2a; --elevation-4: #323232; --elevation-5: #3a3a3a; --level-1: #111; --level-2: #222; --level-3: #333; --tone-1: #fafafa; --tone-2: #eeeeee; --tone-3: #cccccc; --tone-4: #999999; --tone-5: #555555; --tone-6: #222222; --card: #f7f7f7; --line: #e5e5e5; --nav: #222222; --ink: #222222; --rule: #cccccc` }], `.a{background:var(--card);border-color:var(--line);color:var(--ink)} .n{background:var(--nav);color:var(--surface-1)} .s{background:var(--surface-2)} .e{background:var(--elevation-2)} .t{color:var(--tone-5);border-color:var(--rule)}`)
  assert.deepEqual(titles(a1), [
    "--surface-3 (#efefef) is almost --tone-2 (#eeeeee)",
    // (Two uses a hair apart, not "--level-3 is almost the palette's --elevation-4".)
    "--elevation-4 (#323232) and --level-3 (#333) are almost the same colour",
    "4 variables write out #222222, which is --tone-6",
    "--rule writes out #cccccc, which is --tone-3",
    "--elevation-*: 3 of 5 unused",
    "No rule uses 3 variables",
    "2 steps of the palette's scales are not used yet",
  ])
  // A tier's word before wins over a use's after it; a use's before it does not lose to it.
  const fam = (base: string) => ramp(base, [100, 200, 300, 400, 500], 250)
  assert.equal(paletteNames(fam("--palette-text-")).size, 5)
  assert.equal(paletteNames(fam("--bg-base-")).size, 0)
  assert.equal(paletteNames(fam("--text-gray-")).size, 0)
  // A colour's word that is as often a use's: the palette's as a step, or after another word.
  const is = (name: string) => paletteNames([col(name, "#123456")]).has(name)
  assert.deepEqual(["--ink", "--neutral", "--mono", "--color-ink", "--neutral-500", "--bs-white", "--blue-dark", "--darkBlue"].map(is), [false, false, false, true, true, true, true, true])
})

test("ii. contrast: a variable with no rule in a theme and none of the root's own is not weighed there", () => {
  const L = ":root:not([data-theme=dark]), [data-theme=light]"
  const css = `ul{color:var(--menu-fg);background-color:var(--menu-bg)}`
  const dark = { scope: "[data-theme=dark]", live: false, decls: `--bg: #13171f; --fg: #c2c7d0; --menu-bg: #181c25` }
  const light = `--bg: #fff; --fg: #373c44; --menu-bg: #fff; --menu-fg: var(--fg)`
  // His K1: the light values are in a rule that is not the root's own. --menu-fg's light value on the dark ground is a pair no theme has.
  assert.deepEqual(in_(sys([{ scope: L, live: true, decls: light }, dark], css), LOW), [])
  // His K2: in the root's own rule it holds in every theme, and follows --fg into the dark one (about 9 to 1).
  assert.deepEqual(in_(sys([{ scope: ":root", decls: light }, dark], css), LOW), [])
  // …and where the dark theme does fail, it is said: the alias is followed under the rule weighed.
  const dim = { ...dark, decls: `--bg: #13171f; --fg: #4a4f58; --menu-bg: #181c25` }
  assert.deepEqual(titles(in_(sys([{ scope: ":root", decls: light }, dim], css), LOW)), ["--menu-fg on --menu-bg: 2 to 1 in [data-theme=dark], in 1 rule (e.g. ul)"])
  assert.deepEqual(titles(in_(sys([{ scope: L, live: true, decls: light }, { ...dim, decls: dim.decls + "; --menu-fg: var(--fg)" }], css), LOW)), ["--menu-fg on --menu-bg: 2 to 1 in [data-theme=dark], in 1 rule (e.g. ul)"])
  // Pico: no "--pico-dropdown-color on --pico-dropdown-background-color: 1.5 to 1" in its dark rules.
  assert.deepEqual(titles(in_(said(R4.F), LOW)), ["--pico-progress-color on --pico-progress-background-color: 4 to 1, in 1 rule (e.g. progress)"])
})

test("iii. a hair apart: not a text's colour and a ground's, once for all the rules; same sizes only of one dimension", () => {
  const ALIKE = "Nearly the same colour", SCALES = "Scales"
  // Polaris: --p-color-bg-fill-hover (#fafafa) and --p-color-text-critical-on-bg-fill (#fbfbfb) are never one variable.
  assert.deepEqual(in_(said(R4.A), ALIKE), [])
  const two = (a: string, b: string) => in_(suggest([col(a, "#fafafa"), col(b, "#fbfbfb")], [], []), ALIKE).length
  assert.deepEqual([two("--bg-fill-hover", "--text-critical-on-bg-fill"), two("--contrast-background", "--h1-color"), two("--bgColor-muted", "--fgColor-onEmphasis"), two("--surface", "--border")], [0, 0, 0, 0])
  // Two grounds, two texts, and names that do not say: said as before.
  assert.deepEqual([two("--bg-fill-hover", "--surface-raised"), two("--text-subtle", "--border-subtle"), two("--panel", "--h1-color"), two("--one", "--two")], [1, 1, 1, 1])
  // Pico's dark values are in two rules (the media query's and [data-theme=dark]): one line for the two.
  const D1 = "@media (prefers-color-scheme: dark) :root:not([data-theme])", D2 = "[data-theme=dark]"
  const both = (name: string, light: string, dark: string) => col(name, light, [at(":root", light), at(D1, dark), at(D2, dark)])
  const once = in_(suggest([both("--card-bg", "#ffffff", "#eff1f4"), both("--code-bg", "#f5f5f5", "#f0f1f3")], [], []), ALIKE)
  assert.deepEqual(once.map((s) => s.say), [`in \`${D1}\` and \`${D2}\`, \`--card-bg\` (\`#eff1f4\`) and \`--code-bg\` (\`#f0f1f3\`) are almost the same colour: make them one colour, if the difference is not meant.`])
  assert.deepEqual(in_(said(R4.F), ALIKE), [])
  // Scales: heights and widths, spacing and sizes hold the same numbers by design.
  assert.deepEqual(in_(said(R4.A), SCALES), [])
  assert.deepEqual(in_(said(R4.D), SCALES), [])
  const scale = (base: string) => [4, 8, 12, 16].map((px, i) => size(`--${base}-${i + 1}`, px))
  const same = (...bases: string[]) => in_(suggest(bases.flatMap(scale), [], []), SCALES).map((s) => s.title)
  assert.deepEqual(same("height", "width"), [])
  assert.deepEqual(same("space", "size", "radius", "font-size", "border-width"), [])
  assert.deepEqual(same("gap", "pad"), ["--gap-*, --pad-* hold the same 4 sizes"])
  // (One that does not say what it measures goes with any; among others that differ, with none.)
  assert.deepEqual(same("step", "space"), ["--step-*, --space-* hold the same 4 sizes"])
  assert.deepEqual(same("step", "space", "spacing", "radius"), ["--space-*, --spacing-* hold the same 4 sizes"])
})

test("iv. not used: one name reads right; what a line says to change or to keep is not told to go", () => {
  // His b1.
  const b1 = sys([{ scope: ":root", decls: `--main-color: #333; --text-color: #333; --grey-1: #f5f5f5; --grey-2: #e5e5e5; --grey-3: #cccccc; --grey-4: #999999; --grey-5: #666666; --line: #e5e5e6; --panel: #f5f5f5` }], `.a{color:var(--main-color);background:var(--panel);border-color:var(--line)} .b{color:var(--grey-5)}`, [{ kind: "colour", value: "#333", rules: 5, where: [".x"], tokens: ["--main-color", "--text-color"] }, { kind: "colour", value: "#cccccc", rules: 3, where: [".y"], tokens: ["--grey-3"] }])
  assert.deepEqual(in_(b1, UNUSED).map((s) => s.say), [
    "No rule on the page uses `--text-color`: remove it, unless something else (a script, another page) uses it.",
    "1 step of the palette's scales is not used yet (e.g. `--grey-4`): it may stay.",
  ])
  // A three-tier set written flat: no rule uses --sys-color-primary, since nothing refers to anything; it is told to refer, not to go.
  const flat = said(R4.G2)
  const refer = in_(flat, REFER)[0]!, idle = in_(flat, UNUSED).flatMap((s) => s.detail.split(" · "))
  assert.ok(refer.detail.includes("--sys-color-primary"))
  assert.deepEqual(idle.filter((n) => n.startsWith("--sys-color-") || n.startsWith("--comp-")), [])
  // A palette's ramp mostly unused is not a line of its own (Chakra had six, Primer three): its steps are in the quiet line.
  for (const p of [R4.C2, R4.D, R4.E, R4.G1]) assert.deepEqual(in_(said(p), UNUSED).filter((s) => /colou?rs?-.*unused$/.test(s.title)).map((s) => s.title), [])
})

test("v. many uses that write the palette out: a rule is said once, before all that is under it", () => {
  const say = in_(said(R4.C1), REFER)[0]!.say
  assert.match(say, /^35 variables write out a colour the palette has \(in `\[data-color-mode="light"\]\[data-light-theme="light"\], \[data-color-mode="auto"\]\[data-light-theme="light"\]`: `--bgColor-default`, `--bgColor-white`, `--button-primary-fgColor-rest`, `--fgColor-onEmphasis`, `--fgColor-onInverse`, `--fgColor-white` are `--base-color-neutral-0`; `--bgColor-accent-emphasis`, /)
  assert.equal(say.split(R4.PLs).length - 1, 1)
  // (Those under no rule to name first, then each rule's.)
  assert.match(in_(said(R4.G2), REFER)[0]!.say, /^22 variables write out a colour the palette has \(`--comp-button-primary-fg`, `--comp-card-bg` are `--ref-color-white`; .*; in `:root`: `--sys-color-on-error`, `--sys-color-on-primary`, `--sys-color-surface` are `--ref-color-white`; .*; in `\.dark`: `--sys-color-on-error`, /)
})

test("vi. three tiers in the names: a component's variable that refers to the palette past a semantic one", () => {
  const TIERS = "Tiers"
  const ref = `--ref-color-blue-500: #3b82f6; --ref-color-blue-600: #2563eb; --ref-color-blue-700: #1d4ed8; --ref-color-neutral-100: #f5f5f5; --ref-color-neutral-300: #d4d4d4; --ref-color-neutral-900: #171717`
  const sem = `--sys-color-primary: var(--ref-color-blue-600); --sys-color-outline: var(--ref-color-neutral-300); --sys-color-on-surface: var(--ref-color-neutral-900); --sys-color-surface: var(--ref-color-neutral-100)`
  const comp = (n: number) => [`--comp-button-bg: var(--ref-color-blue-600)`, `--comp-input-border: var(--ref-color-neutral-300)`, `--comp-card-fg: var(--ref-color-neutral-900)`, `--comp-button-bg-hover: var(--ref-color-blue-700)`, `--comp-card-bg: var(--sys-color-surface)`].slice(5 - n).join("; ")
  const css = `.b{background:var(--comp-button-bg);color:var(--comp-card-fg);border-color:var(--comp-input-border)} .b:hover{background:var(--comp-button-bg-hover)} .c{background:var(--comp-card-bg);color:var(--sys-color-on-surface);outline-color:var(--sys-color-outline);fill:var(--sys-color-primary);stroke:var(--ref-color-blue-500)}`
  const all = in_(sys([{ scope: ":root", decls: [ref, sem, comp(5)].join("; ") }], css), TIERS)
  assert.deepEqual(all.map((s) => s.say), [
    "3 component variables refer straight to the palette where a semantic variable holds the same reference (`--comp-button-bg` is `var(--ref-color-blue-600)`, as `--sys-color-primary` is; `--comp-card-fg` is `var(--ref-color-neutral-900)`, as `--sys-color-on-surface` is; `--comp-input-border` is `var(--ref-color-neutral-300)`, as `--sys-color-outline` is): make each refer to the semantic variable, if that says what it is for; one that means the palette's value whatever the theme may stay.",
  ])
  // Two are as likely meant; and the reviewer's own set has two, neither with a semantic variable of that reference under the root.
  assert.deepEqual(in_(sys([{ scope: ":root", decls: [ref, sem, comp(4)].join("; ") }], css), TIERS), [])
  assert.deepEqual(in_(said(R4.G1), TIERS), [])
  // Not without the tiers in the names.
  const plainNames = [ref, sem, comp(5)].join("; ").replace(/--ref-color-/g, "--").replace(/--sys-color-/g, "--").replace(/--comp-/g, "--")
  assert.deepEqual(in_(sys([{ scope: ":root", decls: plainNames }], css), TIERS), [])
})

// The whole of what is said of each of the seven: every line one a design system's lead would act
// on or wave through, and nothing said of a palette where the page has only uses.
test("whole page: Shopify Polaris (uses only, one rule)", () => {
  assert.deepEqual(titles(said(R4.A)), [
    "--p-color-icon-secondary on --p-color-bg-surface: 3.4 to 1, in 1 rule (e.g. .ph)",
    "16px is written out in 12 rules; --p-space-400 says it",
    "#e3e3e3 is written out in 6 rules; --p-color-border says it",
    "8px is written out in 4 rules; --p-border-radius-200 says it",
    "#6d7175 is written out in 5 rules, and no variable says it",
    "--p-height-*: none of its 4 steps is used",
    "--p-width-*: none of its 4 steps is used",
    "--p-border-radius-*: 4 of 6 unused",
    "--p-font-size-*: 4 of 6 unused",
    "No rule uses 16 variables",
  ])
})
test("whole page: Atlassian (uses only, a theme an attribute, no rule of the root's own)", () => {
  // (No palette, so nothing "the palette's"; its pairs all pass, in both themes.)
  assert.deepEqual(titles(said(R4.B)), ["--ds-space-*: 5 of 9 unused", "No rule uses 9 variables"])
})
test("whole page: GitHub Primer, the uses written out as shipped, and referring to the primitives", () => {
  const light = '[data-color-mode="light"][data-light-theme="light"], [data-color-mode="auto"][data-light-theme="light"]', dark = '[data-color-mode="dark"][data-dark-theme="dark"], [data-color-mode="auto"][data-light-theme="dark"]'
  assert.deepEqual(titles(said(R4.C1)), [
    `--fgColor-danger (#d1242f) is almost --base-color-red-5 (#cf222e) in ${light}`,
    "8px is written out in 14 rules; --base-size-8 says it",
    "#59636e is written out in 9 rules; --base-color-neutral-9 says it",
    "#0969da is written out in 4 rules; --base-color-blue-5 says it",
    "35 variables write out a colour the palette has",
    "#57606a is written out in 3 rules, and no variable says it",
    // (The dark theme's colours are not among the primitives given, which are the light ones: said, and hedged.)
    `4 variables are #010409 in ${dark}, and the palette has no such colour`,
    `3 variables are #1f6feb in ${dark}, and the palette has no such colour`,
    `3 variables are #3d444d in ${dark}, and the palette has no such colour`,
    "--base-size-*: 6 of 9 unused",
    "No rule uses 4 variables",
    "38 steps of the palette's scales are not used yet",
  ])
  assert.deepEqual(titles(said(R4.C2)), [
    "--fgColor-danger (#d1242f) is almost --base-color-red-5 (#cf222e)",
    "--base-size-*: 6 of 9 unused",
    "No rule uses 6 variables",
    "38 steps of the palette's scales are not used yet",
  ])
})
test("whole page: Chakra 2", () => {
  assert.deepEqual(titles(said(R4.D)), [
    "--chakra-colors-teal-500 on --chakra-colors-white: 3.5 to 1, in 1 rule (e.g. .css-4)",
    "--chakra-colors-gray-500 on --chakra-colors-gray-50: 3.8 to 1, in 1 rule (e.g. .css-2)",
    "--chakra-colors-brand-primary on --chakra-colors-brand-surface: 3.8 to 1, in 1 rule (e.g. .css-8)",
    "--chakra-colors-white on --chakra-colors-blue-500: 4 to 1, in 1 rule (e.g. .css-1)",
    "--chakra-colors-white on --chakra-colors-red-500: 4.1 to 1, in 1 rule (e.g. .css-3)",
    "--chakra-colors-brand-surface (#F7FAFD) is almost --chakra-colors-gray-50 (#F7FAFC)",
    "--chakra-colors-brand-primary writes out #3182ce, which is --chakra-colors-blue-500",
    // (Not "--chakra-sizes-*, --chakra-space-* hold the same 16 sizes"; and the six colour ramps a step or two of which is used are the last line.)
    "--chakra-sizes-*: 15 of 16 unused",
    "--chakra-space-*: 13 of 16 unused",
    "No rule uses 25 variables",
    "44 steps of the palette's scales are not used yet",
  ])
})
test("whole page: Mantine 7", () => {
  assert.deepEqual(titles(said(R4.E)), [
    "--mantine-color-error on --mantine-color-body: 3.2 to 1, in 1 rule (e.g. .m-err)",
    "--mantine-color-white on --mantine-color-red-filled: 3.2 to 1, in 1 rule (e.g. .m-badge-red)",
    "--mantine-color-dimmed on --mantine-color-body: 3.3 to 1, in 1 rule (e.g. .m-dim)",
    "--mantine-color-white on --mantine-primary-color-filled: 3.5 to 1, in 1 rule (e.g. .m-btn)",
    "--mantine-color-white on --mantine-color-blue-6: 3.5 to 1, in 1 rule (e.g. .app-hero)",
    "16px is written out in 8 rules; --mantine-spacing-md says it",
    "4px is written out in 6 rules; --mantine-radius-sm says it",
    "#228be6 is written out in 5 rules; --mantine-color-blue-6 says it",
    '--mantine-color-body writes out #fff in :root[data-mantine-color-scheme="light"], which is --mantine-color-white',
    '--mantine-color-text writes out #000 in :root[data-mantine-color-scheme="light"], which is --mantine-color-black',
    "No rule uses 13 variables",
    "15 steps of the palette's scales are not used yet",
  ])
})
test("whole page: Pico (uses only; the light values in :root:not([data-theme=dark]), the dark ones in two rules)", () => {
  assert.deepEqual(titles(said(R4.F)), [
    // (As the page has them now. Under the dark rules --pico-progress-color has no rule in this set, and is not weighed there.)
    "--pico-progress-color on --pico-progress-background-color: 4 to 1, in 1 rule (e.g. progress)",
    "16px is written out in 7 rules; --pico-spacing says it",
    "#646b79 is written out in 4 rules; --pico-muted-color says it",
    "#0172ad is written out in 3 rules; --pico-primary says it",
  ])
})
test("whole page: a three-tier export (ref, sys, comp), references kept and written flat", () => {
  assert.deepEqual(titles(said(R4.G1)), [
    // (The dark theme gives --sys-color-error-container a value and not what stands on it.)
    "--comp-alert-error-fg on --comp-alert-error-bg: 1 to 1 in .dark, in 1 rule (e.g. .alert)",
    "--sys-color-surface on --comp-tooltip-bg: 1.1 to 1 in .dark, in 1 rule (e.g. .tip)",
    "--comp-input-placeholder on --sys-color-surface: 2.5 to 1, in 1 rule (e.g. input::placeholder)",
    "--sys-color-on-primary on --comp-badge-bg: 3.5 to 1 in .dark, in 1 rule (e.g. .badge)",
    "--sys-color-on-surface-variant on --sys-color-surface-variant: 4.3 to 1, in 1 rule (e.g. .well)",
    "--comp-badge-bg (#2564eb) is almost --ref-color-blue-600 (#2563eb)",
    "16px is written out in 6 rules; --ref-space-4 says it",
    "#2563eb is written out in 4 rules; --ref-color-blue-600 says it",
    "--comp-input-placeholder writes out #a3a3a3, which is --ref-color-neutral-400",
    ".dark declares 11 of the colours and not 2 others",
    "--ref-font-size-*: 3 of 4 unused",
    "No rule uses 6 variables",
    "14 steps of the palette's scales are not used yet",
  ])
  assert.deepEqual(titles(said(R4.G2)), [
    "--sys-color-on-error-container on --sys-color-error-container: 1 to 1 in .dark, by their names",
    "--sys-color-surface on --comp-tooltip-bg: 1.1 to 1 in .dark, in 1 rule (e.g. .tip)",
    "--sys-color-on-surface-variant on --comp-card-bg: 2.5 to 1 in .dark, in 1 rule (e.g. .card)",
    "--comp-input-placeholder on --sys-color-surface: 2.5 to 1, in 1 rule (e.g. input::placeholder)",
    "--sys-color-on-primary on --comp-badge-bg: 3.5 to 1 in .dark, in 1 rule (e.g. .badge)",
    "--sys-color-on-surface-variant on --sys-color-surface-variant: 4.3 to 1, in 1 rule (e.g. .well)",
    "--comp-badge-bg (#2564eb) is almost --ref-color-blue-600 (#2563eb)",
    "22 variables write out a colour the palette has",
    "--ref-space-*: 5 of 6 unused",
    "--ref-font-size-*: none of its 4 steps is used",
    "--ref-radius-*: none of its 3 steps is used",
    // (Not --sys-color-primary and the others the line above says to make refer to the palette.)
    "No rule uses 3 variables",
    "14 steps of the palette's scales are not used yet",
  ])
})
