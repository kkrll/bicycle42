// The picker's colour maths (src/renderer/colour.ts): sRGB to OKLCH and back, what sRGB can show,
// and a colour written in each notation.
//
//   node scripts/build.mjs --tests && node --test dist/test/colour.test.cjs
import { test } from "node:test"
import assert from "node:assert/strict"
import { NOTATIONS, fromOklch, inSrgb, intoSrgb, maxChroma, notationOf, rgbOfLch, toOklch, write, writeBare, type Rgb } from "../src/renderer/colour"
import { lchOfCss } from "../src/renderer/colour-dom"

const rgb = (hex: string): Rgb => ({ r: parseInt(hex.slice(1, 3), 16) / 255, g: parseInt(hex.slice(3, 5), 16) / 255, b: parseInt(hex.slice(5, 7), 16) / 255, a: 1 })

test("a colour goes to OKLCH and comes back the same hex", () => {
  for (const hex of ["#b1a79f", "#99afb0", "#767584", "#000000", "#ffffff", "#ff0000", "#3b4d22", "#fffaa0"]) assert.equal(write("hex", toOklch(rgb(hex))), hex)
})

test("known colours have their OKLCH numbers; a grey has no chroma", () => {
  const red = toOklch(rgb("#ff0000"))
  assert.ok(Math.abs(red.l - 0.628) < 0.001 && Math.abs(red.c - 0.2577) < 0.001 && Math.abs(red.h - 29.23) < 0.05, JSON.stringify(red))
  assert.deepEqual(toOklch(rgb("#808080")).c, 0)
  assert.ok(Math.abs(toOklch(rgb("#ffffff")).l - 1) < 1e-6)
})

test("what sRGB can't show is brought in by its chroma alone: the lightness and the hue stay", () => {
  const o = { l: 0.7, c: 0.35, h: 145 }
  assert.equal(inSrgb(fromOklch(o)), false)
  const back = toOklch(intoSrgb(o))
  assert.ok(Math.abs(back.l - o.l) < 0.01 && Math.abs(back.h - o.h) < 1 && back.c < o.c, JSON.stringify(back))
  assert.ok(Math.abs(back.c - maxChroma(o.l, o.h)) < 0.003)
})

test("each notation says the colour; the alpha only when it is not 1", () => {
  const o = toOklch(rgb("#b1a79f"))
  assert.equal(write("rgb", o), "rgb(177 167 159)")
  assert.equal(write("hex", o, 0.5), "#b1a79f80")
  assert.match(write("hsl", o), /^hsl\(26\.7 10\.3% 65\.9%\)$/)
  assert.match(write("hwb", o), /^hwb\(26\.7 62\.4% 30\.6%\)$/)
  assert.match(write("oklch", o, 0.25), /^oklch\(0\.73\d{0,2} 0\.01\d{0,2} \d+(\.\d{1,2})? \/ 0\.25\)$/)
  for (const n of NOTATIONS) assert.equal(notationOf(write(n, o)), n)
  assert.equal(notationOf("rebeccapurple"), "hex")
})

// (What the picker does when a notation is clicked on a colour nobody touched: the colour is
// written in it, and the page reads that back.)
test("a colour written as OKLCH or OKLAB reads back the same, to one part in 255", () => {
  const nums = (s: string) => s.slice(s.indexOf("(") + 1, -1).split(" ").map(Number)
  const bytes = (c: Rgb) => [c.r, c.g, c.b].map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255))
  const worst = { oklch: 0, oklab: 0 }
  const changed = { oklch: 0, oklab: 0 }
  let all = 0
  for (let r = 0; r < 256; r += 5)
    for (let g = 0; g < 256; g += 5)
      for (let b = 0; b < 256; b += 5) {
        all++
        const o = toOklch({ r: r / 255, g: g / 255, b: b / 255, a: 1 })
        const [l, c, h] = nums(write("oklch", o))
        const [l2, a2, b2] = nums(write("oklab", o))
        const back = {
          oklch: bytes(fromOklch({ l: l!, c: c!, h: h! })),
          oklab: bytes(fromOklch({ l: l2!, c: Math.hypot(a2!, b2!), h: (Math.atan2(b2!, a2!) * 180) / Math.PI })),
        }
        for (const k of ["oklch", "oklab"] as const) {
          const d = Math.max(Math.abs(back[k][0]! - r), Math.abs(back[k][1]! - g), Math.abs(back[k][2]! - b))
          if (d) changed[k]++
          worst[k] = Math.max(worst[k], d)
        }
      }
  assert.ok(worst.oklch <= 1 && worst.oklab <= 1, JSON.stringify(worst))
  assert.ok(changed.oklch / all < 0.01 && changed.oklab / all < 0.01, JSON.stringify({ changed, all }))
  console.log(`round trip of ${all} colours: oklch ${changed.oklch} changed (worst ${worst.oklch}), oklab ${changed.oklab} changed (worst ${worst.oklab})`)
  assert.equal(write("oklch", { l: 0.5, c: 0.2, h: 240 }), "oklch(0.5 0.2 240)")
})

test("only the numbers, as a bare variable holds them, and never an alpha", () => {
  assert.equal(writeBare("hsl", false, toOklch(rgb("#ffffff"))), "0 0% 100%")
  assert.equal(writeBare("rgb", true, toOklch(rgb("#0f172a"))), "15, 23, 42")
  assert.equal(writeBare("rgb", false, toOklch(rgb("#0f172a"))), "15 23 42")
  assert.equal(writeBare("oklch", false, { l: 0.5, c: 0.2, h: 240 }), "0.5 0.2 240")
  assert.equal(writeBare("hsl", true, toOklch(rgb("#0f172a"))), "222.2, 47.4%, 11.2%")
})

test("a colour the page's engine read is its sRGB, with its alpha; out of sRGB, brought in", () => {
  const o = toOklch(rgb("#b1a79f"))
  const c = rgbOfLch([o.l, o.c, o.h, 0.5])
  assert.deepEqual([c.r, c.g, c.b].map((x) => Math.round(x * 255)), [177, 167, 159])
  assert.equal(c.a, 0.5)
  assert.ok(inSrgb(rgbOfLch([0.7, 0.35, 145, 1])))
})

test("lchOfCss fast-paths #hex (3/4/6/8) and rgb()/rgba() without touching the DOM", () => {
  // Without globalThis.document, any DOM probe access throws: proves pure-JS fast-path handles all of these.
  const red = lchOfCss("#f00")!
  const red6 = lchOfCss("#ff0000")!
  const red8 = lchOfCss("#ff000080")!
  const red4 = lchOfCss("#f008")!
  assert.deepEqual(red, red6)
  assert.ok(Math.abs(red[0] - 0.628) < 0.001 && Math.abs(red[1] - 0.2577) < 0.001 && Math.abs(red[2] - 29.23) < 0.05 && red[3] === 1)
  assert.ok(Math.abs(red8[3] - 128 / 255) < 1e-6)
  assert.ok(Math.abs(red4[3] - 136 / 255) < 1e-6)

  // Grey chroma is zeroed (< 2e-4 -> 0), matching Chromium's probe normalization.
  const grey = lchOfCss("#808080")!
  assert.equal(grey[1], 0)
  assert.equal(grey[2], 0)
  assert.equal(grey[3], 1)

  // Legacy comma and modern space/slash rgb()/rgba() syntaxes (with numbers, percentages, and clamping).
  const cases: Array<[string, number, number]> = [
    ["rgb(255, 0, 0)", red[0], 1],
    ["rgba(255, 0, 0, 0.5)", red[0], 0.5],
    ["rgb(100%, 0%, 0%)", red[0], 1],
    ["rgba(100%, 0%, 0%, 25%)", red[0], 0.25],
    ["rgb(255 0 0)", red[0], 1],
    ["rgb(255 0 0 / 50%)", red[0], 0.5],
    ["rgba(100% 0 0% / 0.75)", red[0], 0.75],
    ["rgb(300, -10, 0)", red[0], 1],
    ["rgba(255, 0, 0, 1.5)", red[0], 1],
    ["rgba(255, 0, 0, -0.5)", red[0], 0],
  ]
  for (const [input, expectedL, expectedA] of cases) {
    const out = lchOfCss(input)
    assert.ok(out, input)
    assert.ok(Math.abs(out[0] - expectedL) < 1e-6 && Math.abs(out[3] - expectedA) < 1e-6, `${input}: ${JSON.stringify(out)}`)
  }

  // var() and currentcolor return null without touching the DOM.
  assert.equal(lchOfCss("var(--primary)"), null)
  assert.equal(lchOfCss("currentColor"), null)
  assert.equal(lchOfCss("   "), null)

  // Invalid rgb/hex forms must NOT match the fast-path (they fall through to the DOM probe).
  let probeReads = 0
  const prevDoc = globalThis.document
  const prevGcs = globalThis.getComputedStyle
  try {
    const fakeEl = {
      setAttribute() {},
      style: { cssText: "", color: "" },
    }
    ;(globalThis as any).document = {
      createElement: () => fakeEl,
      documentElement: { append() {} },
    }
    ;(globalThis as any).getComputedStyle = () => {
      probeReads++
      return { color: "" }
    }
    for (const invalid of ["#12", "#12345", "#gggggg", "rgb(255, 0)", "rgb(255, 50%, 0)", "rgb(255, 0 0)", "rgb(255 0 0, 0.5)", "rgb(255, 0, 0 / 0.5)", "rgb(255 0 0 0.5)", "rgb(255. 0 0)", "rgba(10,30,55,1.%)"]) {
      const before = probeReads
      assert.equal(lchOfCss(invalid), null, invalid)
      assert.equal(probeReads, before + 1, `${invalid} should fall through to DOM probe`)
    }
  } finally {
    ;(globalThis as any).document = prevDoc
    ;(globalThis as any).getComputedStyle = prevGcs
  }
})
