// The controller's unhappy paths, on: a finished note's diff and taking it back, checkpoints and the
// repo, the docks the window draws, and the app's own file history (snapshots.ts). The harness, and
// what it stands in for: controller-harness.ts.
import assert from "node:assert/strict"
import crypto from "node:crypto"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { pictureTiming } from "../src/main/turn-pictures"
import { HOSTED_PANES, PHONE, type ChatEvent } from "../src/shared/types"
import { testShell, type TestShell } from "./stubs/host"
import { PAST_PICTURE, SITE, sleep, until, folder, boot, turn, lastPrompt, shot } from "./controller-harness"

// ── a finished note: the diff, taking it back; checkpoints; the repo ────────────────────────────

/** A git repository with one commit on branch "polish", and a.css of 20 lines in it. */
function gitRepo(name: string) {
  const work = folder(name)
  const git = (...args: string[]) => execFileSync("git", ["-C", work, ...args], { stdio: "ignore" })
  git("init", "-q", "-b", "polish")
  fs.writeFileSync(path.join(work, "a.css"), Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n")
  git("add", ".")
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "first")
  return work
}

/** A site whose folder (20 lines of a.css) is on this computer, its conversation open; the app
 *  keeps its own history of the folder at every turn of the agent's. */
async function historyOf(opts: { work?: string; board?: boolean } = {}) {
  const work = opts.work ?? fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "b42-work-")))
  const css = path.join(work, "a.css")
  if (!fs.existsSync(css)) fs.writeFileSync(css, Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n")
  const h = await boot({ board: opts.board })
  const root = path.join(h.dir, "snapshots")
  const log = () => {
    // The work folder's own (snapshots.ts: its name, then a hash of its path).
    const shadow = fs.existsSync(root) ? fs.readdirSync(root).find((d) => d.startsWith(`${path.basename(work)}-`) && d.endsWith(".git")) : undefined
    try {
      return JSON.parse(fs.readFileSync(path.join(root, shadow ?? "-", "b42.json"), "utf8")) as { turns: Array<{ untrusted?: true; shared?: true }>; restores: Array<{ told?: true }> }
    } catch {
      return { turns: [], restores: [] }
    }
  }
  const s = await h.ready(work)
  return {
    h,
    s,
    work,
    root,
    log,
    line: (n: number) => fs.readFileSync(css, "utf8").split("\n")[n - 1],
    edit(n: number, to: string) {
      const all = fs.readFileSync(css, "utf8").split("\n")
      all[n - 1] = to
      fs.writeFileSync(css, all.join("\n"))
    },
    /** The agent's turn on the newest message: it changes the files while it works; resolves
     *  once `done` notes are, and the app has kept `kept` turns. */
    async agentTurn(change: () => void, done: string, kept?: number) {
      const l = await h.agent.turn(s)
      await sleep(100)
      change()
      l.end()
      await until(() => h.notes() === done && (kept === undefined || log().turns.length === kept), 8000)
    },
    async close() {
      await h.close()
      if (!opts.work) fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    },
  }
}
type History = Awaited<ReturnType<typeof historyOf>>

/** Two notes, each one turn: note 1 changes line 2, note 2 line 18. */
async function twoNotes(t: History) {
  const a = t.h.note("a")
  await until(() => t.h.w.prompts.length === 1)
  await t.agentTurn(() => t.edit(2, "line 2 NOTE ONE"), "1:done", 1)
  const b = t.h.note("b")
  await until(() => t.h.w.prompts.length === 2)
  await t.agentTurn(() => t.edit(18, "line 18 NOTE TWO"), "1:done 2:done", 2)
  return { a, b }
}

test("a finished note shows what changed for it, and is taken back by asking the agent when later work changed the same lines", async () => {
  const t = await historyOf()
  const { h, s } = t
  try {
    const a = h.note("a")
    await until(() => h.w.prompts.length === 1)
    await t.agentTurn(() => t.edit(2, "line 2 NOTE ONE"), "1:done", 1)
    h.note("b")
    await until(() => h.w.prompts.length === 2)
    await t.agentTurn(() => t.edit(2, "line 2 NOTE TWO"), "1:done 2:done", 2)
    const row = () => h.snap().review.notes[0]!
    assert.equal(row().sent, true)

    const diff = (await h.cmd("noteDiff", a)) as { file: string; patch: string; additions: number; deletions: number }[]
    assert.deepEqual(diff.map((f) => [f.file, f.additions, f.deletions]), [["a.css", 1, 1]])
    assert.match(diff[0]!.patch, /-line 2\n\+line 2 NOTE ONE/)

    // Note 2 changed the same line since: the app can't put back note 1's alone, so the agent is
    // asked, in the note's conversation.
    const reloads = () => h.page.sent.filter((m) => m.type === "RELOAD").length
    const shown = reloads()
    assert.equal(await h.cmd("takeBackWay", a), "asked")
    assert.equal(await h.cmd("takeBackNote", a), "asked")
    await until(() => h.w.prompts.length === 3)
    assert.match(lastPrompt(h).text, /note 1/)
    // No note is finished by that run, but the files change in it: the page is loaded again
    // when it ends, and only then.
    await sleep(50)
    assert.equal(reloads(), shown)
    await turn(h, s)
    await until(() => reloads() === shown + 1)
    // A later run that takes nothing back leaves the page alone.
    await h.cmd("send", "thanks")
    await until(() => h.w.prompts.length === 4)
    await turn(h, s)
    await sleep(100)
    assert.equal(reloads(), shown + 1)
    assert.equal(h.w.prompts[2]!.session, s)
    assert.deepEqual([row().status, row().takenBack], ["done", "asked"])
    await assert.rejects(h.cmd("takeBackNote", a), /already taken back/)
    await assert.rejects(h.cmd("noteDiff", "nope"), /has not reached the agent/)
    // The verdict is saved with the note.
    await until(() => {
      try {
        return JSON.parse(fs.readFileSync(path.join(h.dir, "reviews", `${encodeURIComponent(SITE)}.json`), "utf8")).notes[0].takenBack === "asked"
      } catch {
        return false
      }
    })
  } finally {
    await t.close()
  }
})

test("a note's row names its conversation; take back says which way it will go, and does not go the other way", async () => {
  const t = await historyOf()
  const { h, s: old } = t
  try {
    const { a, b } = await twoNotes(t)
    await h.cmd("newSession")
    const neu = h.snap().session!.id
    h.note("c")
    await until(() => h.w.prompts.length === 3)
    // Note 3 changes note 2's line again.
    const l = await h.agent.turn(neu)
    t.edit(18, "line 18 NOTE THREE")
    l.end()
    await until(() => h.notes() === "1:done 2:done 3:done" && t.log().turns.length === 3)

    const [ra, rb, rc] = h.snap().review.notes
    assert.deepEqual([ra!.session, rb!.session, rc!.session], [old, old, neu], "each note says where it went, the open conversation or not")
    // Note 1's line is its own: put back from the app's history. Note 2's line was changed since: asked.
    assert.equal(await h.cmd("takeBackWay", a), "restored")
    assert.equal(await h.cmd("takeBackWay", b), "asked")
    assert.equal(h.w.prompts.length, 3, "asking how changes nothing")
    assert.deepEqual(h.snap().review.notes.map((n) => n.takenBack), [undefined, undefined, undefined])

    // The question said one way; by now it would go the other: nothing is done.
    await assert.rejects(h.cmd("takeBackNote", a, "asked"), /changed meanwhile/)
    await assert.rejects(h.cmd("takeBackNote", b, "restored"), /changed meanwhile/)
    assert.equal(h.w.prompts.length, 3)
    assert.equal(t.line(2), "line 2 NOTE ONE")

    assert.equal(await h.cmd("takeBackNote", a, "restored"), "restored")
    assert.equal(t.line(2), "line 2")
    assert.equal(await h.cmd("takeBackNote", b, "asked"), "asked")
    await until(() => h.w.prompts.length === 4)
    assert.equal(h.w.prompts[3]!.session, old, "the agent of the note's own conversation is asked")
    assert.deepEqual(h.snap().review.notes.map((n) => n.takenBack), ["restored", "asked", undefined])

    await assert.rejects(h.cmd("takeBackWay", b), /already taken back/)
    await assert.rejects(h.cmd("takeBackWay", "nope"), /Only a finished note/)
  } finally {
    await t.close()
  }
})

test("a checkpoint is a line in the conversation, kept by the app; the repo's branch and changes are told, and a commit is asked of the agent", async () => {
  const work = gitRepo("checkpoint")
  fs.appendFileSync(path.join(work, "a.css"), "line 21\n")
  fs.writeFileSync(path.join(work, "new.css"), "a\nb\nc\nd\n")
  const h = await boot()
  try {
    const s = await h.ready(work)
    await until(() => !!h.snap().repo)
    assert.deepEqual(h.snap().repo, { branch: "polish", changes: [{ file: "a.css", additions: 1, deletions: 0, status: "modified" }, { file: "new.css", additions: 4, deletions: 0, status: "added" }], total: 2 })

    await h.cmd("addCheckpoint", "  before  the hero ")
    const marker = h.chat().flatMap((e) => (e.type === "item" && e.item.kind === "marker" && e.item.checkpoint ? [e.item] : []))[0]!
    assert.equal(marker.text, "before the hero")
    await assert.rejects(h.cmd("returnToCheckpoint", marker.checkpoint), /The agent has changed no file since this checkpoint/)
    await assert.rejects(h.cmd("returnToCheckpoint", "nope"), /checkpoint is gone/)
    // It comes back with the conversation when that is read again.
    await h.cmd("openSession", s)
    await until(() => h.chat().some((e) => e.type === "reset" && e.items.some((i) => i.kind === "marker" && i.checkpoint === marker.checkpoint)))
    await h.cmd("removeCheckpoint", marker.checkpoint)
    assert.ok(h.chat().some((e) => e.type === "remove" && e.item === marker.id))

    await h.cmd("commitChanges", "Tidy the hero\n\n- more air")
    await until(() => h.w.prompts.length === 1)
    assert.equal(h.w.prompts[0]!.session, s)
    await assert.rejects(h.cmd("commitChanges", "  "), /Write what the commit is/)
  } finally {
    await h.close()
  }
})

test("a turn's note keeps the whole page from when the turn began and from once it had settled, at the same scroll, to compare", async () => {
  const t = await historyOf()
  const { h } = t
  try {
    let look = "page as it was"
    h.page.capture = () => shot(look)
    h.page.viewport = { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 240 }
    const row = (id: string) => h.snap().review.notes.find((r) => r.id === id)!
    const a = h.note("a")
    await until(() => h.w.prompts.length === 1)
    h.page.sent.length = 0
    await t.agentTurn(() => ((look = "page as the agent left it"), t.edit(2, "line 2 NOTE ONE")), "1:done", 1)
    await until(() => !!row(a).compare, 8000)
    const pics = (await h.cmd("turnPictures", a)) as { before?: string; after?: string }
    const text = (uri?: string) => uri && Buffer.from(uri.replace(/^data:image\/jpeg;base64,/, ""), "base64").toString()
    assert.equal(text(pics.before), "page as it was")
    assert.equal(text(pics.after), "page as the agent left it")
    // The "after" is taken where the "before" was: the page put back at its scroll, then given back.
    const frames = h.page.sent.filter((m) => m.type === "frame").map(({ id: _, type: __, ...ask }) => ask)
    assert.ok(frames.some((f) => JSON.stringify(f) === JSON.stringify({ hold: true, scroll: [0, 240] })), JSON.stringify(frames))
    assert.deepEqual(frames.at(-1), { hold: false })
    // Gone with the note.
    await h.cmd("removeNote", a)
    assert.deepEqual(await h.cmd("turnPictures", a), {})
  } finally {
    await t.close()
  }
})

/** Files as an earlier run left them in `sub`, `days` ago, by the note's id and what follows its hash. */
function leave(dir: string, sub: "shots" | "outbox", files: Array<[id: string, rest: string, days: number]>) {
  fs.mkdirSync(path.join(dir, sub), { recursive: true })
  for (const [id, rest, days] of files) {
    const at = path.join(dir, sub, crypto.createHash("sha1").update(id).digest("hex") + rest)
    fs.writeFileSync(at, sub === "outbox" ? JSON.stringify({ text: id, files: [] }) : id)
    const then = new Date(Date.now() - days * 86_400_000)
    fs.utimesSync(at, then, then)
  }
}
const isThere = (dir: string, sub: string, id: string, rest: string) => fs.existsSync(path.join(dir, sub, crypto.createHash("sha1").update(id).digest("hex") + rest))

test("at start, pictures and unsent notes a week old go, and those of notes that are no more; every other note's stay, and one that lost its pictures stops offering them", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-ctl-"))
  const note = (id: string, n: number, more: object = {}) => ({ id, n, text: id, status: "done", lane: "main", anchor: {}, pictures: "before", ...more })
  leave(dir, "shots", [["old", "-before.jpg", 8], ["new", "-before.jpg", 6], ["elsewhere", "-before.jpg", 6], ["removed", "-before.jpg", 1], ["retired", "-before.jpg", 1]])
  leave(dir, "outbox", [["waiting", ".json", 30], ["failed", ".json", 6], ["failed long ago", ".json", 8], ["removed", ".json", 1]])
  const work = folder("sweep")
  const h = await boot({
    dir,
    settings: { version: 1, folder: work, lastUrl: `${SITE}/`, sites: { [SITE]: { directory: work } }, prefix: "", retired: [{ url: "http://box.example", space: { sites: {}, prefix: "srv_x~" } }] },
    reviews: {
      [SITE]: { version: 1, notes: [note("old", 1, { compare: true }), note("new", 2)] },
      // Another agent's, not opened in this run, and one of a server no longer used.
      "srv_b~http://other.test": { version: 1, notes: [note("elsewhere", 1), note("waiting", 2, { status: "queued", held: true }), note("failed", 3, { status: "failed" }), note("failed long ago", 4, { status: "failed" })] },
      "srv_x~http://other.test": { version: 1, notes: [note("retired", 1)] },
    },
  })
  try {
    await until(() => ["old", "removed", "retired"].every((id) => !isThere(dir, "shots", id, "-before.jpg")) && ["failed long ago", "removed"].every((id) => !isThere(dir, "outbox", id, ".json")))
    await h.core.dispose()
    for (const id of ["new", "elsewhere"]) assert.ok(isThere(dir, "shots", id, "-before.jpg"), id)
    for (const id of ["waiting", "failed"]) assert.ok(isThere(dir, "outbox", id, ".json"), id)

    await h.relaunch()
    await h.ready(work)
    const row = (id: string) => h.snap().review.notes.find((r) => r.id === id)!
    assert.deepEqual([row("old").pictures, row("old").compare], ["before", true])
    assert.deepEqual([await h.cmd("notePictures", "old"), await h.cmd("turnPictures", "old")], [{}, {}])
    await until(() => !row("old").pictures && !row("old").compare)
    assert.ok(((await h.cmd("notePictures", "new")) as { before?: string }).before)
    assert.equal(row("new").pictures, "before")
  } finally {
    await h.close()
  }
})

test("a review that can't be told from a newer version's: nothing is taken for a lost note's, only what is old goes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-ctl-"))
  leave(dir, "shots", [["old", "-before.jpg", 8], ["theirs", "-before.jpg", 1]])
  const h = await boot({ dir, settings: { version: 1 }, reviews: { "http://other.test": { version: 99, list: ["theirs"] } } })
  try {
    await until(() => !isThere(dir, "shots", "old", "-before.jpg"))
    await h.core.dispose()
    assert.ok(isThere(dir, "shots", "theirs", "-before.jpg"))
  } finally {
    await h.close()
  }
})

test("a week-old note still to be sent keeps what it sends when another review is from a newer version, since not every note is known then", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-ctl-"))
  leave(dir, "shots", [["old", "-before.jpg", 8]])
  leave(dir, "outbox", [["waiting", ".json", 8]])
  const h = await boot({
    dir,
    settings: { version: 1 },
    reviews: {
      "http://unopened.test": { version: 1, notes: [{ id: "waiting", n: 1, text: "waiting", status: "queued", held: true, lane: "main", anchor: {} }] },
      "http://newer.test": { version: 99, list: [] },
    },
  })
  try {
    // (The pictures go by age, so the sweep has run.)
    await until(() => !isThere(dir, "shots", "old", "-before.jpg"))
    await sleep(100)
    await h.core.dispose()
    assert.ok(isThere(dir, "outbox", "waiting", ".json"))
  } finally {
    await h.close()
  }
})

test("settings from a newer version: the start cleans up nothing, however old", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-ctl-"))
  leave(dir, "shots", [["old", "-before.jpg", 30]])
  leave(dir, "outbox", [["old", ".json", 30]])
  const h = await boot({ dir, settings: { version: 99 } })
  try {
    await sleep(300)
    await h.core.dispose()
    assert.ok(isThere(dir, "shots", "old", "-before.jpg") && isThere(dir, "outbox", "old", ".json"))
  } finally {
    await h.close()
  }
})

test("deleting a conversation removes its notes' pictures and what they sent; the notes stay, without them, and another conversation's keep theirs", async () => {
  const t = await historyOf()
  const { h } = t
  try {
    h.page.capture = () => shot("page")
    h.page.viewport = { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }
    const row = (id: string) => h.snap().review.notes.find((r) => r.id === id)!
    const a = h.note("a")
    await until(() => h.w.prompts.length === 1)
    await t.agentTurn(() => undefined, "1:done")
    await until(() => !!row(a).compare && row(a).pictures === "both")
    await h.cmd("newSession")
    const b = h.note("b")
    await until(() => h.notes() === "1:done 2:working" && isThere(h.dir, "outbox", b, ".json"))

    await h.cmd("deleteSession", t.s)
    assert.deepEqual([row(a).status, row(a).pictures, row(a).compare], ["done", undefined, undefined])
    await until(() => ["-before.jpg", "-after.jpg", "-turn"].every((f) => !isThere(h.dir, "shots", a, f)) && !fs.readdirSync(path.join(h.dir, "shots", "turns")).length)
    assert.equal(row(b).pictures, "before")
    assert.ok(isThere(h.dir, "shots", b, "-before.jpg") && isThere(h.dir, "outbox", b, ".json"))
  } finally {
    await t.close()
  }
})

// The three moments a picture can be at when its conversation goes: being taken, the note's own
// being written, and the turn's pair being written.
for (const [moment, held] of [
  ["taken", undefined],
  ["written", /-after\.jpg$/],
  ["written for its turn", /turns.[0-9a-f]{32}.after\.jpg$/],
] as const)
  test(`a conversation deleted while a note's second picture is being ${moment}: no file is left, and the note does not say it has one`, async () => {
    const t = await historyOf()
    const { h } = t
    const write = fs.promises.writeFile
    let waiting = false
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const hold = () => ((waiting = true), gate)
    try {
      h.page.capture = () => shot("page")
      h.page.viewport = { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }
      const row = (id: string) => h.snap().review.notes.find((r) => r.id === id)!
      const a = h.note("a")
      await until(() => h.w.prompts.length === 1)
      // From here on, what is held waits: the pictures of the page as it was are there.
      if (held) fs.promises.writeFile = (async (...args: Parameters<typeof write>) => (held.test(String(args[0])) && (await hold()), write(...args))) as typeof write
      else h.page.capture = () => hold().then(() => shot("page")) as never
      await t.agentTurn(() => undefined, "1:done")
      await until(() => waiting)

      await h.cmd("deleteSession", t.s)
      release()
      await sleep(PAST_PICTURE)
      assert.deepEqual([row(a).status, row(a).pictures, row(a).compare], ["done", undefined, undefined])
      const shots = path.join(h.dir, "shots")
      await until(() => !fs.readdirSync(shots, { recursive: true }).some((f) => String(f) !== "turns"))
    } finally {
      release()
      fs.promises.writeFile = write
      await t.close()
    }
  })

test("deleting a conversation removes its notes' pictures at the project's addresses not opened in this run too, and leaves their reviews as they are", async () => {
  const work = folder("unopened")
  const UNOPENED = "http://unopened.test"
  const h = await boot({
    settings: { version: 1, sites: { [SITE]: { directory: work }, [UNOPENED]: { directory: work }, "http://no-notes.test": { directory: work } } },
  })
  try {
    const s = await h.ready(work)
    const note = (id: string, n: number, status: string, session = s) => ({ id, n, text: id, status, lane: "main", anchor: {}, message: `m-${id}`, session, pictures: "both" })
    const file = path.join(h.dir, "reviews", `${encodeURIComponent(UNOPENED)}.json`)
    const review = JSON.stringify({ version: 1, notes: [note("done", 1, "done"), note("failed", 2, "failed"), note("queued", 3, "queued"), note("other", 4, "done", "another conversation")] })
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, review)
    const ids = ["done", "failed", "queued", "other"]
    leave(h.dir, "shots", ids.flatMap((id) => [[id, "-before.jpg", 0], [id, "-after.jpg", 0]] as Array<[string, string, number]>))
    leave(h.dir, "outbox", ids.map((id) => [id, ".json", 0]))

    await h.cmd("deleteSession", s)
    await h.core.dispose()
    const left = (sub: "shots" | "outbox", rest: string) => ids.filter((id) => isThere(h.dir, sub, id, rest))
    assert.deepEqual([left("shots", "-before.jpg"), left("shots", "-after.jpg")], [["other"], ["other"]])
    // The one the agent still had can be retried once its address is opened.
    assert.deepEqual(left("outbox", ".json"), ["queued", "other"])
    assert.equal(fs.readFileSync(file, "utf8"), review)
  } finally {
    await h.close()
  }
})

test("a turn of chat alone takes no picture of the page: only a turn that carries a note does", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    let pictures = 0
    h.page.capture = () => (pictures++, shot("page"))
    await h.cmd("send", "a question")
    await until(() => h.w.prompts.length === 1)
    const l = await h.agent.turn(s)
    await sleep(300)
    l.end()
    await sleep(PAST_PICTURE)
    assert.equal(pictures, 0)
    assert.equal(h.page.sent.some((m) => m.type === "frame"), false, "the layer is never hidden for it")
  } finally {
    await h.close()
  }
})

test("the newest note is taken back and a checkpoint is returned to, from the app's history: the page shows the files again, and a note taken back gets no second picture", async () => {
  const t = await historyOf()
  const { h, s } = t
  // As long as it is in the app: what is done before the second picture has to fit in the wait.
  const quick = { ...pictureTiming }
  Object.assign(pictureTiming, { wait: 1200, settle: 700 })
  try {
    h.page.capture = () => shot("p")
    h.page.viewport = { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }
    const row = (id: string) => h.snap().review.notes.find((r) => r.id === id)!
    const reloads = () => h.page.sent.filter((m) => m.type === "RELOAD").length

    // A finished note is pictured again a moment later.
    const a = h.note("a")
    await until(() => h.w.prompts.length === 1)
    await t.agentTurn(() => t.edit(2, "line 2 NOTE ONE"), "1:done", 1)
    assert.equal(row(a).pictures, "before")
    h.page.sent.length = 0
    await until(() => row(a).pictures === "both", 6000)
    // For that picture the overlay is asked, by message: how wide the page is, then to take
    // the layer out and put the page where the note was made, then to give both back.
    const frames = h.page.sent.filter((m) => m.type === "frame").map(({ id: _, type: __, ...ask }) => ask)
    assert.deepEqual(frames, [{}, { hold: true, scroll: [0, 0] }, { hold: false }])
    // A note is shown on the page by its pin, which the overlay finds; an unknown one is not asked for.
    await h.cmd("showNote", a)
    await h.cmd("showNote", "nope")
    assert.deepEqual(h.page.sent.filter((m) => m.type === "show"), [{ type: "show", id: a }])

    await h.cmd("addCheckpoint", "after a")
    const cp = h.chat().flatMap((e) => (e.type === "item" && e.item.kind === "marker" && e.item.checkpoint ? [e.item.checkpoint] : []))[0]!

    // The newest one, taken back before its second picture: the files go back, the page is
    // loaded again, and no picture of an area that is as it was before the note.
    const b = h.note("b")
    await until(() => h.w.prompts.length === 2)
    await t.agentTurn(() => t.edit(18, "line 18 NOTE TWO"), "1:done 2:done", 2)
    const shown = reloads()
    assert.equal(await h.cmd("takeBackNote", b), "restored")
    assert.equal(t.line(18), "line 18")
    assert.equal(reloads(), shown + 1)
    await sleep(2500)
    assert.equal(row(b).pictures, "before")
    assert.equal(row(a).pictures, "both")

    // /redo brings it back; then back to the checkpoint: every turn after it, files only.
    await h.cmd("runCommand", "redo", "")
    assert.equal(t.line(18), "line 18 NOTE TWO")
    assert.deepEqual(await h.cmd("returnToCheckpoint", cp), { taken: 1 })
    assert.deepEqual([t.line(2), t.line(18)], ["line 2 NOTE ONE", "line 18"])
    assert.equal(reloads(), shown + 3)
    void s
  } finally {
    Object.assign(pictureTiming, quick)
    await t.close()
  }
})

test("the conversation's pictures reach the window as b42-img addresses, served by main, and nothing else is", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    h.page.capture = () => shot("the area")
    h.note("make it blue")
    await until(() => h.w.prompts.length === 1)
    await turn(h, s)
    await until(() => h.notes() === "1:done")
    await h.cmd("send", "and this", [{ name: "p.png", uri: `data:image/png;base64,${Buffer.from("pasted").toString("base64")}` }])
    await until(() => h.w.prompts.length === 2)
    await turn(h, s)
    await until(() => h.snap().session?.busy === false)
    h.shell.sent.length = 0
    h.core.chat()
    await until(() => h.chat().some((e) => e.type === "reset"))
    const reset = h.chat().find((e) => e.type === "reset") as Extract<ChatEvent, { type: "reset" }>
    assert.equal(JSON.stringify(reset).includes(";base64,"), false, "no picture travels in the reset")
    const users = reset.items.filter((i) => i.kind === "user")
    const images = users.flatMap((i) => (i.kind === "user" ? i.images : []))
    // The note's two (its area and the viewport), and the one pasted with the typed message.
    assert.equal(images.length, 3)
    assert.ok(images.every((i) => i.src.startsWith(`b42-img://pic/${s}/`)), JSON.stringify(images))
    const serve = (url: string) => h.core.picture(url)
    const got = await serve(images[0]!.src)
    assert.equal(got.status, 200)
    assert.equal(got.headers.get("content-type"), "image/jpeg")
    assert.equal(Buffer.from(await got.arrayBuffer()).toString(), "the area")
    assert.equal(Buffer.from(await (await serve(images[2]!.src)).arrayBuffer()).toString(), "pasted")
    assert.equal((await serve(`b42-img://pic/${s}/msg_unknown/0`)).status, 404)
    assert.equal((await serve(images[2]!.src.replace(/\/0$/, "/1"))).status, 404)
  } finally {
    await h.close()
  }
})

test("the page as a phone's: the page is told, the window is told, and the next start remembers", async () => {
  const h = await boot()
  const devices = (shell: TestShell) => shell.page.calls.filter((c) => c[0] === "device").map((c) => c[1])
  try {
    assert.equal(h.snap().page.device, "desktop")
    assert.deepEqual(devices(h.shell), []) // a page is a desktop's until told otherwise
    await h.cmd("setDevice", "phone")
    assert.equal(h.snap().page.device, "phone")
    assert.deepEqual(devices(h.shell), ["phone"])
    await h.cmd("setDevice", "phone") // already so: the page is not asked again
    await h.cmd("setDevice", "tablet") // not a device: a desktop's
    assert.deepEqual(devices(h.shell), ["phone", "desktop"])
    await h.cmd("setDevice", "phone")
    // Which phone: the usual one until another is chosen; the page is told of a new one at once.
    const phones = (shell: TestShell) => shell.page.calls.filter((c) => c[0] === "phone").map((c) => c[1])
    assert.equal(h.snap().page.phone, PHONE.id)
    assert.equal(phones(h.shell).at(-1), PHONE.id)
    await h.cmd("setPhone", "iphone-se")
    assert.equal(h.snap().page.phone, "iphone-se")
    assert.equal(phones(h.shell).at(-1), "iphone-se")
    const told = h.shell.page.calls.length
    await h.cmd("setPhone", "iphone-se") // already so
    assert.equal(h.shell.page.calls.length, told)
    await h.cmd("setPhone", "a-brick") // not a phone on the list: the usual one
    assert.equal(h.snap().page.phone, PHONE.id)
    // As a desktop's the choice is kept, and the page is not told until it is a phone's again.
    await h.cmd("setDevice", "desktop")
    await h.cmd("setPhone", "pixel-11")
    assert.equal(phones(h.shell).at(-1), PHONE.id)
    await h.cmd("setDevice", "phone")
    assert.equal(phones(h.shell).at(-1), "pixel-11")
    // A second start on the same profile, as after a relaunch (once the setting is on disk).
    await until(() => fs.existsSync(path.join(h.dir, "settings.json")) && /"phone":\s*"pixel-11"/.test(fs.readFileSync(path.join(h.dir, "settings.json"), "utf8")) && /"device":\s*"phone"/.test(fs.readFileSync(path.join(h.dir, "settings.json"), "utf8")))
    const again = testShell(h.dir)
    assert.equal(again.core.snapshot().page.device, "phone")
    assert.equal(again.core.snapshot().page.phone, "pixel-11")
    assert.deepEqual(devices(again), ["phone"])
    assert.deepEqual(phones(again), ["pixel-11"])
    await again.core.dispose()
  } finally {
    await h.close()
  }
})

test("Figma's and Paper's buttons switched off and on in Settings: kept, refused off, the extension unloaded", async () => {
  const h = await boot({ capture: true })
  try {
    assert.deepEqual(h.snap().capture?.on, ["figma", "paper"]) // both, to begin with
    await h.cmd("setCapture", "paper", false)
    assert.deepEqual(h.snap().capture?.on, ["figma"])
    assert.deepEqual(h.shell.captures, [["unload", "paper"]])
    await h.cmd("capture", "paper") // off: its press does nothing
    await h.cmd("setCapture", "paper", false) // already off: not unloaded again
    await h.cmd("setCapture", "sketch", false) // not a tool
    assert.deepEqual(h.shell.captures, [["unload", "paper"]])
    await h.cmd("capture", "figma")
    assert.deepEqual(h.shell.captures.at(-1), ["press", "figma"])
    await h.cmd("setCapture", "figma", false)
    assert.deepEqual(h.snap().capture?.on, [])
    await h.cmd("setCapture", "paper", true)
    assert.deepEqual(h.snap().capture?.on, ["paper"])
    // The next start remembers (once it is on disk).
    await until(() => /"captureOff":\s*\[\s*"figma"\s*\]/.test(fs.readFileSync(path.join(h.dir, "settings.json"), "utf8")))
    const again = testShell(h.dir, { capture: true })
    assert.deepEqual(again.core.snapshot().capture?.on, ["paper"])
    await again.core.dispose()
    // Both back on: nothing about it left in the settings.
    await h.cmd("setCapture", "figma", true)
    await until(() => !fs.readFileSync(path.join(h.dir, "settings.json"), "utf8").includes("captureOff"))
  } finally {
    await h.close()
  }
})

test("the mouse is a finger on a phone's page in Preview, and a mouse in every mode and on a desktop's page", async () => {
  const h = await boot()
  const touch = () => h.shell.page.calls.filter((c) => c[0] === "touch").at(-1)?.[1] ?? false
  try {
    await h.ready()
    h.page.message({ type: "ready" })
    await h.cmd("setMode", "preview")
    await until(() => h.snap().review.mode === "preview")
    assert.equal(touch(), false, "a desktop's page in Preview: a mouse")
    await h.cmd("setDevice", "phone")
    await until(() => touch() === true)
    for (const mode of ["notes", "edit", "motion"] as const) {
      await h.cmd("setMode", mode)
      await until(() => touch() === false)
      await h.cmd("setMode", "preview")
      await until(() => touch() === true)
    }
    // The overlay's own key (mod+.) turns review on: a mouse again.
    await h.cmd("toggleReview")
    await until(() => touch() === false)
    await h.cmd("toggleReview")
    await until(() => touch() === true)
    await h.cmd("setDevice", "desktop")
    await until(() => touch() === false)
    // Told only when it changes: a state pushed for anything else says nothing.
    const told = h.shell.page.calls.filter((c) => c[0] === "touch").length
    h.page.message({ type: "ready" })
    await new Promise((r) => setImmediate(r))
    assert.equal(h.shell.page.calls.filter((c) => c[0] === "touch").length, told)
  } finally {
    await h.close()
  }
})

test("a dock the window draws: the overlay is told after every state, its views reach the window, and the window's acts reach it; nothing for a dock that is not hosted", async () => {
  const h = await boot({ docks: ["motion"] })
  const toOverlay = (type: string) => h.page.sent.filter((m) => m.type === type)
  const toWindow = () => h.shell.sent.filter((x) => x[0] === "panel").map((x) => x[1])
  try {
    await h.ready()
    assert.deepEqual(h.snap().review.docks, ["motion"])
    h.page.message({ type: "ready", url: `${SITE}/`, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 } })
    const order = h.page.sent.map((m) => m.type)
    assert.deepEqual(order.slice(order.lastIndexOf("state")), ["state", "docks"])
    assert.deepEqual(toOverlay("docks").at(-1), { type: "docks", hosted: ["motion"] })
    // overlay → window: as it came, and only for the hosted dock.
    h.page.message({ type: "panel", panel: "motion", view: { open: "spin" } })
    h.page.message({ type: "panel", panel: "motion", pong: 5 })
    h.page.message({ type: "panel", panel: "motion", part: { clock: { pos: 0.5 } } })
    h.page.message({ type: "panel", panel: "canvas", view: { tree: [] } })
    h.page.message({ type: "panel", panel: "nope", view: {} })
    assert.deepEqual(toWindow(), [{ type: "panel", panel: "motion", view: { open: "spin" } }, { type: "panel", panel: "motion", pong: 5 }, { type: "panel", panel: "motion", part: { clock: { pos: 0.5 } } }])
    // window → overlay: the same.
    await h.cmd("panel", { panel: "motion", act: { type: "ping", id: 1 } })
    await h.cmd("panel", { panel: "canvas", act: { type: "ping", id: 2 } })
    await h.cmd("panel", { panel: "motion" })
    await h.cmd("panel", null)
    assert.deepEqual(toOverlay("panel"), [{ type: "panel", panel: "motion", act: { type: "ping", id: 1 } }])
    // Send in the window's dock: the page view is told to let the note it brings through, once
    // for each Send, and for nothing else the dock does or a dock that is not the window's.
    const admits = () => h.page.calls.filter((c) => c[0] === "admit").length
    assert.equal(admits(), 0)
    await h.cmd("panel", { panel: "motion", act: { type: "send", background: false } })
    await h.cmd("panel", { panel: "canvas", act: { type: "send" } })
    assert.equal(admits(), 1)
  } finally {
    await h.close()
  }
})

test("the facts pane is relayed as a dock is: its views (null too) reach the window, its acts reach the overlay; Note puts the keys on the page", async () => {
  const h = await boot({ docks: ["facts"] })
  const toOverlay = (type: string) => h.page.sent.filter((m) => m.type === type)
  const toWindow = () => h.shell.sent.filter((x) => x[0] === "panel").map((x) => x[1])
  try {
    await h.ready()
    h.page.message({ type: "ready", url: `${SITE}/`, viewport: { w: 390, h: 844, dpr: 3, scrollX: 0, scrollY: 0 } })
    assert.deepEqual(toOverlay("docks").at(-1), { type: "docks", hosted: ["facts"] })
    const view = { viewport: { w: 390, h: 844 }, doc: { w: 520, h: 2000 }, meta: true, partial: false, wide: { items: [{ id: 1, label: "<b>Banner</b>", detail: "+130 px" }], total: 1 }, taps: { items: [], total: 0 }, small: { items: [], total: 0 } }
    h.page.message({ type: "panel", panel: "facts", view: null })
    h.page.message({ type: "panel", panel: "facts", view })
    h.page.message({ type: "panel", panel: "facts", pong: 3 })
    h.page.message({ type: "panel", panel: "motion", view: { open: "spin" } })
    assert.deepEqual(toWindow(), [{ type: "panel", panel: "facts", view: null }, { type: "panel", panel: "facts", view }, { type: "panel", panel: "facts", pong: 3 }])
    const focus = () => h.page.calls.filter((c) => c[0] === "focus").length
    const was = focus()
    for (const act of [{ type: "view" }, { type: "hover", id: 1 }, { type: "show", id: 1 }, { type: "stop" }]) await h.cmd("panel", { panel: "facts", act })
    await h.cmd("panel", { panel: "canvas", act: { type: "ping", id: 2 } })
    assert.deepEqual(toOverlay("panel").map((m) => (m as unknown as { act: unknown }).act), [{ type: "view" }, { type: "hover", id: 1 }, { type: "show", id: 1 }, { type: "stop" }])
    assert.equal(focus(), was)
    // Note: the card opens on the page, and what is typed next goes there. Nothing for the overlay to admit.
    await h.cmd("panel", { panel: "facts", act: { type: "note", id: 1 } })
    await h.cmd("panel", { panel: "facts", act: { type: "send" } })
    assert.equal(focus(), was + 1)
    assert.equal(h.page.calls.filter((c) => c[0] === "admit").length, 0)
  } finally {
    await h.close()
  }
})

test("the window draws the docks in HOSTED_PANES unless the shell says otherwise; with none, the overlay is told nothing and draws its own", async () => {
  const h = await boot()
  try {
    await h.ready()
    h.page.message({ type: "ready", url: `${SITE}/`, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 } })
    assert.deepEqual(h.snap().review.docks, [...HOSTED_PANES])
    assert.deepEqual(h.page.sent.filter((m) => m.type === "docks"), HOSTED_PANES.length ? [{ type: "docks", hosted: [...HOSTED_PANES] }] : [])
  } finally {
    await h.close()
  }
  const none = await boot({ docks: [] })
  try {
    await none.ready()
    none.page.message({ type: "ready", url: `${SITE}/`, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 } })
    assert.deepEqual(none.snap().review.docks, [])
    assert.equal(none.page.sent.some((m) => m.type === "docks"), false)
  } finally {
    await none.close()
  }
})

// ── the app's own file history (snapshots.ts) ───────────────────────────────────────────────────

test("file history: a turn that changed no file the app sees is asked of the agent, its diff is known to be empty", async () => {
  const t = await historyOf()
  try {
    // Note 1: the agent works where the app does not look (nothing changes in the folder).
    const a = t.h.note("a")
    await until(() => t.h.w.prompts.length === 1)
    await t.agentTurn(() => undefined, "1:done", 1)
    const b = t.h.note("b")
    await until(() => t.h.w.prompts.length === 2)
    await t.agentTurn(() => t.edit(18, "line 18 NOTE TWO"), "1:done 2:done", 2)
    assert.equal(await t.h.cmd("takeBackWay", a), "asked")
    assert.deepEqual(await t.h.cmd("takeBackPlan", a), { how: "asked" })
    assert.deepEqual(await t.h.cmd("noteDiff", a), [])
    assert.deepEqual(await t.h.cmd("takeBackPlan", b), { how: "restored", files: ["a.css"] })
  } finally {
    await t.close()
  }
})

test("file history: the take-back question lists the files it puts back; a stale index.lock asks the agent instead of failing", async () => {
  const t = await historyOf()
  try {
    const { a } = await twoNotes(t)
    assert.deepEqual(await t.h.cmd("takeBackPlan", a), { how: "restored", files: ["a.css"] })
    // The app was killed during a snapshot: git's lock is left in the shadow.
    const lock = path.join(t.root, fs.readdirSync(t.root).find((d) => d.startsWith(`${path.basename(t.work)}-`))!, "index.lock")
    fs.writeFileSync(lock, "")
    assert.equal(await t.h.cmd("takeBackWay", a), "asked")
    fs.rmSync(lock)
    assert.equal(await t.h.cmd("takeBackWay", a), "restored")
  } finally {
    await t.close()
  }
})

test("takes: /takes makes three takes with the agent in use, each in its own copy; the page shows one without leaving the site; Keep brings it in as one turn /undo takes back, and nothing of the takes is left", async () => {
  const t = await historyOf({ work: gitRepo("takes"), board: true })
  const { h, s } = t
  const servers: http.Server[] = []
  try {
    const said = (await h.cmd("runCommand", "takes", "Make line 2 better")) as { say: string }
    assert.match(said.say, /^Making 3 takes/)
    assert.equal(h.snap().takes?.takes.length, 3)
    // Each take's agent: its own conversation in its own folder, which it changes and serves.
    const done = new Set<string>()
    for (let i = 0; i < 3; i++) {
      await until(() => h.w.live.some((l) => !l.ended && l.session !== s && !done.has(l.session)))
      const l = h.w.live.find((x) => !x.ended && x.session !== s && !done.has(x.session))!
      done.add(l.session)
      const cwd = h.w.fa.sessions.get(l.session)!.cwd
      assert.notEqual(cwd, t.work)
      const n = Number(/This is take (\d+) of 3/.exec(l.text)![1])
      const port = Number(/on port (\d+)/.exec(l.text)![1])
      const css = path.join(cwd, "a.css")
      fs.writeFileSync(css, fs.readFileSync(css, "utf8").replace("line 2\n", `line 2 TAKE ${n}\n`))
      const server = http.createServer((_q, r) => r.end(`take ${n}`))
      await new Promise<void>((r) => server.listen(port, "127.0.0.1", r))
      servers.push(server)
      await l.say(`Done.\nSITE: http://localhost:${port}/`)
      l.end()
    }
    await until(() => h.snap().takes?.takes.every((x) => x.state === "ready"), 15_000)
    assert.equal(t.line(2), "line 2", "the owner's files wait")
    // The page shows take 2; the site, its notes and conversation stay the reviewer's.
    await h.cmd("showTake", 2)
    const take2 = h.snap().takes!.takes[1]!
    const loaded = () => h.page.calls.filter((c) => c[0] === "load").at(-1)?.[1]
    assert.equal(loaded(), take2.address)
    assert.equal(h.snap().takes!.shown, 2)
    // The takes row's "Side by side": the takes first, as the row of takes; a take's frame chosen
    // there shows that take, as its number would.
    await h.cmd("openBoard", { takes: true })
    const frames = h.snap().board!.panes
    assert.deepEqual(frames.slice(0, 3).map((p) => [p.row, p.address]), h.snap().takes!.takes.map((x) => ["Takes", x.address]))
    assert.ok(frames.slice(3).every((p) => p.row !== "Takes"), "the takes once")
    await h.cmd("closeBoard", frames[2]!.id)
    assert.equal(h.snap().board, undefined)
    assert.equal(h.snap().takes!.shown, 3)
    assert.equal(loaded(), h.snap().takes!.takes[2]!.address)
    await h.cmd("showTake", 2)
    // The page's overlay is told the takes, so their number keys work with the keyboard in the
    // page: what it sends for one is the window's own key.
    await until(() => h.page.sent.some((m) => m.type === "takes" && m.count === 3 && m.shown === 2))
    h.page.message({ type: "take", n: 0 })
    assert.equal(h.snap().takes!.shown, undefined)
    assert.equal(loaded(), `${SITE}/`, "the site as it was")
    h.page.message({ type: "take", n: 2 })
    assert.equal(h.snap().takes!.shown, 2)
    assert.equal(loaded(), take2.address)
    // A take's conversation, to read from its row.
    const talk = (await h.cmd("takeTranscript", take2.id)) as Array<{ kind: string; text?: string }>
    assert.match(talk.find((i) => i.kind === "user")?.text ?? "", /This is take 2 of 3/)
    assert.ok(talk.some((i) => i.kind === "assistant"))
    assert.deepEqual(await h.cmd("takeTranscript", "nope"), [])
    assert.equal(h.snap().site?.origin, SITE)
    assert.equal(h.snap().session?.id, s)
    assert.match((await h.cmd("keepTake", take2.id)) as string, /^Kept take 2/)
    assert.equal(t.line(2), "line 2 TAKE 2")
    assert.equal(loaded(), `${SITE}/`, "back at the site")
    await until(() => h.snap().takes === undefined)
    assert.equal(execFileSync("git", ["-C", t.work, "worktree", "list"], { encoding: "utf8" }).trim().split("\n").length, 1)
    // One turn of the conversation: /undo takes it back.
    await h.cmd("runCommand", "undo", "")
    await h.cmd("runCommand", "undo", "yes")
    assert.equal(t.line(2), "line 2")
  } finally {
    for (const x of servers) x.close()
    await t.close()
  }
})

test("file history: /undo says what it will take back and waits for a yes, the conversation staying as it is; /redo brings it back", async () => {
  const t = await historyOf()
  const { h } = t
  try {
    await assert.rejects(Promise.resolve(h.cmd("runCommand", "undo", "")), /Nothing to undo/)
    await twoNotes(t)
    const asked = (await h.cmd("runCommand", "undo", "")) as { say: string; draft: string }
    assert.equal(asked.draft, "/undo yes")
    assert.match(asked.say, /^This takes back the changes the agent made to files for note 2 \("b"\)\. The conversation stays as it is/)
    assert.equal(t.line(18), "line 18 NOTE TWO", "nothing yet")
    const reloads = () => h.page.sent.filter((m) => m.type === "RELOAD").length
    const shown = reloads()
    const done = (await h.cmd("runCommand", "undo", "yes")) as { say: string }
    assert.match(done.say, /^Took back the agent's changes to files for note 2/)
    assert.deepEqual([t.line(2), t.line(18)], ["line 2 NOTE ONE", "line 18"])
    assert.equal(reloads(), shown + 1, "the files went back: the page is loaded again to show them")
    assert.deepEqual(await h.cmd("runCommand", "redo", ""), { say: "Brought back what was taken back." })
    assert.equal(t.line(18), "line 18 NOTE TWO")
    // From a new conversation (the next day's, or /clear): the newest change is another's, and it says so.
    await h.cmd("runCommand", "clear", "")
    await until(() => !!h.snap().session && h.snap().session!.id !== t.s)
    const later = (await h.cmd("runCommand", "undo", "")) as { say: string }
    assert.match(later.say, /^This takes back the changes the agent made to files for note 2 \("b"\), in an earlier conversation\./)
    await h.cmd("runCommand", "undo", "yes")
    assert.equal(t.line(18), "line 18")
    assert.deepEqual(await h.cmd("runCommand", "redo", ""), { say: "Brought back what was taken back." })
    // Not while the agent works.
    await h.cmd("send", "and the footer")
    await until(() => h.snap().session?.busy === true)
    await assert.rejects(Promise.resolve(h.cmd("runCommand", "undo", "yes")), /The agent is working\. Stop it first, then \/undo\./)
  } finally {
    await t.close()
  }
})

test("file history: /undo yes takes back only the turn /undo showed, in the conversation it was asked in, once", async () => {
  const t = await historyOf()
  const { h } = t
  try {
    await twoNotes(t)
    // Typed without /undo asking first: nothing goes back.
    await assert.rejects(Promise.resolve(h.cmd("runCommand", "undo", "yes")), /Type \/undo first/)
    assert.equal(t.line(18), "line 18 NOTE TWO")
    // Asked about note 2; then the agent changes more for note 3. The yes was for note 2's turn,
    // which is no longer what /undo would take back: nothing goes back, and the yes is used up.
    assert.match(((await h.cmd("runCommand", "undo", "")) as { say: string }).say, /for note 2 \("b"\)/)
    h.note("c")
    await until(() => h.w.prompts.length === 3)
    await t.agentTurn(() => t.edit(10, "line 10 NOTE THREE"), "1:done 2:done 3:done", 3)
    await assert.rejects(Promise.resolve(h.cmd("runCommand", "undo", "yes")), /has changed since it asked/)
    assert.deepEqual([t.line(10), t.line(18)], ["line 10 NOTE THREE", "line 18 NOTE TWO"])
    await assert.rejects(Promise.resolve(h.cmd("runCommand", "undo", "yes")), /Type \/undo first/)
    // Asked in this conversation, confirmed in another: nothing goes back.
    assert.match(((await h.cmd("runCommand", "undo", "")) as { say: string }).say, /for note 3 \("c"\)\./)
    await h.cmd("runCommand", "clear", "")
    await until(() => !!h.snap().session && h.snap().session!.id !== t.s)
    await assert.rejects(Promise.resolve(h.cmd("runCommand", "undo", "yes")), /has changed since it asked/)
    assert.equal(t.line(10), "line 10 NOTE THREE")
    // Asked again here, the yes does it.
    assert.match(((await h.cmd("runCommand", "undo", "")) as { say: string }).say, /for note 3 \("c"\), in an earlier conversation\./)
    await h.cmd("runCommand", "undo", "yes")
    assert.deepEqual([t.line(10), t.line(18)], ["line 10", "line 18 NOTE TWO"])
  } finally {
    await t.close()
  }
})

test("file history: a take-back is told only once the agent has the message; until then /redo has it, while the agent works it waits, and once told nothing is left to redo", async () => {
  const t = await historyOf()
  const { h, s } = t
  try {
    const { a } = await twoNotes(t)
    assert.equal(await h.cmd("takeBackNote", a, "restored"), "restored")
    // Nothing said since: /redo brings it back.
    assert.deepEqual(await h.cmd("runCommand", "redo", ""), { say: "Brought back what was taken back." })
    assert.equal(t.line(2), "line 2 NOTE ONE")

    // Taken back again; the next message says so first.
    assert.equal(await h.cmd("takeBackNote", a, "restored"), "restored")
    await h.cmd("send", "and the footer", [])
    await until(() => h.w.prompts.length === 3)
    assert.match(lastPrompt(h).text, /^\(Bicycle42: I took back note 1 .*\)\n\nand the footer$/)
    // The agent has it (it is working on it): /redo would make what it says untrue.
    await assert.rejects(h.cmd("runCommand", "redo", ""), /Nothing to redo/)
    await turn(h, s)
    await until(() => t.log().restores.at(-1)?.told === true)
    await assert.rejects(h.cmd("runCommand", "redo", ""), /^Error: Nothing to redo\.$/)
    assert.equal(t.line(2), "line 2")
    await h.cmd("send", "and the nav", [])
    await until(() => h.w.prompts.length === 4)
    assert.equal(lastPrompt(h).text, "and the nav", "only once")
  } finally {
    await t.close()
  }
})

test("file history: before a summary or an agent's own command, the line about what was taken back goes alone, first", async () => {
  const t = await historyOf()
  const { h, s } = t
  try {
    const { a } = await twoNotes(t)
    await until(() => h.snap().can?.compact === true)
    assert.equal(await h.cmd("takeBackNote", a, "restored"), "restored")
    await h.cmd("runCommand", "compact", "")
    await until(() => h.w.prompts.length === 3)
    assert.match(lastPrompt(h).text, /^\(Bicycle42: I took back note 1 \("a"\) myself, before this message: [^\n]*\)$/)
    await turn(h, s)
    await until(() => h.w.prompts.length === 4)
    assert.equal(lastPrompt(h).text, "/compact")
    await turn(h, s)
    await until(() => t.log().restores[0]?.told === true)
    // Once the agent has it, the agent's own command goes alone.
    await h.cmd("runCommand", "review", "")
    await until(() => h.w.prompts.length === 5)
    assert.equal(lastPrompt(h).text, "/review")
  } finally {
    await t.close()
  }
})

test("file history: an older note is taken back exactly from the app's snapshots, later work and the reviewer's own edits kept; /redo brings it back; the agent is told with the next message", async () => {
  const t = await historyOf()
  const { h, s } = t
  try {
    const { a, b } = await twoNotes(t)
    // The reviewer changes a line by hand.
    t.edit(10, "line 10 BY HAND")

    assert.equal(await h.cmd("takeBackWay", b), "restored")
    assert.equal(await h.cmd("takeBackWay", a), "restored")
    const diff = (await h.cmd("noteDiff", a)) as Array<{ file: string; patch: string }>
    assert.deepEqual(diff.map((f) => f.file), ["a.css"])
    assert.match(diff[0]!.patch, /\+line 2 NOTE ONE/)
    assert.doesNotMatch(diff[0]!.patch, /NOTE TWO|BY HAND/, "its own turn's changes only")

    assert.equal(await h.cmd("takeBackNote", a, "restored"), "restored")
    assert.deepEqual([t.line(2), t.line(10), t.line(18)], ["line 2", "line 10 BY HAND", "line 18 NOTE TWO"])
    assert.equal(h.w.prompts.length, 2, "the agent is not asked")
    assert.deepEqual(h.snap().review.notes.map((n) => n.takenBack), ["restored", undefined])

    // /redo brings note 1 back, and the hand edit stays.
    assert.deepEqual(await h.cmd("runCommand", "redo", ""), { say: "Brought back what was taken back." })
    assert.deepEqual([t.line(2), t.line(10), t.line(18)], ["line 2 NOTE ONE", "line 10 BY HAND", "line 18 NOTE TWO"])
    assert.deepEqual(h.snap().review.notes.map((n) => n.takenBack), [undefined, undefined])

    // Taken back again; the next message to the conversation says so first, and makes it final.
    assert.equal(await h.cmd("takeBackNote", a, "restored"), "restored")
    await h.cmd("send", "and the footer", [])
    await until(() => h.w.prompts.length === 3)
    assert.match(lastPrompt(h).text, /^\(Bicycle42: I took back note 1 \("a"\) myself, before this message: .*\)\n\nand the footer$/)
    await assert.rejects(h.cmd("runCommand", "redo", ""), /Nothing to redo|working in this folder/)
    assert.equal(t.line(2), "line 2")
    // Only once.
    await turn(h, s)
    await until(() => h.snap().session?.busy === false)
    await h.cmd("send", "and the header", [])
    await until(() => h.w.prompts.length === 4)
    assert.equal(lastPrompt(h).text, "and the header")
  } finally {
    await t.close()
  }
})

test("file history: a conversation in a parent folder of the site's, working at the same time, shares its turns", async () => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "b42-parent-")))
  const work = path.join(parent, "site")
  fs.mkdirSync(work)
  const t = await historyOf({ work })
  const { h, s } = t
  try {
    const a = h.note("a")
    await until(() => h.w.prompts.length === 1)
    // While the agent works on it, the parent folder's own project has a message going too.
    await h.cmd("openProject", parent)
    await until(() => h.snap().site?.directory === parent && !!h.snap().session)
    const other = h.snap().session!.id
    await h.cmd("send", "tidy everything")
    await until(() => h.w.prompts.length === 2)
    await sleep(100)
    t.edit(2, "line 2 NOTE ONE")
    await h.agent.finishes(other)
    await h.agent.finishes(s)
    await h.cmd("openProject", work)
    await until(() => h.snap().site?.directory === work && h.notes() === "1:done" && t.log().turns.length === 1)
    h.note("b")
    await until(() => h.w.prompts.length === 3)
    await t.agentTurn(() => t.edit(18, "line 18 NOTE TWO"), "1:done 2:done", 2)
    assert.equal(await h.cmd("takeBackWay", a), "asked")
  } finally {
    await t.close()
    fs.rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test("file history: a turn another conversation shared the folder with is not reversed by itself, and the agent is asked", async () => {
  const t = await historyOf()
  const { h, s } = t
  try {
    // A note, and while the agent works on it a background note (alt+Enter) in a conversation
    // of its own, in the same folder.
    h.note("a")
    await until(() => h.w.prompts.length === 1)
    h.page.message({ type: "note", note: { id: "bg1", text: "in the background", url: `${SITE}/`, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }, targets: [], area: null, strokes: [], bounds: { x: 1, y: 2, w: 3, h: 4 }, lane: "bg" } })
    await until(() => h.w.prompts.length === 2)
    const bg = h.w.prompts[1]!.session
    assert.notEqual(bg, s)
    await sleep(100)
    t.edit(5, "line 5 BY ONE OF THEM")
    await h.agent.finishes(bg)
    await h.agent.finishes(s)
    await until(() => h.notes() === "1:done 2:done" && t.log().turns.length >= 1)
    await sleep(300)
    const first = h.snap().review.notes.find((n) => n.lane === "main")!
    assert.equal(await h.cmd("takeBackWay", first.id), "asked")
    assert.equal(await h.cmd("takeBackNote", first.id, "asked"), "asked")
    assert.equal(t.line(5), "line 5 BY ONE OF THEM", "nothing is reversed by the app")
  } finally {
    await t.close()
  }
})
