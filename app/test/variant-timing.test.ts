// The times of a /variants note (src/main/variant-timing.ts), with the clock and the page played.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createVariantTimings, TIMINGS_FILE, type NoteNow, type VariantTiming } from "../src/main/variant-timing"

const URL_ = "http://localhost:5173/secret-page"
const option = (key: string, shown = true, seen = shown) => ({ key, filled: true, shown, seen })
const group = (id: string, ...options: ReturnType<typeof option>[]) => ({ id, round: "", options })
const five = (id: string, round = "") => Object.assign(group(id, ...["0", "1", "2", "3", "4", "5"].map((k) => option(k))), { round })

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "b42-timing-"))
  const s = {
    clock: 0,
    asleep: 0,
    page: { place: URL_, hidden: false, groups: [] as ReturnType<typeof group>[] } as unknown,
    notes: {} as Record<string, NoteNow | undefined>,
  }
  const t = createVariantTimings({
    dir, every: 0, log: () => undefined,
    now: () => s.clock,
    wall: () => 1_700_000_000_000 + s.clock + s.asleep,
    look: async () => structuredClone(s.page),
    note: (id) => s.notes[id],
  })
  return Object.assign(s, {
    t,
    show: (...groups: ReturnType<typeof group>[]) => void (s.page = { place: URL_, hidden: false, groups }),
    async send(id: string) {
      s.notes[id] = { status: "waiting", asking: false, online: true }
      t.submitted(id, { site: "here", url: `${URL_}?token=abc`, agent: "ssh", lane: "main", hmr: true })
      s.clock += 500
      t.sending(id)
      await new Promise((r) => setImmediate(r))
    },
    /** To this time, with a look each 100 ms. */
    async until(ms: number) {
      while (s.clock < ms) (s.clock += 100), await t.tick()
    },
    end: (id: string, status: NoteNow["status"] = "done") => void (s.notes[id] = { status, asking: false, online: true }),
    list: (id: string, keys = ["0", "1", "2", "3", "4", "5"]) => t.command("here", "list", keys.map((key) => ({ group: id, key, removed: false }))),
    inspect: (id: string, key: string, rendered = true) => t.command("here", "inspect", { group: id, key, rendered }),
    text: () => fs.readFileSync(path.join(dir, TIMINGS_FILE), "utf8"),
    async lines(): Promise<VariantTiming[]> {
      await t.dispose()
      const text = fs.readFileSync(path.join(dir, TIMINGS_FILE), "utf8")
      fs.rmSync(dir, { recursive: true })
      return text.trim().split("\n").map((l) => JSON.parse(l) as VariantTiming)
    },
  })
}

test("a note's times: sent, the first new variant, all five, the check, the end; nothing of the page's is written", async () => {
  const s = setup()
  s.show(five("old-group"))
  await s.send("n1")
  await s.until(2000)
  s.show(five("old-group"), group("new-group", option("0"), option("1")))
  await s.until(5000)
  s.show(five("old-group"), five("new-group"))
  await s.until(6000)
  s.list("new-group")
  for (const k of ["1", "2", "3", "4"]) s.inspect("new-group", k)
  s.inspect("new-group", "5", false)
  await s.until(6500)
  s.inspect("new-group", "5")
  s.page = { place: URL_, hidden: true, groups: [five("new-group")] } // (all was seen: no flag)
  await s.until(7000)
  s.end("n1")
  await s.until(7500)
  await s.t.dispose()
  assert.doesNotMatch(s.text(), /secret|localhost|token|group|n1/)
  const [line] = await s.lines()
  assert.deepEqual(line, {
    v: 1, at: "2023-11-14T22:13:20.000Z", agent: "ssh", lane: "main", hmr: true, outcome: "done", variants: 5, reloads: 0, flags: [],
    sent: 500, firstRendered: 2100, firstVisible: 2100, allAvailable: 5100, validated: 6500, done: 7100,
  })
})

test("drawn for one look, or out of the window, or in a hidden page, is not visible", async () => {
  const s = setup()
  await s.send("n1")
  s.show(group("g", option("0"), option("1")))
  await s.until(600)
  s.show(group("g", option("0"), option("1", false)))
  await s.until(1000)
  s.show(group("g", option("0"), option("1", true, false)))
  await s.until(2000)
  s.page = { place: URL_, hidden: true, groups: [five("g")] }
  await s.until(3000)
  s.show(five("g"))
  await s.until(4000)
  const [line] = await s.lines()
  assert.equal(line!.firstRendered, 1100)
  assert.equal(line!.allAvailable, 2100)
  assert.equal(line!.firstVisible, 3100)
  assert.deepEqual([line!.flags, line!.outcome], [["hidden"], "app-closed"])
})

test("a reload: what was seen stays, what was half checked starts over, and a page that comes back after the turn still counts", async () => {
  const s = setup()
  await s.send("n1")
  s.show(five("g"))
  await s.until(600)
  s.t.document("here", URL_) // (after one look: not held yet)
  s.page = undefined
  await s.until(1500)
  s.show(five("g"))
  await s.until(2000)
  s.list("g")
  for (const k of ["1", "2", "3"]) s.inspect("g", k)
  s.t.document("here", `${URL_}#top`)
  for (const k of ["4", "5"]) s.inspect("g", k)
  s.t.document("here", "http://localhost:5173/other")
  s.end("n1")
  await s.until(2200)
  await s.send("n2")
  s.end("n2")
  await s.until(5000)
  s.show(five("g"), five("h"))
  await s.until(5500)
  const [a, b] = await s.lines()
  assert.deepEqual([a!.firstVisible, a!.allAvailable, a!.validated, a!.reloads], [1600, 1600, undefined, 2])
  // The second note's own clock began at 2200; its turn was over long before the page showed it.
  assert.deepEqual([b!.done, b!.firstVisible, b!.outcome], [600, 2900, "done"])
})

test("a check again after a fix is dated at its end; one of fewer than five, or of an older group, is none", async () => {
  const s = setup()
  s.show(five("old"))
  await s.send("n1")
  s.show(five("old"), five("g"))
  await s.until(1000)
  s.list("old")
  for (const k of ["1", "2", "3", "4", "5"]) s.inspect("old", k)
  s.list("g", ["0", "1"])
  s.inspect("g", "1")
  await s.until(2000)
  s.list("g")
  for (const k of ["5", "4", "3", "2", "1"]) s.inspect("g", k)
  await s.until(3000)
  s.inspect("g", "2")
  const [line] = await s.lines()
  assert.equal(line!.validated, 3000)
  assert.equal(line!.variants, 5)
})

test("what can't be told is not dated: two notes at once, a page elsewhere as the note goes, no variants at all", async () => {
  const s = setup()
  await s.send("a")
  await s.send("b")
  s.show(five("g"))
  await s.until(3000)
  s.end("a", "failed"), s.end("b", "stopped")
  await s.until(3100)
  s.page = { place: "http://localhost:5173/other", hidden: false, groups: [] }
  await s.send("c")
  s.show(five("h"))
  await s.until(5000)
  s.end("c")
  await s.until(5100)
  await s.send("d")
  s.end("d")
  await s.until(20_000)
  await s.send("e")
  s.notes.e = undefined
  await s.until(21_000)
  const lines = await s.lines()
  assert.deepEqual(lines.map((l) => [l.outcome, l.flags.join(), l.firstVisible, l.allAvailable, l.variants]), [
    ["failed", "overlapped", undefined, undefined, 0],
    ["stopped", "overlapped", undefined, undefined, 0],
    ["done", "no-baseline", undefined, undefined, 0],
    ["done", "", undefined, undefined, 0],
    ["gone", "", undefined, undefined, 0],
  ])
})

test("the note's mark on a group says whose it is: two notes at once, one on a name the page had; a closed Compare is said", async () => {
  const s = setup()
  s.show(five("cta"))
  await s.send("a")
  await s.send("b")
  await s.until(2000)
  s.show(five("cta", "a"))
  await s.until(3000)
  s.show(five("cta", "a"), five("hero", "b"))
  await s.until(4000)
  s.t.command("here", "compare", { group: "hero", comparing: false, closed: true })
  s.list("hero")
  for (const k of ["1", "2", "3", "4", "5"]) s.inspect("hero", k, false)
  s.list("cta")
  for (const k of ["1", "2", "3", "4", "5"]) s.inspect("cta", k)
  s.end("a"), s.end("b")
  await s.until(4100)
  const [a, b] = await s.lines()
  // (b was made at 500.)
  assert.deepEqual([a!.firstVisible, a!.validated, a!.flags], [2100, 4000, ["overlapped"]])
  assert.deepEqual([b!.firstVisible, b!.validated, b!.flags], [2600, undefined, ["overlapped", "compare-closed"]])
})

test("what makes a time longer than the agent was is flagged; the file keeps only the last ones", async () => {
  const s = setup()
  await s.send("n1")
  s.notes.n1 = { status: "waiting", asking: true, online: false }
  await s.until(600)
  s.page = { place: "http://localhost:5173/other", hidden: false, groups: [five("elsewhere")] }
  s.asleep = 60_000
  await s.until(1000)
  s.end("n1", "failed")
  await s.until(1100)
  for (let i = 0; i < 200; i++) {
    await s.send(`m${i}`)
    s.end(`m${i}`, "failed")
    await s.t.tick()
    if (i === 0) {
      await s.t.dispose()
      const first = JSON.parse(s.text().split("\n")[0]!) as VariantTiming
      assert.deepEqual([...first.flags].sort(), ["asked", "away", "disconnected", "slept"])
      assert.equal(first.variants, 0)
    }
  }
  const lines = await s.lines()
  // 201 notes were written: the oldest is gone.
  assert.ok(lines.length > 1 && lines.length < 201)
  assert.deepEqual(lines[0]!.flags, ["no-baseline", "away"])
})
