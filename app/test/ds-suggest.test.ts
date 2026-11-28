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
