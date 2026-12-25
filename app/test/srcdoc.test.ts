// The top preload's router for opaque srcdoc emails (src/srcdoc-preload.ts), with the wire to main,
// the top overlay and one email's iframe stood in for: one answer per "frame" and "edits", notes
// held until every layer is out of the picture, edits counted across documents, pins and "show"
// sent to the email that holds them, the inspector's dock for the document pressed in last, and
// all of it let go when the email goes.
//
//   node scripts/build.mjs --tests && node --test dist/test/srcdoc.test.cjs
import { test } from "node:test"
import assert from "node:assert/strict"
import { eligible } from "../src/main/srcdoc"
import type { WebFrameMain } from "electron"
import { joinSrcdoc, routeSrcdocs, type Wire } from "../src/srcdoc-preload"

const UP = "b42:srcdoc-up"
const DOWN = "b42:srcdoc-down"
const T = "email-token"

function setup(wait = 30) {
  const handlers = new Map<string, (e: unknown, ...a: any[]) => void>()
  const down: any[] = []
  const wire: Wire = { on: (ch, fn) => void handlers.set(ch, fn), send: (ch, token, msg) => ch === DOWN && token === T && down.push(msg) }
  const received: any[] = []
  const scrolls: any[] = []
  const childWin = {}
  const doc: any = { querySelectorAll: () => [frame] }
  const frame: any = {
    contentWindow: childWin, contentDocument: null, isConnected: true, ownerDocument: doc,
    hasAttribute: () => true, sandbox: { contains: () => false },
    getBoundingClientRect: () => ({ top: 1000, height: 300 }), offsetHeight: 300, clientTop: 0,
    scrollIntoView: (o: unknown) => scrolls.push({ into: o }),
  }
  const win: any = {
    0: childWin, length: 1, scrollY: 0, innerHeight: 600, frameElement: null,
    addEventListener() {},
    scrollTo: (o: unknown) => scrolls.push(o),
    getComputedStyle: () => ({ paddingTop: "0" }),
    __b42: {
      receive: (m: any) => received.push(typeof m === "string" ? JSON.parse(m) : m),
      framePrefix: () => "#email >>> ",
      liftNote: (_f: unknown, note: any) => (note.lifted = true),
    },
  }
  doc.defaultView = win
  Object.assign(globalThis, { window: win, document: doc })
  const sent: any[] = []
  const router = routeSrcdocs((json) => sent.push(JSON.parse(json)), wire, wait)
  const up = (msg: unknown) => handlers.get(UP)!(null, T, msg)
  const host = (msg: unknown) => router.incoming(JSON.stringify(msg))
  const fromTop = (msg: unknown) => router.outgoing(JSON.stringify(msg))
  host({ type: "enabled", enabled: true })
  up({ type: "join", path: [0] })
  return { router, up, host, fromTop, sent, down, received, scrolls, frame }
}
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms))
const last = (list: any[], type: string) => list.filter((m) => m.type === type).at(-1)

test("a frame is answered once, after the email's layer has also done it, and without the host's scroll", () => {
  const { host, fromTop, up, sent, down, received } = setup(1000)
  host({ type: "frame", id: "f1", hold: true, scroll: [0, 50] })
  assert.deepEqual(last(received, "frame"), { type: "frame", id: "f1", hold: true, scroll: [0, 50] })
  assert.deepEqual(last(down, "frame"), { type: "frame", id: "f1", hold: true })
  fromTop({ type: "frame-shown", id: "f1", viewport: { w: 800 } })
  assert.equal(sent.filter((m) => m.type === "frame-shown").length, 0, "the top's answer waits for the email's")
  up({ type: "frame-shown", id: "f1", viewport: { w: 300 } })
  assert.deepEqual(sent.filter((m) => m.type === "frame-shown"), [{ type: "frame-shown", id: "f1", viewport: { w: 800 } }])
  up({ type: "frame-shown", id: "f1", viewport: { w: 300 } })
  assert.equal(sent.filter((m) => m.type === "frame-shown").length, 1)
})

test("an email that does not answer a frame does not keep the host's answer", async () => {
  const { host, fromTop, sent } = setup(20)
  host({ type: "frame", id: "f2" })
  fromTop({ type: "frame-shown", id: "f2", viewport: { w: 800 } })
  await tick(40)
  assert.equal(sent.filter((m) => m.type === "frame-shown").length, 1)
})

test("an email's note goes once the top layer is out of the picture, and the top comes back on captured", () => {
  const { up, host, fromTop, sent, down, received } = setup(1000)
  up({ type: "note", note: { id: "n1", edits: [{}] } })
  const held = last(received, "frame")
  assert.equal(held.hold, true)
  assert.equal(sent.filter((m) => m.type === "note").length, 0)
  fromTop({ type: "frame-shown", id: held.id, viewport: {} })
  assert.equal(last(sent, "note").note.lifted, true)
  assert.equal(sent.filter((m) => m.type === "frame-shown").length, 0, "the top's own frames never reach the host")

  // The before picture: the email hides its batch, the top layer leaves the picture; one answer.
  host({ type: "edits", id: "n1", show: false })
  assert.deepEqual(last(down, "edits"), { type: "edits", id: "n1", show: false })
  const hide = last(received, "frame")
  assert.equal(hide.hold, true)
  up({ type: "edits-shown", id: "n1", show: false })
  assert.equal(sent.filter((m) => m.type === "edits-shown").length, 0)
  fromTop({ type: "frame-shown", id: hide.id, viewport: {} })
  assert.deepEqual(sent.filter((m) => m.type === "edits-shown"), [{ type: "edits-shown", id: "n1", show: false }])

  host({ type: "captured", id: "n1" })
  assert.deepEqual(last(down, "captured"), { type: "captured", id: "n1" })
  assert.equal(last(received, "frame").hold, false)
  assert.equal(received.filter((m) => m.type === "captured").length, 0, "the top has no such note")
})

test("the mode carries every document's unsent edits, and an email that goes takes its own with it", () => {
  const { up, fromTop, sent } = setup()
  fromTop({ type: "mode", mode: "canvas", brush: false, edits: 2 })
  assert.equal(last(sent, "mode").edits, 2)
  up({ type: "mode", mode: "canvas", brush: false, edits: 3 })
  assert.deepEqual(last(sent, "mode"), { type: "mode", mode: "canvas", brush: false, edits: 5 })
  up({ type: "leave" })
  assert.deepEqual(last(sent, "mode"), { type: "mode", mode: "canvas", brush: false, edits: 2 })
})

test("a pin in an email is placed there, and shown there and in the top window", () => {
  const { host, up, down, received, scrolls } = setup()
  host({ type: "pins", pins: [{ id: "p1", n: 1, status: "done", selector: "#email >>> h2", at: [5, 5] }, { id: "p2", n: 2, status: "done", selector: "main" }] })
  assert.deepEqual(last(down, "pins").pins, [{ id: "p1", n: 1, status: "done", selector: "h2", at: undefined }])
  assert.deepEqual(last(received, "pins").pins.map((p: any) => p.id), ["p2"])
  const count = down.filter((m) => m.type === "pins").length
  host({ type: "pins", pins: [{ id: "p1", n: 1, status: "done", selector: "#email >>> h2", at: [5, 5] }] })
  assert.equal(down.filter((m) => m.type === "pins").length, count, "the same pins do not go again")

  host({ type: "show", id: "p1" })
  assert.deepEqual(last(down, "show"), { type: "show", id: "p1" })
  assert.equal(received.filter((m) => m.type === "show").length, 0)
  up({ type: "reveal", y: 100 })
  assert.deepEqual(scrolls.at(-1), { top: 1000 + 100 - 200, behavior: "smooth" })
  up({ type: "reveal", y: 9999 })
  assert.equal(scrolls.length, 1, "an email scrolls the top window only when asked to show a pin")

  host({ type: "show", id: "p2" })
  assert.deepEqual(last(received, "show"), { type: "show", id: "p2" })
})

test("only the document pressed in last has Edit's dock, and the top gets it back when the email goes", () => {
  const { host, up, down, received, frame, router } = setup()
  host({ type: "docks", hosted: ["canvas", "motion"] })
  assert.deepEqual(last(received, "docks").hosted, ["canvas", "motion"])
  assert.deepEqual(last(down, "b42-docks"), { type: "b42-docks", hosted: ["canvas"], active: false })
  up({ type: "focus" })
  assert.deepEqual(last(received, "docks").hosted, ["motion"])
  assert.equal(last(down, "b42-docks").active, true)
  up({ type: "busy", busy: true })
  assert.equal(router.busy(), true)
  frame.isConnected = false
  host({ type: "enabled", enabled: true })
  assert.deepEqual(last(received, "docks").hosted, ["canvas", "motion"])
  assert.deepEqual(last(received, "panel"), { type: "panel", panel: "canvas", act: { type: "whole" } })
  assert.equal(router.busy(), false)
})

test("an email mounts nothing until review is on, and what the owner said meanwhile reaches an overlay that starts late", async () => {
  const handlers = new Map<string, (e: unknown, ...a: any[]) => void>()
  const ups: any[] = []
  const wire: Wire = { on: (ch, fn) => void handlers.set(ch, fn), send: (ch, msg) => ch === UP && ups.push(msg) }
  const got: any[] = []
  const topWin: any = { length: 1 }
  const win: any = { parent: topWin, top: topWin, addEventListener() {} }
  topWin[0] = win
  topWin.top = topWin
  Object.assign(globalThis, { window: win, document: { readyState: "complete", querySelector: () => null } })
  let starts = 0
  joinSrcdoc(() => {
    starts++
    return new Promise<void>((r) => setTimeout(() => {
      win.__b42 = { receive: (m: any) => got.push(m) }
      r()
    }, 5))
  }, wire)
  assert.deepEqual(ups, [{ type: "join", path: [0] }])
  const owner = (msg: unknown, code?: string) => handlers.get(DOWN)!(null, msg, code)
  owner({ type: "state", enabled: false })
  owner({ type: "b42-docks", hosted: ["canvas", "motion"], active: false })
  owner({ type: "pins", pins: [] })
  assert.equal(starts, 0)
  // (an "enabled" with no code is one meant for the document this one replaced: it starts nothing)
  owner({ type: "enabled", enabled: true })
  assert.equal(starts, 0)
  owner({ type: "state", enabled: true }, "the overlay")
  owner({ type: "mode", mode: "canvas" })
  assert.equal(starts, 1)
  assert.equal(got.length, 0)
  await tick(20)
  assert.deepEqual(got.map((m) => m.type), ["state", "docks", "pins", "mode"])
  assert.deepEqual(got[1], { type: "docks", hosted: [] }, "an email not pressed in has no dock")
  owner({ type: "b42-docks", hosted: ["canvas"], active: true })
  assert.deepEqual(got.at(-1), { type: "docks", hosted: ["canvas"] })
})

test("only opaque srcdoc previews under an unbroken same-origin HTTP(S) chain can join", () => {
  const frame = (fields: Partial<WebFrameMain>) => fields as WebFrameMain
  const root = frame({ url: "https://example.test/", origin: "https://example.test" })
  const story = frame({ parent: root, origin: root.origin })
  const email = { parent: story, origin: "null", url: "about:srcdoc" }
  assert.ok(eligible(frame(email), root))
  assert.equal(eligible(frame({ ...email, detached: true }), root), false)
  assert.equal(eligible(frame({ ...email, url: "about:blank" }), root), false)
  assert.equal(eligible(frame({ ...email, origin: root.origin }), root), false)
  const other = frame({ parent: root, origin: "https://other.test" })
  assert.equal(eligible(frame({ ...email, parent: other }), root), false)
  const file = frame({ url: "file:///test.html" })
  assert.equal(eligible(frame({ ...email, parent: file }), file), false)
})


test("placement reports include missing pins from both documents and drop a removed frame", () => {
  const { host, up, sent, fromTop } = setup()
  host({ type: "pins", pins: [{ id: "p1", selector: "#email >>> h2" }, { id: "p2", selector: "main" }] })
  fromTop({ type: "pins-placement", unplaced: ["p2"] })
  up({ type: "pins-placement", unplaced: ["p1", "p2"] })
  assert.deepEqual(last(sent, "pins-placement").unplaced, ["p2", "p1"])
  up({ type: "leave" })
  assert.deepEqual(last(sent, "pins-placement").unplaced, ["p2"])
})

test("finishing an email note leaves an independent host picture held", () => {
  const { host, up, fromTop, received } = setup()
  host({ type: "frame", id: "f1", hold: true })
  fromTop({ type: "frame-shown", id: "f1", viewport: {} })
  up({ type: "frame-shown", id: "f1", viewport: {} })
  up({ type: "note", note: { id: "n1" } })
  fromTop({ type: "frame-shown", id: last(received, "frame").id, viewport: {} })
  host({ type: "captured", id: "n1" })
  assert.equal(last(received, "frame").hold, true)
  host({ type: "frame", id: "f2", hold: false })
  assert.equal(last(received, "frame").hold, false)
})

test("the host's own picture ending does not give back an email layer a note still holds out", () => {
  const { host, fromTop, down } = setup()
  fromTop({ type: "note", note: { id: "n1" } })
  assert.equal(last(down, "frame").hold, true)
  host({ type: "frame", id: "f1", hold: false })
  assert.equal(last(down, "frame").hold, true, "still out of the note's picture")
  host({ type: "captured", id: "n1" })
  assert.equal(last(down, "frame").hold, false)
})

test("a right-click in an email reaches the host, and only from the document pressed in last", () => {
  const { up, sent } = setup()
  up({ type: "element-menu" })
  assert.equal(sent.filter((m) => m.type === "element-menu").length, 0, "an email whose dock is not shown has no menu")
  up({ type: "focus" })
  up({ type: "element-menu" })
  assert.deepEqual(last(sent, "element-menu"), { type: "element-menu" })
})
