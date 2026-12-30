// A note's pictures on disk (src/main/shots.ts), and how a turn's are made (src/main/turn-pictures.ts).
import assert from "node:assert/strict"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import type { Frame } from "../src/main/images"
import { createShots, SHOT_KEEP_DAYS, SHOT_KEEP_MS } from "../src/main/shots"
import { turnJpeg } from "../src/main/turn-pictures"

test("a note's pictures are saved, read back and dropped; the id never becomes a file name", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-shots-"))
  try {
    const shots = createShots(dir)
    const uri = (text: string) => `data:image/jpeg;base64,${Buffer.from(text).toString("base64")}`
    const id = "../../etc/passwd"
    assert.deepEqual(await shots.read(id), {})
    assert.equal(await shots.save(id, "before", uri("one")), true)
    assert.deepEqual(await shots.read(id), { before: uri("one") })
    assert.equal(await shots.save(id, "after", uri("two")), true)
    assert.deepEqual(await shots.read(id), { before: uri("one"), after: uri("two") })
    assert.deepEqual(await shots.read("another"), {})
    assert.equal(await shots.save(id, "after", "data:text/html,<script>"), false, "only a JPEG data URI is a picture")
    const files = fs.readdirSync(path.join(dir, "shots"))
    assert.equal(files.length, 2)
    assert.ok(files.every((f) => /^[0-9a-f]{40}-(before|after)\.jpg$/.test(f)), files.join(" "))
    await shots.drop(id)
    assert.deepEqual(await shots.read(id), {})
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("a picture dropped while it is being written stays dropped; its bytes are there until then", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-shots-"))
  try {
    const shots = createShots(dir)
    const uri = `data:image/jpeg;base64,${Buffer.from("jpeg bytes").toString("base64")}`
    const saved = shots.save("n1", "before", uri)
    assert.equal((await shots.bytes("n1", "before"))?.toString(), "jpeg bytes", "a read waits for the write before it")
    assert.equal(await saved, true)
    void shots.save("n1", "after", uri)
    void shots.drop("n1")
    await shots.idle()
    assert.deepEqual(fs.readdirSync(path.join(dir, "shots")), [])
    assert.equal(await shots.bytes("n1", "after"), undefined)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("a turn's pair of pages is written once for every note that finished in it, and goes with the last of them", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-shots-"))
  try {
    const shots = createShots(dir)
    const uri = (text: string) => `data:image/jpeg;base64,${Buffer.from(text).toString("base64")}`
    assert.equal(await shots.saveTurn(["a", "b"], uri("page before"), uri("page after")), true)
    const pair = { before: uri("page before"), after: uri("page after") }
    assert.deepEqual(await shots.read("a", "page"), pair)
    assert.deepEqual(await shots.read("b", "page"), pair)
    assert.deepEqual(await shots.read("a"), {}, "not the note's area")
    const jpegs = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? jpegs(path.join(d, e.name)) : e.name.endsWith(".jpg") ? [e.name] : []))
    assert.deepEqual(jpegs(path.join(dir, "shots")).sort(), ["after.jpg", "before.jpg"], "one copy of each")
    await shots.drop("a")
    assert.deepEqual(await shots.read("a", "page"), {})
    assert.deepEqual(await shots.read("b", "page"), pair, "kept while a note points to it")
    await shots.drop("b")
    assert.deepEqual(await shots.read("b", "page"), {})
    assert.deepEqual(fs.readdirSync(path.join(dir, "shots", "turns")), [], "gone with the last note")
    assert.deepEqual(jpegs(path.join(dir, "shots")), [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("a note that kept its own copy of its turn's pages (before they were shared) is still read, and dropped", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-shots-"))
  try {
    const name = crypto.createHash("sha1").update("old").digest("hex")
    fs.mkdirSync(path.join(dir, "shots"))
    fs.writeFileSync(path.join(dir, "shots", `${name}-page-before.jpg`), "b")
    fs.writeFileSync(path.join(dir, "shots", `${name}-page-after.jpg`), "a")
    const shots = createShots(dir)
    const uri = (text: string) => `data:image/jpeg;base64,${Buffer.from(text).toString("base64")}`
    assert.deepEqual(await shots.read("old", "page"), { before: uri("b"), after: uri("a") })
    await shots.drop("old")
    assert.deepEqual(fs.readdirSync(path.join(dir, "shots")), [])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

// ── the sweep ───────────────────────────────────────────────────────────────────────────────────

const DAY = 86_400_000
const hash = (id: string) => crypto.createHash("sha1").update(id).digest("hex")
const uri = (text: string) => `data:image/jpeg;base64,${Buffer.from(text).toString("base64")}`

/** Pictures in a folder of their own, and a way to make what is in it older. */
function sweeping(t: { after(fn: () => void): void }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-shots-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const folder = path.join(dir, "shots")
  const age = (at: string, days: number) => {
    const then = new Date(Date.now() - days * DAY)
    fs.utimesSync(at, then, then)
  }
  return {
    folder,
    shots: createShots(dir),
    turns: () => fs.readdirSync(path.join(folder, "turns")),
    /** A note's own files, by what follows its hash. */
    of: (id: string) => fs.readdirSync(folder).filter((f) => f.startsWith(hash(id))).map((f) => f.slice(41)).sort(),
    ageNote: (id: string, days: number) => fs.readdirSync(folder).filter((f) => f.startsWith(hash(id))).forEach((f) => age(path.join(folder, f), days)),
    agePair(id: string, days: number) {
      const pair = path.join(folder, "turns", fs.readFileSync(path.join(folder, `${hash(id)}-turn`), "utf8"))
      for (const f of ["before.jpg", "after.jpg"]) age(path.join(pair, f), days)
    },
  }
}

test("a sweep removes pictures older than a week and keeps the younger ones, and says how much went", async (t) => {
  assert.deepEqual([SHOT_KEEP_DAYS, SHOT_KEEP_MS], [7, 7 * DAY])
  const s = sweeping(t)
  assert.deepEqual(await s.shots.sweep(), { removedFiles: 0, removedTurns: 0, freedBytes: 0 }, "no folder yet")
  for (const id of ["old", "week", "new"]) {
    await s.shots.save(id, "before", uri("12345"))
    await s.shots.save(id, "after", uri("123"))
  }
  // As a note from before pairs were shared left them.
  for (const f of ["page-before", "page-after"]) fs.writeFileSync(path.join(s.folder, `${hash("old")}-${f}.jpg`), "1")
  fs.writeFileSync(path.join(s.folder, "not-ours.jpg"), "x")
  s.ageNote("old", 7.01)
  s.ageNote("week", 6.99)
  assert.deepEqual(await s.shots.sweep(), { removedFiles: 4, removedTurns: 0, freedBytes: 10 })
  assert.deepEqual([s.of("old"), s.of("week"), s.of("new")], [[], ["after.jpg", "before.jpg"], ["after.jpg", "before.jpg"]])
  assert.deepEqual(await s.shots.read("old"), {})
  assert.ok(fs.existsSync(path.join(s.folder, "not-ours.jpg")))
  // Another age, and another now.
  assert.equal((await s.shots.sweep({ maxAgeMs: 6 * DAY })).removedFiles, 2)
  assert.equal((await s.shots.sweep({ now: Date.now() + 8 * DAY })).removedFiles, 2)
})

test("a sweep that knows the notes removes what is of none of them, but not what was written after they were collected", async (t) => {
  const s = sweeping(t)
  for (const id of ["here", "gone"]) await s.shots.save(id, "before", uri(id))
  await s.shots.saveTurn(["here", "gone"], uri("b"), uri("a"))
  await s.shots.saveTurn(["gone too"], uri("bb"), uri("aa"))
  const before = Date.now() - 60_000
  assert.deepEqual(await s.shots.sweep({ keepIds: new Set(["here"]), now: before }), { removedFiles: 0, removedTurns: 0, freedBytes: 0 }, "all newer than the list of notes")
  // Three of theirs: a picture, and two links of 32 bytes; and the pair only a lost note had.
  assert.deepEqual(await s.shots.sweep({ keepIds: new Set(["here"]) }), { removedFiles: 3, removedTurns: 1, freedBytes: 4 + 64 + 4 })
  assert.deepEqual([s.of("here"), s.of("gone"), s.of("gone too")], [["before.jpg", "turn"], [], []])
  assert.deepEqual(await s.shots.read("here", "page"), { before: uri("b"), after: uri("a") }, "a pair is kept while one of its notes is")
  // A note that is there does not keep its pictures past their time.
  s.ageNote("here", 8)
  await s.shots.sweep({ keepIds: new Set(["here"]) })
  assert.deepEqual([s.of("here"), s.turns()], [[], []])
})

test("a sweep removes a turn's pair when it is old or no note points to it, and the links to a pair that is gone", async (t) => {
  const s = sweeping(t)
  const { shots, turns } = s
  await shots.saveTurn(["old a", "old b"], uri("bbb"), uri("aaa"))
  s.agePair("old a", 8)
  await shots.saveTurn(["new"], uri("b"), uri("a"))
  await shots.saveTurn(["dangling"], uri("b"), uri("a"))
  fs.rmSync(path.join(s.folder, "turns", fs.readFileSync(path.join(s.folder, `${hash("dangling")}-turn`), "utf8")), { recursive: true })
  // Cut short: a pair before any note was put in it, one whose note let go, one whose note points elsewhere.
  const [empty, letGo, moved] = ["1", "2", "3"].map((c) => path.join(s.folder, "turns", c.repeat(32)))
  for (const pair of [empty!, letGo!, moved!]) {
    fs.mkdirSync(path.join(pair, "notes"), { recursive: true })
    fs.writeFileSync(path.join(pair, "before.jpg"), "")
  }
  fs.writeFileSync(path.join(letGo!, "notes", hash("nobody")), "")
  fs.writeFileSync(path.join(moved!, "notes", hash("new")), "")
  assert.deepEqual(await shots.sweep(), { removedFiles: 3, removedTurns: 4, freedBytes: 3 * 32 + 6 })
  assert.deepEqual([s.of("old a"), s.of("old b"), s.of("dangling"), s.of("new")], [[], [], [], ["turn"]])
  assert.equal(turns().length, 1)
  assert.deepEqual(await shots.read("new", "page"), { before: uri("b"), after: uri("a") })
  assert.deepEqual(await shots.sweep(), { removedFiles: 0, removedTurns: 0, freedBytes: 0 }, "nothing left for a second one")
})

test("pictures saved while a sweep runs are whole after it", async (t) => {
  const s = sweeping(t)
  const ids = Array.from({ length: 30 }, (_, i) => `n${i}`)
  for (const id of ids) await s.shots.save(id, "before", uri("old"))
  await s.shots.saveTurn(ids, uri("old"), uri("old"))
  for (const id of ids) s.ageNote(id, 8)
  s.agePair("n0", 8)
  // All at once: each old file is replaced before the sweep comes to it, or after.
  const sweep = s.shots.sweep({ keepIds: new Set(), now: Date.now() - 1000 })
  const saved = ids.map((id) => s.shots.save(id, "before", uri("new")))
  const turn = s.shots.saveTurn(ids, uri("new"), uri("new"))
  assert.ok((await Promise.all([...saved, turn])).every(Boolean))
  await sweep
  for (const id of ids) {
    assert.deepEqual(await s.shots.read(id), { before: uri("new") })
    assert.deepEqual(await s.shots.read(id, "page"), { before: uri("new"), after: uri("new") })
  }
  assert.equal(s.turns().length, 1)
})

test("a turn's picture is at most 1440 wide with its shape kept, never made larger, and lets the event loop run between its steps", async () => {
  const did: string[] = []
  const frame = (width: number, height: number): Frame => ({
    getSize: () => ({ width, height }),
    crop: () => assert.fail("the whole page is kept"),
    resize: (to) => (did.push(`resize ${to.width}x${to.height}`), setImmediate(() => did.push("others")), frame(to.width, to.height)),
    toJPEG: (quality) => (did.push(`jpeg ${width}x${height} ${quality}`), Buffer.from("jpeg")),
  })
  assert.equal(await turnJpeg(frame(2880, 1800)), uri("jpeg"))
  assert.deepEqual(did.splice(0), ["resize 1440x900", "others", "jpeg 1440x900 82"])
  await turnJpeg(frame(1440, 5000))
  await turnJpeg(frame(780, 1688))
  assert.deepEqual(did, ["jpeg 1440x5000 82", "jpeg 780x1688 82"])
})
