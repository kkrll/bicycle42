// b42.viewport (Code Mode) on the controller's side (src/main/core.ts): the size and the
// comparison an agent asks for, for its own project's page only, with nothing written to the
// settings; and the geometry of a page drawn at such a size (fitViewport in src/main/page.ts).
// The commands go the way an agent's do: over the socket its MCP server is given.
//
//   node scripts/build.mjs --tests && node scripts/unit.mjs dist/test/viewport.test.cjs
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { viewportSize } from "../src/main/core"
import { fitViewport } from "../src/main/page"
import { BOARD_LIVE, frameSize, compareWays } from "../src/shared/types"
import { ZOOM_MIN, canvasLayout, fitCamera, liveRects } from "../src/renderer/board-layout"
import { playedAgent } from "./played-agent"
import { testShell } from "./stubs/host"

const until = async (ok: () => unknown, what: string) => {
  for (const t0 = Date.now(); Date.now() - t0 < 5000; await new Promise((r) => setTimeout(r, 10))) if (ok()) return
  assert.fail(`never: ${what}`)
}
const SITE = "http://localhost:5173"

/** The app on a project's page with its agent; `ask` sends a command as the agent's script does. */
async function boot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "b42-viewport-"))
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "b42-viewport-repo-")))
  fs.writeFileSync(
    path.join(dir, "settings.json"),
    JSON.stringify({ version: 1, lastUrl: `${SITE}/`, sites: { [SITE]: { directory: repo } }, server: { agent: "custom", command: ["fake-agent"] }, defaultModel: { providerID: "anthropic", id: "anthropic/sonnet" } }),
  )
  const quiet = { log: console.log, warn: console.warn }
  if (!process.env.V) console.log = console.warn = () => {}
  const agent = playedAgent()
  agent.fa.models = [{ value: "anthropic/sonnet", name: "Sonnet" }]
  const s = testShell(dir, { board: true, agent: () => agent.fa.connect() })
  await until(() => s.core.snapshot().session, "a conversation")
  await Promise.resolve(s.core.commands.send("hello"))
  const made = () => agent.fa.calls.find((c) => c.method === "session/new")?.params.mcpServers as Array<{ args: string[] }> | undefined
  await until(() => made()?.length, "the agent's MCP server")
  const socket = made()![0]!.args[1]!
  const ask = (command: Record<string, unknown>) =>
    new Promise<unknown>((resolve, reject) => {
      let data = ""
      const c = net.connect(socket, () => c.write(`${JSON.stringify(command)}\n`))
      c.setEncoding("utf8").on("data", (d) => (data += d)).on("error", reject)
      c.on("end", () => {
        const reply = JSON.parse(data) as { result?: unknown; error?: string }
        if (reply.error) reject(new Error(reply.error))
        else resolve(reply.result)
      })
    })
  const settings = () => (s.core.snapshot(), JSON.stringify([s.core.snapshot().page.device, s.core.snapshot().page.phone]))
  return {
    s, ask, settings,
    done: async () => {
      Object.assign(console, quiet)
      await s.core.dispose()
      for (const d of [dir, repo]) fs.rmSync(d, { recursive: true, force: true })
    },
  }
}

test("a size is checked: whole pixels from 240 to 3840, a height left out is the usual one at that width", () => {
  assert.deepEqual(viewportSize("390", 844), { width: 390, height: 844 })
  assert.deepEqual(viewportSize("1440", undefined), { width: 1440, height: 900 })
  assert.deepEqual(viewportSize("320", undefined), { width: 320, height: frameSize({ width: 320 }).height })
  assert.deepEqual(viewportSize("240", 3840), { width: 240, height: 3840 })
  for (const w of [390, "239", "3841", "390.5", "-390", "0x200", "1e3", "", undefined]) assert.throws(() => viewportSize(w, 800), /width must be a whole number from 240 to 3840/)
  for (const h of [239, 3841, 800.5, NaN, "800", true, null]) assert.throws(() => viewportSize("390", h), /height must be a whole number from 240 to 3840/)
})

test("a page at a size of its own is drawn whole in the middle of its pane, never larger than life", () => {
  const pane = { x: 100, y: 50, width: 1000, height: 700 }
  assert.deepEqual(fitViewport({ width: 400, height: 600 }, pane, 1), { scale: 1, bounds: { x: 400, y: 100, width: 400, height: 600 } })
  assert.deepEqual(fitViewport({ width: 2000, height: 1000 }, pane, 1), { scale: 0.5, bounds: { x: 100, y: 150, width: 1000, height: 500 } })
  assert.deepEqual(fitViewport({ width: 400, height: 1400 }, pane, 1), { scale: 0.5, bounds: { x: 500, y: 50, width: 200, height: 700 } })
  // The window zoomed: as large as the window draws its own.
  assert.equal(fitViewport({ width: 300, height: 300 }, pane, 1.5).scale, 1.5)
})

test("the comparison's four frames are all live in an ordinary window, below the zoom a frame is otherwise live at", () => {
  const frames = compareWays(`${SITE}/`)
  assert.equal(frames.length, BOARD_LIVE)
  const l = canvasLayout(frames.map((f) => ({ row: f.row!, ...frameSize(f) })))
  const room = { width: 760, height: 700 }
  const cam = fitCamera(l.bounds, room)
  assert.equal(liveRects(l.frames, cam, room, BOARD_LIVE).filter(Boolean).length, 0)
  assert.equal(liveRects(l.frames, cam, room, BOARD_LIVE, ZOOM_MIN).filter(Boolean).length, 4)
})

test("an agent sets the page's size, reads it and puts it back; the window has a way out, and no setting changes", async () => {
  const { s, ask, settings, done } = await boot()
  try {
    const before = settings()
    assert.deepEqual(await ask({ op: "viewport.set", key: "390", value: 844 }), { width: 390, height: 844 })
    assert.deepEqual(await ask({ op: "viewport.current" }), { width: 390, height: 844 })
    assert.deepEqual(s.core.snapshot().page.viewport, { width: 390, height: 844 })
    assert.equal(settings(), before)
    s.page.busy = true
    await assert.rejects(ask({ op: "viewport.set", key: "320" }), /open note/)
    await assert.rejects(ask({ op: "viewport.compare", value: true }), /open note/)
    assert.equal(s.core.snapshot().page.viewport?.width, 390)
    await ask({ op: "viewport.reset" })
    s.page.busy = false
    assert.equal(s.core.snapshot().page.viewport, undefined)
    // The reviewer's way out, without the agent.
    await ask({ op: "viewport.set", key: "768" })
    await s.core.commands.resetViewport()
    assert.equal(s.core.snapshot().page.viewport, undefined)
    assert.equal(s.page.calls.filter(([k]) => k === "variant").length, 0, "none of it goes to the overlay")
    // Another command still does.
    await ask({ op: "undo" })
    assert.equal(s.page.calls.filter(([k]) => k === "variant").length, 1)
  } finally {
    await done()
  }
})

test("another project's page is not the agent's to size or compare", async () => {
  const { s, ask, done } = await boot()
  try {
    s.page.load("http://localhost:9999/")
    for (const command of [{ op: "viewport.current" }, { op: "viewport.set", key: "390" }, { op: "viewport.reset" }, { op: "viewport.compare", value: true }])
      await assert.rejects(ask(command), /Open this project's page/)
    assert.equal(s.page.calls.filter(([k]) => k === "viewport").length, 0)
    assert.equal(s.boards.length, 0)
  } finally {
    await done()
  }
})

test("compare opens the page's board at 320, 390, 768 and 1440, live frames of one row; closing it is the agent's or the reviewer's", async () => {
  const { s, ask, done } = await boot()
  try {
    assert.deepEqual(await ask({ op: "viewport.compare", value: true }), { open: true, widths: [320, 390, 768, 1440] })
    const b = s.boards[0]!
    assert.deepEqual(b.panes.map((p) => [p.width, p.address, p.row]), [320, 390, 768, 1440].map((w) => [w, `${SITE}/`, "This page"]))
    assert.equal(b.partition, s.page.partition)
    assert.equal(b.discover ?? false, false)
    assert.equal(s.core.snapshot().board?.compare, true)
    // Asked again, it stays the one it is.
    await ask({ op: "viewport.compare", value: true })
    assert.equal(s.boards.length, 1)
    assert.deepEqual(await ask({ op: "viewport.compare", value: false }), { open: false })
    assert.equal(b.disposed, true)
    // Esc in it.
    await ask({ op: "viewport.compare", value: true })
    s.boards[1]!.key()
    await until(() => s.boards[1]!.disposed, "the comparison closed")
    assert.equal(s.core.snapshot().board, undefined)
  } finally {
    await done()
  }
})

test("the reviewer's own board is neither closed nor replaced by an agent", async () => {
  const { s, ask, done } = await boot()
  try {
    await s.core.commands.openBoard()
    assert.equal(s.core.snapshot().board?.compare, undefined)
    await assert.rejects(ask({ op: "viewport.compare", value: true }), /reviewer has the board open/)
    await ask({ op: "viewport.compare", value: false })
    assert.equal(s.boards.length, 1)
    assert.equal(s.boards[0]!.disposed, false)
  } finally {
    await done()
  }
})

test("a comparison is not opened of a page that changed while it was being made", async () => {
  const { s, ask, done } = await boot()
  try {
    s.page.viewport = { w: 1, h: 1, dpr: 1, scrollX: 0, scrollY: 0 }
    const load = s.page.load
    // The page goes to another project's site as it is asked where it is scrolled.
    Object.defineProperty(s.page, "viewport", { get: () => (load("http://localhost:9999/"), undefined), configurable: true })
    await assert.rejects(ask({ op: "viewport.compare", value: true }), /page changed/)
    assert.equal(s.boards.length, 0)
  } finally {
    await done()
  }
})
