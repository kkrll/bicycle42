// Pure layout for the flow map (renderer/flow-layout.ts): main column, side branches, chips for
// skips/cycles, custom positions, orphans, multiple ends, and arrow-key navigation.
import { test } from "node:test"
import assert from "node:assert/strict"
import type { Flow, FlowStep } from "../src/shared/flow"
import {
  FLOW_CARD_W,
  FLOW_GAP_X,
  FLOW_GAP_Y,
  FLOW_SIDE_GAP_Y,
  layoutFlow,
  neighborStep,
} from "../src/renderer/flow-layout"

const step = (id: string, extra: Partial<FlowStep> = {}): FlowStep => ({
  id,
  title: id,
  kind: "screen",
  state: "exists",
  side: false,
  what: id,
  sure: true,
  code: [],
  sketch: [],
  ...extra,
})

const makeFlow = (steps: FlowStep[], links: Flow["links"]): Flow => ({
  title: "Test flow",
  mode: "now",
  summary: "",
  steps,
  links,
  questions: [],
  findings: [],
})

test("main path runs down column 0; side steps sit to the right in the first free slot ordered by source", () => {
  const f = makeFlow(
    [
      step("a"),
      step("b"),
      step("c"),
      // Declared out of source order to verify sorting by source y.
      step("side-b", { side: true }),
      step("side-a", { side: true }),
      step("side-a-2", { side: true }),
      step("deep", { side: true }),
    ],
    [
      { from: "a", to: "b", label: "next" },
      { from: "b", to: "c", label: "then" },
      { from: "b", to: "side-b", label: "err b" },
      { from: "a", to: "side-a", label: "err a 1" },
      { from: "a", to: "side-a-2", label: "err a 2" },
      { from: "side-a", to: "deep", label: "further" },
    ],
  )
  const heights = { a: 100, b: 120, c: 80, "side-a": 90, "side-a-2": 90, "side-b": 90, deep: 70 }
  const l = layoutFlow(f, heights)

  // Main column
  assert.deepEqual(l.pos.a, { x: 0, y: 0 })
  assert.deepEqual(l.pos.b, { x: 0, y: 100 + FLOW_GAP_Y })
  assert.deepEqual(l.pos.c, { x: 0, y: 100 + FLOW_GAP_Y + 120 + FLOW_GAP_Y })

  // Column 1: side-a and side-a-2 first (from a at y=0), then side-b (from b, pushed down past side-a-2)
  const col1 = FLOW_CARD_W + FLOW_GAP_X
  assert.deepEqual(l.pos["side-a"], { x: col1, y: 0 })
  assert.deepEqual(l.pos["side-a-2"], { x: col1, y: 90 + FLOW_SIDE_GAP_Y })
  const afterA2 = 90 + FLOW_SIDE_GAP_Y + 90 + FLOW_SIDE_GAP_Y
  assert.deepEqual(l.pos["side-b"], { x: col1, y: Math.max(l.pos.b!.y, afterA2) })

  // Column 2: deep branches from side-a
  assert.deepEqual(l.pos.deep, { x: 2 * col1, y: 0 })

  // All 6 links are neighbour lines; no chips.
  assert.equal(l.lines.length, 6)
  assert.deepEqual(l.chips, {})
  assert.equal(l.lines.filter((x) => x.kind === "main").length, 2)
  assert.equal(l.lines.filter((x) => x.kind === "side").length, 4)
})

test("back-links, skip-links and cycles become chips on their source card instead of tangled lines", () => {
  const f = makeFlow(
    [
      step("a"),
      step("b"),
      step("c"),
      step("err", { side: true }),
      step("retry", { side: true }),
    ],
    [
      { from: "a", to: "b", label: "step 1" },
      { from: "b", to: "c", label: "step 2" },
      { from: "a", to: "c", label: "skip" },
      { from: "c", to: "a", label: "Escape" },
      { from: "b", to: "err", label: "fails" },
      { from: "err", to: "retry", label: "again" },
      { from: "retry", to: "err", label: "still fails" },
      { from: "err", to: "a", label: "start over" },
    ],
  )
  const l = layoutFlow(f)

  // Neighbour lines: a->b, b->c, b->err, err->retry
  assert.deepEqual(
    l.lines.map((x) => `${x.from}>${x.to}`),
    ["b>err", "err>retry", "a>b", "b>c"],
  )
  // Chips: a->c (skip), c->a (back), err->a (back), retry->err (cycle)
  assert.deepEqual(l.chips.a, [{ from: "a", to: "c", label: "skip" }])
  assert.deepEqual(l.chips.c, [{ from: "c", to: "a", label: "Escape" }])
  assert.deepEqual(l.chips.err, [{ from: "err", to: "a", label: "start over" }])
  assert.deepEqual(l.chips.retry, [{ from: "retry", to: "err", label: "still fails" }])
})

test("copes with orphan side steps, disconnected side cycles, and several ends without overlapping", () => {
  const f = makeFlow(
    [
      step("start"),
      step("end-1", { kind: "end" }),
      step("end-2", { kind: "end" }),
      step("orphan", { side: true }),
      step("cyc-1", { side: true }),
      step("cyc-2", { side: true }),
      step("side-end", { kind: "end", side: true }),
    ],
    [
      { from: "start", to: "end-1", label: "ok" },
      { from: "start", to: "side-end", label: "cancel" },
      // No link between end-1 and end-2; no link into orphan or cyc-1
      { from: "cyc-1", to: "cyc-2", label: "loop" },
      { from: "cyc-2", to: "cyc-1", label: "back" },
    ],
  )
  const heights = { start: 100, "end-1": 60, "end-2": 60, orphan: 80, "cyc-1": 80, "cyc-2": 80, "side-end": 60 }
  const l = layoutFlow(f, heights)

  // Nothing leads to it: it is under the last row, and not beside a step as its branch.
  assert.ok(l.pos.orphan!.y > l.pos["end-2"]!.y + 60, JSON.stringify(l.pos))

  // Every step has finite coordinates.
  for (const s of f.steps) {
    assert.ok(Number.isFinite(l.pos[s.id]?.x) && Number.isFinite(l.pos[s.id]?.y), s.id)
  }
  // Orphan and cyc-1 sit in column 1 without overlapping side-end; cyc-2 sits in column 2.
  assert.equal(l.col.orphan, 1)
  assert.equal(l.col["cyc-1"], 1)
  assert.equal(l.col["cyc-2"], 2)
  const col1Steps = ["side-end", "orphan", "cyc-1"].sort((a, b) => l.pos[a]!.y - l.pos[b]!.y)
  for (let i = 1; i < col1Steps.length; i++) {
    const prev = col1Steps[i - 1]!
    const cur = col1Steps[i]!
    assert.ok(l.pos[cur]!.y >= l.pos[prev]!.y + heights[prev as keyof typeof heights], `${cur} below ${prev}`)
  }
  // Disconnected cycle's back edge is a chip, not an infinite loop.
  assert.deepEqual(l.chips["cyc-2"], [{ from: "cyc-2", to: "cyc-1", label: "back" }])
  // Unlinked consecutive main steps end-1 and end-2 have no line between them.
  assert.ok(!l.lines.some((x) => x.from === "end-1" && x.to === "end-2"))
})

test("respects reviewer-placed positions (`at`) and live drag overrides, and updates bounds and lines", () => {
  const f = makeFlow(
    [
      step("a", { at: { x: -120, y: -40 } }),
      step("b"),
      step("side", { side: true }),
    ],
    [
      { from: "a", to: "b", label: "go" },
      { from: "a", to: "side", label: "alt" },
    ],
  )
  const l = layoutFlow(f, { a: 100, b: 100, side: 100 })
  assert.deepEqual(l.pos.a, { x: -120, y: -40 })
  assert.equal(l.bounds.x, -120)
  assert.equal(l.bounds.y, -40)

  // Live drag override beats `at`, and dragging side left of source still produces a valid SVG path.
  const dragged = layoutFlow(f, { a: 100, b: 100, side: 100 }, { side: { x: -400, y: 20 } })
  assert.deepEqual(dragged.pos.side, { x: -400, y: 20 })
  const sideLine = dragged.lines.find((x) => x.kind === "side")!
  assert.ok(sideLine.d.includes("C"), "falls back to smooth curve when target is dragged left of source")
})

test("arrow-key navigation moves along main path, into side branches, and back", () => {
  const f = makeFlow(
    [
      step("a"),
      step("b"),
      step("side-a", { side: true }),
      step("side-b", { side: true }),
    ],
    [
      { from: "a", to: "b", label: "next" },
      { from: "a", to: "side-a", label: "alt a" },
      { from: "b", to: "side-b", label: "alt b" },
    ],
  )
  const l = layoutFlow(f, { a: 100, b: 100, "side-a": 100, "side-b": 100 })
  assert.equal(neighborStep(l, "a", "down"), "b")
  assert.equal(neighborStep(l, "b", "up"), "a")
  assert.equal(neighborStep(l, "a", "right"), "side-a")
  assert.equal(neighborStep(l, "side-a", "left"), "a")
  assert.equal(neighborStep(l, "side-a", "down"), "side-b")
  assert.equal(neighborStep(l, "side-b", "up"), "side-a")
  assert.equal(neighborStep(l, "a", "up"), undefined)
})

test("a line is straight wherever the cards let it be, square-cornered with a bend where not, and none between two that touch", () => {
  const f = makeFlow(
    [step("a"), step("b", { at: { x: 90, y: 260 } }), step("side", { side: true }), step("low", { side: true })],
    [
      { from: "a", to: "b", label: "" },
      { from: "a", to: "side", label: "" },
      { from: "a", to: "low", label: "" },
    ],
  )
  const line = (l: ReturnType<typeof layoutFlow>, to: string) => l.lines.find((x) => x.to === to)!
  const l = layoutFlow(f, { a: 180, b: 180, side: 90, low: 180 })
  assert.match(line(l, "side").d, /^M[\d.]+ [\d.]+H[\d.]+$/, "across, though the two cards are not as tall")
  assert.match(line(l, "low").d, /^M[^CL]+H[^CL]+V[^CL]+H[\d.]+$/, "across, down and across")
  assert.match(line(l, "b").d, /^M[^CL]+V[^CL]+H[^CL]+V[\d.]+$/, "down, across and down")
  const touching = layoutFlow(f, { a: 180, b: 180, side: 90, low: 180 }, { side: { x: FLOW_CARD_W + 4, y: 0 } })
  assert.equal(line(touching, "side").d, "")
  assert.equal(line(touching, "side").head, "")
})

test("the whole map as pills: no higher than their titles, lines from each one's own right, places of cards let be", () => {
  const f = makeFlow(
    [step("a", { at: { x: 500, y: 900 } }), step("b"), step("side", { side: true })],
    [
      { from: "a", to: "b", label: "" },
      { from: "a", to: "side", label: "" },
    ],
  )
  const l = layoutFlow(f, { a: 300, b: 300, side: 300 }, undefined, { a: 90, b: 120, side: 100 })
  assert.deepEqual(l.pos.a, { x: 0, y: 0 })
  assert.deepEqual(l.pos.b, { x: 0, y: 56 })
  assert.deepEqual(l.heights, { a: 28, b: 28, side: 28 })
  assert.match(l.lines.find((x) => x.to === "side")!.d, /^M90 14\.5H[\d.]+$/)
  assert.equal(l.bounds.width, l.pos.side!.x + 100)
})

test("among the pills, a branch goes down clear of every pill of its own column", () => {
  const f = makeFlow(
    [step("a"), step("long"), step("c"), step("s1", { side: true }), step("s2", { side: true }), step("s3", { side: true })],
    [
      { from: "a", to: "long", label: "" },
      { from: "long", to: "c", label: "" },
      { from: "a", to: "s1", label: "" },
      { from: "a", to: "s2", label: "" },
      { from: "a", to: "s3", label: "" },
    ],
  )
  const l = layoutFlow(f, {}, undefined, { a: 60, long: 208, c: 90, s1: 90, s2: 90, s3: 90 })
  const trunk = Number(/Q([\d.]+) /.exec(l.lines.find((x) => x.to === "s3")!.d)![1])
  assert.ok(trunk > l.pos.long!.x + 208 && trunk < l.pos.s3!.x, `${trunk}`)
})

test("a step's branches leave from one dot and its next step's line from another; lines keep their ids as cards move", () => {
  const f = makeFlow(
    [step("a"), step("b"), step("s1", { side: true }), step("s2", { side: true })],
    [
      { from: "a", to: "s1", label: "" },
      { from: "a", to: "b", label: "" },
      { from: "a", to: "s2", label: "" },
    ],
  )
  const h = { a: 180, b: 180, s1: 180, s2: 180 }
  const l = layoutFlow(f, h)
  assert.deepEqual(l.ports, {
    a: [
      { kind: "side", at: { x: FLOW_CARD_W, y: 60.5 }, to: ["s1", "s2"] },
      { kind: "main", at: { x: 24.5, y: 180 }, to: ["b"] },
    ],
  })
  // (Up against the card it comes from, a step has no line, and the dot is the other one's.)
  const moved = layoutFlow(f, h, { s1: { x: FLOW_CARD_W + 4, y: 0 } })
  assert.deepEqual(moved.ports.a!.find((p) => p.kind === "side")!.to, ["s2"])
  assert.deepEqual(moved.lines.map((x) => x.id), l.lines.map((x) => x.id))
  assert.equal(new Set(l.lines.map((x) => x.id)).size, 3)
})
