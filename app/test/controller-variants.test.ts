// The controller's unhappy paths, on: rounds of variants, and what takes the place of one under way
// (/keep, +N, Stop). The harness, and what it stands in for: controller-harness.ts.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { timing } from "../src/main/acp"
import { SITE, sleep, until, boot, type H, turn, lastPrompt } from "./controller-harness"

test("a /variants note is timed, on this computer only; another note is not, nor one sent again", async () => {
  const h = await boot()
  const file = path.join(h.dir, "variant-timings.jsonl")
  const lines = () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [])
  const send = (id: string, template?: string) =>
    h.page.message({ type: "note", note: { id, text: "bolder", ...(template ? { template } : {}), url: `${SITE}/`, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }, targets: [], area: null, strokes: [], bounds: null } })
  try {
    let groups: unknown[] = []
    await h.ready()
    h.page.look = () => ({ place: `${SITE}/`, hidden: false, groups })
    send("plain")
    await until(() => h.w.prompts.length === 1)
    // It waits its turn: the time it waited is told apart.
    send("v1", "variants")
    await sleep(150)
    await turn(h)
    await until(() => h.w.prompts.length === 2)
    await sleep(100)
    groups = [{ id: "cta", round: "v1", options: ["0", "1", "2", "3", "4", "5"].map((key) => ({ key, filled: true, shown: true, seen: true })) }]
    h.page.message({ type: "ready", url: `${SITE}/`, viewport: {} })
    await sleep(300)
    await turn(h)
    await until(() => lines().length === 1)
    const [line] = lines()
    assert.deepEqual([line.agent, line.lane, line.outcome, line.variants, line.reloads, line.flags], ["local", "main", "done", 5, 1, []])
    assert.ok(line.sent >= 140 && line.firstVisible >= line.sent + 90 && line.allAvailable >= line.firstVisible && line.done >= line.allAvailable, JSON.stringify(line))

    send("v2", "variants")
    await until(() => h.w.prompts.length === 3)
    await h.cmd("stop")
    await until(() => lines().length === 2)
    assert.equal(lines()[1].outcome, "stopped")
    await h.cmd("retryNote", "v2")
    await until(() => h.w.prompts.length === 4)
    await turn(h)
    // Under way as the app quits.
    send("v3", "variants")
    await until(() => h.w.prompts.length === 5)
    await h.relaunch()
    assert.deepEqual(lines().map((l) => l.outcome), ["done", "stopped", "app-closed"])
  } finally {
    await h.close()
  }
})

/** A /variants, +N, /keep or other note, as the overlay sends it. */
const sendNote = (h: H, id: string, template?: string, supersedesVariant?: string, lane?: "bg") =>
  h.page.message({ type: "note", note: { id, text: id, ...(template ? { template } : {}), ...(supersedesVariant ? { supersedesVariant } : {}), ...(lane ? { lane } : {}), url: `${SITE}/`, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }, targets: [], area: null, strokes: [], bounds: null } })
const cancels = (h: H) => h.w.fa.calls.filter((c) => c.method === "session/cancel").length
/** Which notes and messages the agent got, in order, by the words of each. */
const got = (h: H, ...names: string[]) => h.w.prompts.map((p) => names.find((n) => p.text.includes(n)) ?? "?")

for (const template of ["keep", "variant-round"])
  test(`a submitted ${template} note stops the round it names and goes at once, before the notes and the typed message that waited; those go after it`, async () => {
    const h = await boot()
    try {
      const s = await h.ready()
      sendNote(h, "round-v")
      await until(() => h.w.prompts.length === 1)
      await turn(h)
      await until(() => h.notes() === "1:done")
      sendNote(h, "round-w", template === "keep" ? "variant-round" : "variants")
      await until(() => h.w.prompts.length === 2)
      sendNote(h, "plain-b")
      await h.cmd("send", "typed-c", [], { delivery: "queue" })
      await until(() => h.notes() === "1:done 2:working 3:queued")
      sendNote(h, "next-d", template, "round-w")
      await until(() => h.w.prompts.length === 3)
      assert.equal(cancels(h), 1)
      assert.equal(h.notes(), "1:done 2:failed 3:queued 4:working")
      assert.equal(h.snap().review.notes[1]!.stopped, true)
      await turn(h, s)
      await until(() => h.w.prompts.length === 4)
      await turn(h, s)
      await until(() => h.w.prompts.length === 5)
      await turn(h, s)
      await until(() => h.notes() === "1:done 2:failed 3:done 4:done")
      assert.deepEqual(got(h, "round-v", "round-w", "next-d", "typed-c", "plain-b"), ["round-v", "round-w", "next-d", "typed-c", "plain-b"])
      assert.equal(cancels(h), 1)
    } finally {
      await h.close()
    }
  })

test("a round in the background gives way to a /keep there: the work in the main conversation goes on", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    sendNote(h, "plain")
    await until(() => h.w.prompts.length === 1)
    sendNote(h, "round", "variants", undefined, "bg")
    await until(() => h.w.prompts.length === 2)
    const bg = h.w.prompts[1]!.session
    sendNote(h, "keeping", "keep", "round")
    await until(() => h.w.prompts.length === 3)
    assert.equal(h.w.prompts[2]!.session, bg)
    assert.deepEqual(h.w.fa.calls.filter((c) => c.method === "session/cancel").map((c) => c.params.sessionId), [bg])
    assert.equal(h.notes(), "1:working 2:failed 3:working")
    await turn(h, s)
    await turn(h, bg)
    await until(() => h.notes() === "1:done 2:failed 3:done")
  } finally {
    await h.close()
  }
})

test("nothing is stopped by a draft, by another kind of note, by a wrong id, by a round of another site, nor for a round that is over", async () => {
  const h = await boot()
  try {
    await h.ready()
    sendNote(h, "over", "variants")
    await until(() => h.w.prompts.length === 1)
    await turn(h)
    await until(() => h.notes() === "1:done")
    sendNote(h, "round", "variants")
    await until(() => h.w.prompts.length === 2)
    h.page.message({ type: "draft", draft: { text: "keep 2", targets: [], area: null, strokes: [], template: "keep", supersedesVariant: "round" } as never })
    sendNote(h, "graded", "grade", "round")
    sendNote(h, "k1", "keep", "nobody")
    sendNote(h, "k2", "keep", "over")
    sendNote(h, "k3", "keep", "graded")
    sendNote(h, "k4", "keep")
    await until(() => h.notes() === "1:done 2:working 3:queued 4:queued 5:queued 6:queued 7:queued")
    // The same project at another address has notes of its own: its /keep names none of these.
    h.page.load("http://other.test/")
    await until(() => h.snap().site?.origin === "http://other.test" && !!h.snap().session)
    sendNote(h, "k5", "keep", "round")
    await sleep(150)
    assert.deepEqual([cancels(h), h.w.prompts.length, h.notes()], [0, 2, "1:queued"])
  } finally {
    await h.close()
  }
})

test("a round that ends by itself as it is being stopped is done, and what is sent next is never stopped in its place", async () => {
  const h = await boot()
  try {
    await h.ready()
    h.w.fa.ignoreCancel = true
    sendNote(h, "round", "variants")
    await until(() => h.w.prompts.length === 1)
    await h.cmd("send", "typed", [], { delivery: "queue" })
    sendNote(h, "keeping", "keep", "round")
    await until(() => cancels(h) === 1 && h.notes() === "1:working 2:queued")
    await sleep(100)
    assert.equal(h.w.prompts.length, 1, "nothing goes beside a run that has not ended")
    await turn(h)
    await until(() => h.w.prompts.length === 2)
    assert.equal(h.notes(), "1:done 2:working")
    await turn(h)
    await until(() => h.w.prompts.length === 3)
    // The typed message runs now: a late /keep for the round leaves it alone.
    sendNote(h, "late", "keep", "round")
    await sleep(100)
    assert.deepEqual([cancels(h), h.w.prompts.length], [1, 3])
    await turn(h)
    await until(() => h.w.prompts.length === 4)
    assert.deepEqual(got(h, "round", "keeping", "typed", "late").slice(1), ["keeping", "typed", "late"])
  } finally {
    await h.close()
  }
})

test("a note that stopped a round and is taken off the list before it went: what waited behind the round goes on", async () => {
  const h = await boot()
  try {
    await h.ready()
    h.w.fa.ignoreCancel = true
    sendNote(h, "round", "variants")
    await until(() => h.w.prompts.length === 1)
    sendNote(h, "plain")
    await h.cmd("send", "typed", [], { delivery: "queue" })
    sendNote(h, "keeping", "keep", "round")
    await until(() => cancels(h) === 1 && h.notes() === "1:working 2:queued 3:queued")
    await h.cmd("removeNote", "keeping")
    await h.agent.isStopped()
    await until(() => h.w.prompts.length === 2)
    await turn(h)
    await until(() => h.w.prompts.length === 3)
    await turn(h)
    await until(() => h.notes() === "1:failed 2:done")
    assert.deepEqual(got(h, "round", "plain", "typed").slice(1).sort(), ["plain", "typed"])
  } finally {
    await h.close()
  }
})

test("the reviewer's Stop after a /keep took a round's place stops everything: nothing goes on by itself", async () => {
  const h = await boot()
  try {
    await h.ready()
    h.w.fa.ignoreCancel = true
    sendNote(h, "round", "variants")
    await until(() => h.w.prompts.length === 1)
    await h.cmd("send", "typed", [], { delivery: "queue" })
    sendNote(h, "keeping", "keep", "round")
    await until(() => cancels(h) === 1 && h.notes() === "1:working 2:queued")
    await h.cmd("stop")
    await h.agent.isStopped()
    await until(() => h.notes() === "1:failed 2:failed")
    await sleep(150)
    assert.equal(h.w.prompts.length, 1)
  } finally {
    await h.close()
  }
})

test("a +N, and a /keep of it straight after: the one that waits never goes, the /keep does, once the first round has ended", async () => {
  const h = await boot()
  try {
    await h.ready()
    h.w.fa.ignoreCancel = true
    sendNote(h, "round", "variants")
    await until(() => h.w.prompts.length === 1)
    sendNote(h, "more", "variant-round", "round")
    sendNote(h, "keeping", "keep", "more")
    await until(() => cancels(h) === 1 && h.notes() === "1:working 2:failed 3:queued")
    await h.agent.isStopped()
    await until(() => h.w.prompts.length === 2)
    assert.deepEqual([lastPrompt(h).text.includes("keeping"), h.notes()], [true, "1:failed 2:failed 3:working"])
  } finally {
    await h.close()
  }
})

test("a round still on its way to the agent as a /keep takes its place is stopped or never sent, and the /keep goes alone", async () => {
  const h = await boot()
  try {
    await h.ready()
    for (const wait of [0, 1, 3, 8, 20]) {
      const before = h.w.prompts.length
      const [v, k] = [`round${wait}`, `keeping${wait}`]
      sendNote(h, v, "variants")
      if (wait) await sleep(wait)
      sendNote(h, k, "keep", v)
      await until(() => h.w.prompts.at(-1)?.text.includes(k))
      assert.equal(h.snap().review.notes.find((n) => n.id === v)!.status, "failed")
      assert.ok(h.w.prompts.length <= before + 2)
      assert.equal(h.w.live.filter((l) => !l.ended && l.text.includes("keeping")).length <= 1, true)
      await until(() => h.w.live.some((l) => !l.ended && l.text.includes(k)))
      assert.equal(h.w.live.filter((l) => !l.ended).length, 1)
      await turn(h)
      await until(() => h.snap().review.notes.find((n) => n.id === k)!.status === "done")
    }
  } finally {
    await h.close()
  }
})

test("an agent that will not stop a round is ended and started again, and the /keep goes to the new one, once", async () => {
  const h = await boot()
  const grace = timing.stopGrace
  timing.stopGrace = 80
  try {
    const s = await h.ready()
    h.w.fa.ignoreCancel = true
    sendNote(h, "round", "variants")
    await until(() => h.w.prompts.length === 1)
    await h.cmd("send", "typed", [], { delivery: "queue" })
    sendNote(h, "keeping", "keep", "round")
    await until(() => h.w.prompts.length === 2)
    assert.equal(h.w.fa.starts, 2)
    assert.deepEqual([lastPrompt(h).session, lastPrompt(h).text.includes("keeping"), h.notes()], [s, true, "1:failed 2:working"])
    h.w.live.at(-1)!.end()
    await until(() => h.w.prompts.length === 3)
    assert.match(lastPrompt(h).text, /typed/)
  } finally {
    timing.stopGrace = grace
    await h.close()
  }
})
