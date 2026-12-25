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
import { fitOf, follow, otherPages, sharper, wanted } from "../src/main/board"
import { boardPanes, boardRows } from "../src/main/core"
import { canvasLayout, fitCamera, liveRects, onScreen, zoomAt, LIVE_ZOOM, ROW_HEAD } from "../src/renderer/board-layout"
import { BOARD_FRAMES, BOARD_LIVE, BOARD_SHOW, boardShowOf, frameSize, pageWays } from "../src/shared/types"
import { testShell } from "./stubs/host"

test("a pane that went somewhere takes the others to the same path, query and hash at their own origin", () => {
  assert.equal(follow("http://localhost:5173/", "http://localhost:5173/pricing?plan=pro#faq"), "http://localhost:5173/pricing?plan=pro#faq")
  assert.equal(follow("http://localhost:4001/", "http://localhost:4000/pricing"), "http://localhost:4001/pricing")
  assert.equal(follow("not an address", "http://localhost:4000/pricing"), undefined)
})

test("a frame's page is laid out at its width and drawn at the canvas's zoom, smaller or larger", () => {
  assert.deepEqual(fitOf(1280, { width: 640, height: 400 }), { scale: 0.5, layout: { width: 1280, height: 800 } })
  assert.deepEqual(fitOf(402, { width: 804, height: 900 }), { scale: 2, layout: { width: 402, height: 450 } })
})

test("the canvas: rows top to bottom in the order they first come, each frame at its own size left to right under its row's name", () => {
  const l = canvasLayout([
    { row: "This page", width: 402, height: 812 },
    { row: "This page", width: 1280, height: 800 },
    { row: "Pages", width: 1280, height: 800 },
    { row: "This page", width: 402, height: 812 },
  ])
  assert.deepEqual(
    l.rows.map((r) => r.name),
    ["This page", "Pages"],
  )
  const [a, b, c, d] = l.frames as [any, any, any, any]
  assert.deepEqual([a.width, a.height, b.width, c.width], [402, 812, 1280, 1280])
  assert.equal(a.y, ROW_HEAD)
  assert.equal(b.y, a.y)
  assert.equal(d.y, a.y)
  assert.ok(b.x > a.x + a.width && d.x > b.x + b.width, "left to right, apart")
  assert.ok(c.y > a.y + 812, "the second row below the tallest of the first")
  assert.equal(l.bounds.width, d.x + d.width)
  // A frame's size when none is said: a desktop's, 16 by 10.
  assert.deepEqual(frameSize({}), { width: 1280, height: 800 })
})

test("the camera: fit shows it all inside the room, a zoom keeps the point under the pointer where it is", () => {
  const room = { width: 1000, height: 600 }
  const r = { x: 0, y: 0, width: 4000, height: 2000 }
  const c = fitCamera(r, room, 20)
  const s = onScreen(r, c)
  assert.ok(s.x >= 19.9 && s.y >= 19.9 && s.x + s.width <= 980.1 && s.y + s.height <= 580.1)
  assert.equal(fitCamera({ x: 0, y: 0, width: 100, height: 100 }, room).zoom, 1, "never larger than life")
  const z = zoomAt({ x: 10, y: 20, zoom: 0.5 }, 1, { x: 300, y: 200 })
  // The canvas point under (300, 200) before: ((300-10)/0.5, (200-20)/0.5) = (580, 360).
  assert.deepEqual(onScreen({ x: 580, y: 360, width: 0, height: 0 }, z), { x: 300, y: 200, width: 0, height: 0 })
})

test("at rest, the frames nearest the middle that the room shows whole across, from their top, and large enough to read go live, the cap at most", () => {
  const room = { width: 1200, height: 800 }
  // Six desktops in a row.
  const frames = Array.from({ length: 6 }, (_, i) => ({ x: i * 1344, y: 72, width: 1280, height: 800 }))
  // Zoomed out to see all six: too small to read, all pictures.
  const far = fitCamera({ x: 0, y: 0, width: 6 * 1344, height: 872 }, room)
  assert.ok(far.zoom < LIVE_ZOOM)
  assert.deepEqual(liveRects(frames, far, room, BOARD_LIVE), [null, null, null, null, null, null])
  // At 30%, centred on the third and fourth: the four whole ones nearest the middle, at most the cap.
  const c = { zoom: 0.3, x: 600 - 3 * 1344 * 0.3, y: 100 }
  const live = liveRects(frames, c, room, 2)
  assert.equal(live.filter(Boolean).length, 2)
  assert.ok(live[2] && live[3], JSON.stringify(live))
  const all = liveRects(frames, c, room, BOARD_LIVE)
  for (const [i, r] of all.entries()) if (r) assert.ok(r.x >= 0 && r.x + r.width <= room.width, `frame ${i} whole across`)
  // Its bottom cut by the room: live, as tall as the room shows.
  const tall = liveRects([{ x: 0, y: 0, width: 400, height: 2000 }], { x: 10, y: 10, zoom: 1 }, room, 4)[0]
  assert.deepEqual(tall, { x: 10, y: 10, width: 400, height: 790 })
  // A whole frame goes before one cut at the bottom, though that one is nearer the middle.
  const two = liveRects(
    [
      { x: 0, y: 0, width: 300, height: 300 },
      { x: 450, y: 600, width: 300, height: 600 },
    ],
    { x: 0, y: 0, zoom: 1 },
    room,
    1,
  )
  assert.ok(two[0] && !two[1], JSON.stringify(two))
  // Its top above the room: a picture.
  assert.deepEqual(liveRects([{ x: 0, y: 0, width: 400, height: 2000 }], { x: 10, y: -10, zoom: 1 }, room, 4), [null])
})

test("the board holds the cap: the first BOARD_LIVE frames the window asks for, in order, the rest pictures", () => {
  const at = (x: number) => ({ x, y: 0, width: 100, height: 100 })
  assert.deepEqual(
    wanted([at(0), null, at(2), at(3), at(4), at(5), at(6)], 8).map((r) => r?.x ?? null),
    [0, null, 2, 3, 4, null, null, null],
  )
  assert.deepEqual(wanted([], 2), [null, null])
})

test("a frame shown again is pictured again only when shown larger than its picture, or more of its height in sight", () => {
  const frame = { width: 1280, height: 800 }
  const at = (width: number, height = (width * 800) / 1280) => ({ x: 0, y: 0, width, height })
  // Shown at the size it was pictured: none (an unchanged rest takes no pictures).
  assert.equal(sharper({ width: 640, cover: 1 }, at(640), 1, frame), false)
  assert.equal(sharper({ width: 1280, cover: 1 }, at(640), 2, frame), false)
  // Smaller: none.
  assert.equal(sharper({ width: 640, cover: 1 }, at(400), 1, frame), false)
  // Larger (or on a sharper screen): again.
  assert.equal(sharper({ width: 640, cover: 1 }, at(900), 1, frame), true)
  assert.equal(sharper({ width: 640, cover: 1 }, at(640), 2, frame), true)
  // A picture as wide as pictures are kept is wide enough at any size.
  assert.equal(sharper({ width: 1440, cover: 1 }, at(1440), 2, frame), false)
  // Its bottom was cut, and more is in sight now: again.
  assert.equal(sharper({ width: 640, cover: 0.5 }, at(640), 1, frame), true)
  assert.equal(sharper({ width: 640, cover: 0.5 }, at(640, 200), 1, frame), false)
  // None yet: one.
  assert.equal(sharper(undefined, at(100), 1, frame), true)
})

test("the site's other pages: same-origin links to other paths, each once, a few at most, as desktops in their row", () => {
  const pages = otherPages("http://localhost:5173/", [
    { href: "http://localhost:5173/", text: "Home" },
    { href: "http://localhost:5173/pricing#plans", text: "Pricing" },
    { href: "http://localhost:5173/pricing/", text: "Pricing again" },
    { href: "https://elsewhere.com/x", text: "Out" },
    { href: "http://localhost:5173/brochure.pdf", text: "PDF" },
    { href: "http://localhost:5173/about", text: "   " },
    { href: "mailto:a@b.c", text: "Mail" },
  ])
  assert.deepEqual(pages, [
    { label: "Pricing", address: "http://localhost:5173/pricing", width: 1280, row: "Pages" },
    { label: "/about", address: "http://localhost:5173/about", width: 1280, row: "Pages" },
  ])
  const many = Array.from({ length: 30 }, (_, i) => ({ href: `/p${i}`, text: `P${i}` }))
  assert.ok(otherPages("http://localhost:5173/", many).length < many.length)
  assert.equal(otherPages("http://localhost:5173/", many, 3).length, 3)
})

// Caught 2026-12-06: `host:port` was read as having a scheme, and good addresses were refused.
test("the frames the window asks for are checked: web addresses only, http:// added, widths kept sane, a most", () => {
  assert.deepEqual(boardPanes([{ label: " A ", address: "localhost:5173/x", width: 390.4, theme: "dark" }]), [{ label: "A", address: "http://localhost:5173/x", width: 390, theme: "dark" }])
  assert.deepEqual(boardPanes([{ address: "https://example.com", width: 10, theme: "sepia" }]), [{ label: "Pane 1", address: "https://example.com", width: 240 }])
  assert.throws(() => boardPanes([{ address: "file:///etc/passwd" }]), /no web address/)
  assert.throws(() => boardPanes([{ address: "javascript:alert(1)" }]), /no web address/)
  assert.throws(() => boardPanes("nope"), /list of panes/)
  assert.equal(boardPanes(Array.from({ length: 99 }, () => ({ address: "localhost:1" }))).length, BOARD_FRAMES)
})

test("what the board shows of the open page: a frame for each chosen size in each chosen theme; a choice that can't be read is the default's", () => {
  const phone = { name: "iPhone 18 Pro", width: 402, height: 874 }
  const labels = (show: unknown) => pageWays("http://localhost:5173/", phone, boardShowOf(show)).map((p) => `${p.label} ${p.width}`)
  // Nothing chosen: a phone and a desktop, light and dark, as before there was a choice.
  assert.deepEqual(labels(undefined), ["iPhone 18 Pro · light 402", "Desktop · light 1280", "iPhone 18 Pro · dark 402", "Desktop · dark 1280"])
  // The lists' own order, whatever order was chosen in; the phone is the one in use, with its height.
  assert.deepEqual(labels({ themes: ["dark"], sizes: ["Wide", "Tablet", "Phone"] }), ["iPhone 18 Pro · dark 402", "Tablet · dark 768", "Wide · dark 1440"])
  assert.equal(pageWays("http://localhost:5173/", phone, boardShowOf({ themes: ["dark"], sizes: ["Phone"] }))[0]!.height, 874)
  assert.equal(pageWays("http://localhost:5173/", phone, BOARD_SHOW).every((p) => p.row === "This page"), true)
  // Names that are no size's or theme's are dropped; a list left empty is the default's.
  assert.deepEqual(boardShowOf({ themes: ["sepia"], sizes: ["Desktop", "Watch"] }), { themes: ["light", "dark"], sizes: ["Desktop"] })
  assert.deepEqual(boardShowOf("nope"), BOARD_SHOW)
})

test("the board's rows: what was asked for first (the row of takes, or a list as a row of its own), the open page four ways, then the ready takes", () => {
  const four = [{ label: "Desktop · light", address: "http://localhost:5173/", width: 1280, row: "This page" }]
  const ready = [
    { label: "Take 1 · Claude", address: "http://localhost:4001" },
    { label: "Take 2 · Codex", address: "http://localhost:4002" },
  ]
  // Opened plainly with takes ready: the page, then a row of takes.
  assert.deepEqual(
    boardRows([], four, ready).map((p) => [p.row, p.label]),
    [
      ["This page", "Desktop · light"],
      ["Takes", "Take 1 · Claude"],
      ["Takes", "Take 2 · Codex"],
    ],
  )
  // From the takes row's "Side by side": the takes first, once.
  assert.deepEqual(
    boardRows({ takes: true }, four, ready).map((p) => [p.row, p.label]),
    [
      ["Takes", "Take 1 · Claude"],
      ["Takes", "Take 2 · Codex"],
      ["This page", "Desktop · light"],
    ],
  )
  // A list that happens to be at the takes' addresses is still a list: nothing is guessed from them.
  assert.deepEqual(
    boardRows(ready, four, ready).map((p) => p.row),
    ["Side by side", "Side by side", "This page", "Takes", "Takes"],
  )
  // Any other list: a row of its own.
  assert.deepEqual(
    boardRows([{ label: "X", address: "http://localhost:9000/" }], four, []).map((p) => p.row),
    ["Side by side", "This page"],
  )
})

function shell() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-board-"))
  const quiet = { log: console.log, warn: console.warn }
  if (!process.env.V) console.log = console.warn = () => {}
  const s = testShell(dir, { board: true })
  return { s, done: () => (Object.assign(console, quiet), s.core.dispose().then(() => fs.rmSync(dir, { recursive: true, force: true }))) }
}

// Caught 2026-12-06: `host:port` was read as having a scheme, and the board did not open.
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
    // Where the window puts them, at its zoom, said of this board only.
    const id = s.core.snapshot().board!.id
    s.core.commands.setBoardBounds({ board: id, moving: false, live: [{ x: 10, y: 20, width: 300, height: 400 }, null, { x: 1, y: 2, width: 0, height: 5 }] })
    assert.deepEqual(b.bounds.at(-1), { moving: false, live: [{ x: 10, y: 20, width: 300, height: 400 }, null, null] })
    s.core.commands.setBoardBounds({ board: "another", moving: true, live: [] })
    assert.equal(b.bounds.length, 1, "what is said of another board's canvas is not this one's")
    // At rest with no frame large enough to be live is said as at rest, not as moving.
    s.core.commands.setBoardBounds({ board: id, moving: false, live: [null, null, null, null] })
    assert.deepEqual(b.bounds.at(-1), { moving: false, live: [null, null, null, null] })
    s.core.commands.setBoardBounds({ board: id, moving: true, live: [{ x: 1, y: 1, width: 9, height: 9 }] })
    assert.deepEqual(b.bounds.at(-1), { moving: true, live: [] })
    assert.equal(b.discover, true, "the site's other pages are looked for from the open page")
    assert.ok(b.panes.every((p) => p.row === "This page"))
    // More frames asked live than can be: the controller passes them on, the board holds the cap
    // (`wanted`, below).
    s.core.commands.addBoardFrame({ label: "Pricing", address: "localhost:5173/pricing", width: 1280 })
    s.core.commands.addBoardFrame({ label: "About", address: "localhost:5173/about", width: 390 })
    assert.deepEqual(s.core.snapshot().board?.panes.map((p) => p.row), ["This page", "This page", "This page", "This page", "Added", "Added"])
    const at = (x: number) => ({ x, y: 0, width: 100, height: 100 })
    s.core.commands.setBoardBounds({ board: id, moving: false, live: [at(0), at(1), at(2), at(3), at(4), at(5)] })
    assert.equal(b.bounds.at(-1)!.live.length, 6)
    // Esc in a pane.
    b.key()
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(b.disposed, true)
    assert.equal(s.core.snapshot().board, undefined)
    // Opened again, it is a new one, with an id of its own; nothing is loaded until the window says.
    await s.core.commands.openBoard([{ label: "Take 1", address: "localhost:4001" }, { label: "Take 2", address: "localhost:4002" }])
    assert.equal(s.boards.length, 2)
    assert.notEqual(s.core.snapshot().board?.id, id)
    // The list is a row of its own, first, and the open page's row after it.
    assert.deepEqual(
      s.boards[1]!.panes.map((p) => [p.row, p.address]),
      [
        ["Side by side", "http://localhost:4001"],
        ["Side by side", "http://localhost:4002"],
        ...Array.from({ length: 4 }, () => ["This page", "http://localhost:5173/pricing"]),
      ],
    )
    assert.equal(s.boards[1]!.bounds.length, 0)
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
    // Picked by its id (not where it is in the list).
    await s.core.commands.closeBoard(s.core.snapshot().board!.panes[0]!.id)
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
