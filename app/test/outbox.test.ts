// What each unfinished note sends, on disk (src/main/outbox.ts).
import assert from "node:assert/strict"
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createOutbox } from "../src/main/outbox"

test("the outbox writes in the order asked: a read waits for the write before it, a drop wins over a write under way", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-outbox-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const outbox = createOutbox(dir)
  const payload = { text: "UI review note 1", files: [{ name: "note-1.jpg", uri: "data:image/jpeg;base64,QUJD" }] }
  const first = outbox.save("../n1", payload)
  // What is written is the payload as it was when asked.
  ;(payload as { id?: string }).id = "msg_later"
  assert.deepEqual(await outbox.read("../n1"), { text: "UI review note 1", files: payload.files })
  assert.equal(await first, true)
  assert.equal(await outbox.save("../n1", payload), true)
  assert.equal((await outbox.read("../n1"))?.id, "msg_later")
  assert.ok(fs.readdirSync(path.join(dir, "outbox")).every((f) => /^[0-9a-f]{40}\.json$/.test(f)), "the id is never a file name")

  void outbox.save("n2", { text: "two", files: [] })
  void outbox.drop("n2")
  void outbox.drop("../n1")
  await outbox.idle()
  assert.deepEqual(fs.readdirSync(path.join(dir, "outbox")), [])
  assert.equal(await outbox.read("n2"), undefined)
})

test("an outbox that can't be written says false and keeps going", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-outbox-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  fs.writeFileSync(path.join(dir, "outbox"), "in the way")
  const said: string[] = []
  const outbox = createOutbox(dir, (_level, msg) => void said.push(msg))
  assert.equal(await outbox.save("n1", { text: "x", files: [] }), false)
  assert.equal(said.length, 1)
  assert.equal(await outbox.read("n1"), undefined)
})

test("a sweep removes what is older than a week but for the notes still to be sent, and what is of no note", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-outbox-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
  const outbox = createOutbox(dir)
  assert.deepEqual(await outbox.sweep(), { removed: 0, freedBytes: 0 }, "no folder yet")
  const at = (id: string) => path.join(dir, "outbox", `${crypto.createHash("sha1").update(id).digest("hex")}.json`)
  const age = (file: string, days: number) => fs.utimesSync(file, new Date(Date.now() - days * 86_400_000), new Date(Date.now() - days * 86_400_000))
  const ids = ["old", "old, waiting", "failed", "removed"]
  for (const id of ids) await outbox.save(id, { text: id, files: [] })
  for (const id of ["old", "old, waiting"]) age(at(id), 8)
  // Left by a crash in the middle of a write.
  fs.writeFileSync(`${at("old, waiting")}.tmp`, "{")
  age(`${at("old, waiting")}.tmp`, 8)
  const left = async () => (await Promise.all(ids.map(async (id) => ((await outbox.read(id)) ? [id] : [])))).flat()

  const size = fs.statSync(at("old")).size
  assert.deepEqual(await outbox.sweep({ keepIds: new Set(["old, waiting"]) }), { removed: 2, freedBytes: size + 1 })
  assert.deepEqual(await left(), ["old, waiting", "failed", "removed"], "without a list of the notes, only age counts")

  const notes = { keepIds: new Set(["old, waiting"]), knownIds: new Set(["old, waiting", "failed"]) }
  assert.equal((await outbox.sweep({ ...notes, now: Date.now() - 60_000 })).removed, 0, "written after the notes were collected")
  assert.equal((await outbox.sweep(notes)).removed, 1)
  assert.deepEqual(await left(), ["old, waiting", "failed"], "a failed note can still be sent again")
  assert.equal((await outbox.sweep()).removed, 1, "nothing said to be waiting")
  assert.deepEqual(fs.readdirSync(path.join(dir, "outbox")).length, 1)
})
