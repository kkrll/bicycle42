// The board (src/main/board.ts, its layout in src/renderer/board-layout.ts) and the controller's
// side of it (openBoard, closeBoard, setBoardBounds in src/main/core.ts), with boards that are no
// views: what panes are asked for, in which session, and what becomes of the page when one is
// picked.
//
//   node scripts/build.mjs --tests && node scripts/unit.mjs dist/test/board.test.cjs
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fitOf, follow } from "../src/main/board"
import { boardPanes } from "../src/main/core"
import { boardLayout } from "../src/renderer/board-layout"
import { BOARD_MAX } from "../src/shared/types"
import { testShell } from "./stubs/host"

test("a pane that went somewhere takes the others to the same path, query and hash at their own origin", () => {
  assert.equal(follow("http://localhost:5173/", "http://localhost:5173/pricing?plan=pro#faq"), "http://localhost:5173/pricing?plan=pro#faq")
  assert.equal(follow("http://localhost:4001/", "http://localhost:4000/pricing"), "http://localhost:4001/pricing")
  assert.equal(follow("not an address", "http://localhost:4000/pricing"), undefined)
})

test("a pane's page is laid out at its width and drawn smaller to fit its box, never larger", () => {
  assert.deepEqual(fitOf(1280, { width: 640, height: 400 }), { scale: 0.5, layout: { width: 1280, height: 800 } })
  assert.deepEqual(fitOf(402, { width: 804, height: 900 }), { scale: 1, layout: { width: 402, height: 900 } })
})

test("the layout puts phones and desktops in the rows that give the pages the most room, each box at its aspect, inside the room", () => {
  const phone = 402 / 812
  const desk = 16 / 10
  const room = { width: 1000, height: 800 }
  const boxes = boardLayout([phone, desk, phone, desk], room, 12, 30)
  assert.equal(boxes.length, 4)
  // Two rows (light, then dark), not four in one.
  assert.equal(boxes[0]!.y, boxes[1]!.y)
  assert.ok(boxes[2]!.y > boxes[0]!.y + boxes[0]!.height)
  for (const [i, b] of boxes.entries()) {
    assert.ok(b.x >= 0 && b.y >= 30 && b.x + b.width <= room.width && b.y + b.height <= room.height, `box ${i} in the room`)
    const aspect = [phone, desk, phone, desk][i]!
    assert.ok(Math.abs(b.width / b.height - aspect) < 0.02, `box ${i} at its aspect`)
  }
  // No two overlap.
  for (let i = 0; i < 4; i++)
    for (let j = i + 1; j < 4; j++) {
      const a = boxes[i]!
      const b = boxes[j]!
      assert.ok(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, `${i} and ${j} apart`)
    }
  assert.deepEqual(boardLayout([], room), [])
  assert.deepEqual(boardLayout([1], { width: 0, height: 0 }), [])
})

test("the panes the window asks for are checked: web addresses only, http:// added, widths kept sane, four at most", () => {
  assert.deepEqual(boardPanes([{ label: " A ", address: "localhost:5173/x", width: 390.4, theme: "dark" }]), [{ label: "A", address: "http://localhost:5173/x", width: 390, theme: "dark" }])
  assert.deepEqual(boardPanes([{ address: "https://example.com", width: 10, theme: "sepia" }]), [{ label: "Pane 1", address: "https://example.com", width: 240 }])
  assert.throws(() => boardPanes([{ address: "file:///etc/passwd" }]), /no web address/)
  assert.throws(() => boardPanes([{ address: "javascript:alert(1)" }]), /no web address/)
  assert.throws(() => boardPanes("nope"), /list of panes/)
  assert.equal(boardPanes(Array.from({ length: 9 }, () => ({ address: "localhost:1" }))).length, BOARD_MAX)
})

function shell() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-board-"))
  const quiet = { log: console.log, warn: console.warn }
  if (!process.env.V) console.log = console.warn = () => {}
  const s = testShell(dir, { board: true })
  return { s, done: () => (Object.assign(console, quiet), s.core.dispose().then(() => fs.rmSync(dir, { recursive: true, force: true }))) }
}

test("the board of the open page is it four ways, a phone's and a desktop's, light and dark, in the page's session; closing it ends its panes", async () => {
  const { s, done } = shell()
  try {
    await assert.rejects(Promise.resolve().then(() => s.core.commands.openBoard()), /Open a page first/)
    s.page.load("http://localhost:5173/pricing")
    await s.core.commands.openBoard()
    assert.equal(s.boards.length, 1)
    const b = s.boards[0]!
    assert.deepEqual(
      b.panes.map((p) => [p.address, p.width! <= 600 ? "phone" : "desktop", p.theme]),
      [
        ["http://localhost:5173/pricing", "phone", "light"],
        ["http://localhost:5173/pricing", "desktop", "light"],
        ["http://localhost:5173/pricing", "phone", "dark"],
        ["http://localhost:5173/pricing", "desktop", "dark"],
      ],
    )
    assert.equal(b.partition, s.page.partition)
    assert.equal(s.core.snapshot().board?.panes.length, 4)
    // Where the window puts them, at its zoom.
    s.core.commands.setBoardBounds([{ x: 10, y: 20, width: 300, height: 400 }, null, { x: 1, y: 2, width: 0, height: 5 }])
    assert.deepEqual(b.bounds.at(-1), [{ x: 10, y: 20, width: 300, height: 400 }, null, null])
    // Esc in a pane.
    b.key()
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(b.disposed, true)
    assert.equal(s.core.snapshot().board, undefined)
    // Opened again, it is a new one; the window's last place for the panes is used at once.
    await s.core.commands.openBoard([{ label: "Take 1", address: "localhost:4001" }, { label: "Take 2", address: "localhost:4002" }])
    assert.equal(s.boards.length, 2)
    assert.deepEqual(s.boards[1]!.panes.map((p) => p.address), ["http://localhost:4001", "http://localhost:4002"])
    assert.equal(s.boards[1]!.bounds.length, 1)
  } finally {
    await done()
  }
})

test("a pane picked becomes the page under review: its address, a phone's or a desktop's as it was laid out, scrolled where it was", async () => {
  const { s, done } = shell()
  try {
    s.page.load("http://localhost:5173/")
    await s.core.commands.openBoard([
      { label: "Phone", address: "http://localhost:5173/about", width: 402 },
      { label: "Desktop", address: "http://localhost:5173/", width: 1280 },
    ])
    s.boards[0]!.scrolls[0] = 0.75
    s.page.calls.length = 0
    await s.core.commands.closeBoard(0)
    assert.equal(s.boards[0]!.disposed, true)
    assert.equal(s.core.snapshot().page.device, "phone")
    assert.deepEqual(s.page.calls.filter(([k]) => k === "load" || k === "scroll"), [["load", "http://localhost:5173/about"], ["scroll", 0.75]])
    // Closed without a pick: the page is left as it is.
    await s.core.commands.openBoard()
    s.page.calls.length = 0
    await s.core.commands.closeBoard()
    assert.deepEqual(s.page.calls.filter(([k]) => k === "load" || k === "scroll" || k === "device"), [])
  } finally {
    await done()
  }
})
