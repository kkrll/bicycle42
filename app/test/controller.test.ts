// The controller's unhappy paths (src/main/core.ts), in plain Node: the real controller, review,
// store and ACP client (src/main/acp.ts), in a shell that is not Electron (test/stubs/host.ts),
// with the fake ACP agent of test/fake-agent.ts in this process, whose every turn the test plays
// (`h.agent`). The folders it works in are real ones, as an agent on this computer has. Each test
// makes a fresh controller with its own profile.
//
// These are the sequences a review found note status lying in: Stop, a deleted conversation, a
// new conversation with work in flight, a relaunch, an agent that does not start. Each asserts what
// the reviewer at the screen must see.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { clock } from "../src/main/core"
import { type AppState, type ChatEvent } from "../src/shared/types"
import { FAKE, SITE, sleep, until, folder, REPO, GONE, boot, type H, turn, lastPrompt, savedSite, savedNote, settingsOf, savedOnce } from "./controller-harness"

test("Stop: the working note fails with a way forward, queued ones stay queued, Retry sends anew", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    const [a, b] = [h.note("a"), h.note("b"), h.note("c")]
    await until(() => h.notes() === "1:working 2:queued 3:queued" && h.w.prompts.length > 0)
    await sleep(50)
    assert.equal(h.w.prompts.length, 1, "one note at a time: the others wait in the app")
    // The agent stops where it is (it says its turn was cancelled).
    await h.agent.isStopped(s)
    await until(() => h.notes() === "1:failed 2:queued 3:queued")
    assert.match(h.snap().review.notes[0]!.error ?? "", /Retry/, "the message says what to do")
    await sleep(100)
    assert.equal(h.w.prompts.length, 1, "a stop stops the queue too: nothing goes by itself")

    await h.cmd("retryNote", a)
    await until(() => h.w.prompts.length === 2)
    assert.equal(h.notes(), "1:working 2:queued 3:queued")
    assert.deepEqual(h.snap().review.notes.map((n) => !!n.sent), [true, false, false], "and in its place, before the ones that waited behind it")

    await h.cmd("removeNote", b)
    assert.equal(h.notes(), "1:working 3:queued", "any note can be taken off the list")
  } finally {
    await h.close()
  }
})

test("Stop from the app empties both queues: the notes waiting in the app and what waits for the agent stop, and nothing goes on afterwards", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    const [, b] = [h.note("a"), h.note("b"), h.note("c")]
    await until(() => h.notes() === "1:working 2:queued 3:queued" && h.snap().session?.busy === true)
    // A message typed while it works waits for its turn, not in the app's lane. (The first note's
    // prompt is waited for: "busy" is said before it reaches the agent, later on a loaded machine.)
    await until(() => h.w.prompts.length === 1)
    await h.cmd("send", "and this too", [], { delivery: "queue" })
    await sleep(50)
    assert.equal(h.w.prompts.length, 1)

    await h.cmd("stop")
    // The cancel is a notification: sent once stop resolves, read by the agent a few ticks later
    // (its two pipes are streams), so it is waited for, then said exactly once.
    await until(() => h.w.fa.calls.some((c) => c.method === "session/cancel"))
    assert.equal(h.w.fa.calls.filter((c) => c.method === "session/cancel").length, 1)
    await until(() => h.notes() === "1:failed 2:failed 3:failed")
    assert.deepEqual(h.snap().review.notes.map((n) => !!n.stopped), [true, true, true], "each is stopped, with Retry")
    await until(() => h.snap().session?.busy === false)
    await sleep(150)
    assert.equal(h.w.prompts.length, 1, "the typed message is out of the queue: nothing goes by itself")
    assert.equal(h.notes(), "1:failed 2:failed 3:failed")

    await h.cmd("retryNote", b)
    await until(() => h.w.prompts.length === 2)
    assert.equal(h.notes(), "1:failed 2:working 3:failed", "Retry sends the one asked for, and only it")
    assert.equal(lastPrompt(h).session, s)
  } finally {
    await h.close()
  }
})

test("the conversation is deleted while notes are in flight: they fail, and the site gets a new one", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    h.note("a")
    h.note("b")
    await until(() => h.notes() === "1:working 2:queued")
    await h.cmd("deleteSession", s)
    await until(() => h.notes().startsWith("1:failed"))
    assert.match(h.snap().review.notes[0]!.error ?? "", /deleted/i)
    await until(() => !!h.snap().session && h.snap().session!.id !== s)
    // The note that waited in the app was never in the deleted conversation: it goes to the new one.
    await until(() => h.w.prompts.length === 2)
    assert.equal(h.w.prompts[1]!.session, h.snap().session!.id, "the waiting note goes to the new conversation")
    h.note("c")
    await until(() => h.notes() === "1:failed 2:working 3:queued")
    assert.equal(h.w.prompts.length, 2, "and the next one waits behind it")
  } finally {
    await h.close()
  }
})

test("a new conversation does not finish the old one's notes", async () => {
  const h = await boot()
  try {
    const old = await h.ready()
    h.note("a")
    h.note("b")
    await until(() => h.notes() === "1:working 2:queued")

    await h.cmd("newSession")
    const neu = h.snap().session!.id
    assert.notEqual(neu, old)
    await sleep(100)
    assert.equal(h.notes(), "1:working 2:queued", "opening an idle conversation settles nothing on the old one")

    // A run in the new conversation (a message typed there) is not about the old one's note.
    await h.cmd("send", "a question")
    await until(() => h.w.prompts.length === 2)
    await turn(h, neu)
    await sleep(100)
    assert.equal(h.notes(), "1:working 2:queued")
    assert.equal(h.w.prompts.length, 2, "the waiting note still waits for the one before it")

    // The old conversation is still at it, and its end lands on its note. Then the waiting note
    // goes, to the conversation that is open now.
    await turn(h, old)
    await until(() => h.w.prompts.length === 3)
    assert.equal(h.w.prompts[2]!.session, neu)
    await turn(h, neu)
    await until(() => h.notes() === "1:done 2:done")
  } finally {
    await h.close()
  }
})

test("the repo comes before the site: its conversation opens with no page, and the first site takes it over", async () => {
  const h = await boot()
  try {
    await h.connect()
    assert.equal(h.snap().site, null, "no repo, no page: nowhere yet")
    await h.cmd("setDirectory", REPO)
    await until(() => !!h.snap().session)
    const first = h.snap().session!.id
    assert.deepEqual([h.snap().site, h.w.creates], [{ origin: "", directory: REPO }, 1])

    // The site opens: it works in the repo without being asked, in the same conversation.
    h.page.load(`${SITE}/`)
    await until(() => h.snap().site?.origin === SITE && !!h.snap().session)
    assert.deepEqual([h.snap().site, h.snap().session!.id, h.w.creates], [{ origin: SITE, directory: REPO }, first, 1])
    h.note("a note")
    await until(() => h.w.prompts.length === 1)
    assert.equal(h.w.prompts[0]!.session, first)
  } finally {
    await h.close()
  }
})

test("openProject: another repo opens with no page and a conversation of its own; going back brings the site and its conversation", async () => {
  const h = await boot()
  const OTHER = folder("other")
  try {
    await h.connect()
    await h.cmd("setDirectory", REPO)
    h.page.load(`${SITE}/pricing`)
    await until(() => h.snap().site?.origin === SITE && !!h.snap().session)
    const first = h.snap().session!.id
    h.note("a note")
    await until(() => h.snap().review.notes.length === 1)

    await h.cmd("openProject", OTHER)
    await until(() => h.snap().site?.directory === OTHER && !!h.snap().session)
    assert.deepEqual([h.snap().site, h.snap().page.url, h.snap().review.notes.length], [{ origin: "", directory: OTHER }, "", 0])
    assert.notEqual(h.snap().session!.id, first)
    // Saved a moment after the change: until then there may be no file, or the one before.
    await until(() => settingsOf(h).folder === OTHER)
    assert.equal(settingsOf(h).lastUrl, undefined, "the next launch starts in this repo, not on the other one's page")

    // Back: the page it was on, its notes and its conversation.
    await h.cmd("openProject", REPO)
    await until(() => h.snap().site?.origin === SITE && h.snap().session?.id === first)
    assert.deepEqual([h.snap().page.url, h.snap().site!.directory, h.snap().review.notes.length], [`${SITE}/pricing`, REPO, 1])

    // Opening the project that is open changes nothing.
    const creates = h.w.creates
    await h.cmd("openProject", REPO)
    assert.deepEqual([h.snap().page.url, h.snap().session!.id, h.w.creates], [`${SITE}/pricing`, first, creates])
    await assert.rejects(Promise.resolve(h.cmd("openProject", "relative/path")))
  } finally {
    await h.close()
  }
})

test("an address belongs to the project that is open: the same one in another project is another site, and each keeps its notes and conversation", async () => {
  const h = await boot()
  const OTHER = folder("other")
  try {
    await h.connect()
    await h.cmd("setDirectory", REPO)
    h.page.load(`${SITE}/pricing`)
    await until(() => h.snap().site?.origin === SITE && !!h.snap().session)
    const first = h.snap().session!.id
    h.note("the first project's note")
    await until(() => h.snap().review.notes.length === 1)

    // Another project, and its server now answers at the address the first one's did (a port is
    // whoever's dev server took it): the address is this project's, not a way back to the first.
    await h.cmd("openProject", OTHER)
    await until(() => h.snap().site?.directory === OTHER && !!h.snap().session)
    const second = h.snap().session!.id
    h.page.load(`${SITE}/`)
    await until(() => h.snap().site?.origin === SITE && !!h.snap().session)
    assert.deepEqual([h.snap().site, h.snap().session!.id, h.snap().review.notes.length], [{ origin: SITE, directory: OTHER }, second, 0])
    h.note("the second project's note")
    await until(() => h.w.prompts.length === 2)
    // The first project's note may reach the agent after this one: found by its words.
    const sent = h.w.prompts.find((p) => p.text.includes("the second project's note"))
    assert.deepEqual([sent?.session, h.snap().review.notes.map((n) => n.text)], [second, ["the second project's note"]])

    // Each project opens on its own page at that address, with its own notes and conversation.
    await h.cmd("openProject", REPO)
    await until(() => h.snap().session?.id === first)
    assert.deepEqual([h.snap().page.url, h.snap().site, h.snap().review.notes.map((n) => n.text)], [`${SITE}/pricing`, { origin: SITE, directory: REPO }, ["the first project's note"]])
    await h.cmd("openProject", OTHER)
    await until(() => h.snap().session?.id === second)
    assert.deepEqual([h.snap().page.url, h.snap().site, h.snap().review.notes.map((n) => n.text)], [`${SITE}/`, { origin: SITE, directory: OTHER }, ["the second project's note"]])

    // The same page in both: the project changes under it, and what is shown with it.
    h.page.load(`${SITE}/pricing`)
    await until(() => h.snap().page.url === `${SITE}/pricing`)
    await h.cmd("openProject", REPO)
    await until(() => h.snap().session?.id === first)
    assert.deepEqual([h.snap().site!.directory, h.snap().review.notes.map((n) => n.text)], [REPO, ["the first project's note"]])
  } finally {
    await h.close()
  }
})

test("the conversation is the project's: the page at another address keeps it on screen, and each address keeps its own notes", async () => {
  const h = await boot()
  const LIVE = "https://live.example"
  try {
    await h.ready()
    const first = h.snap().session!.id
    h.note("at the first address")
    await until(() => h.w.prompts.length === 1)
    await turn(h)
    await until(() => h.snap().review.notes[0]?.status === "done")

    // Another address (the live site, another port, a sign-in page): the same conversation, never
    // off screen; the notes shown are this address's.
    h.page.load(`${LIVE}/`)
    await until(() => h.snap().site?.origin === LIVE)
    assert.deepEqual([h.snap().session?.id, h.snap().review.notes.length], [first, 0])
    h.note("at the second address")
    await until(() => h.w.prompts.length === 2)
    assert.deepEqual(h.w.prompts.map((p) => p.session), [first, first])
    // What the agent says of a note reaches it at whichever address it was made.
    await turn(h)
    await until(() => h.snap().review.notes[0]?.status === "done")

    // A new conversation begun there is the one the first address comes back to.
    await h.cmd("newSession")
    await until(() => !!h.snap().session && h.snap().session!.id !== first)
    const second = h.snap().session!.id
    h.page.load(`${SITE}/`)
    await until(() => h.snap().site?.origin === SITE)
    assert.deepEqual([h.snap().session?.id, h.snap().review.notes.map((n) => n.text)], [second, ["at the first address"]])
  } finally {
    await h.close()
  }
})

/** An alt+Enter note: it goes to the background conversation beside the open one. */
const bgNote = (h: H, id: string, text: string) =>
  h.page.message({ type: "note", note: { id, text, url: `${SITE}/`, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }, targets: [], area: null, strokes: [], bounds: { x: 1, y: 2, w: 3, h: 4 }, lane: "bg" } })
/** The notes of the first address (SITE), as they are on disk: what is there while the page is at another. */
const notesOnDisk = (h: H) => {
  try {
    const saved = JSON.parse(fs.readFileSync(path.join(h.dir, "reviews", `${encodeURIComponent(SITE)}.json`), "utf8")) as { notes: { n: number; status: string }[] }
    return saved.notes.map((n) => `${n.n}:${n.status}`).join(" ")
  } catch {
    return "" // not written yet
  }
}

test("the background conversation is the conversation's: made at one address, it is the one at another, and it is there again after another conversation was looked at", async () => {
  const h = await boot()
  const LIVE = "https://live.example"
  try {
    const first = await h.ready()
    h.page.load(`${LIVE}/`)
    await until(() => h.snap().site?.origin === LIVE)
    bgNote(h, "bg1", "made at the second address")
    await until(() => h.w.prompts.length === 1)
    const bg = h.w.prompts[0]!.session
    assert.notEqual(bg, first)
    await turn(h, bg)

    // Back at the first address: the same background conversation, not a second one.
    h.page.load(`${SITE}/`)
    await until(() => h.snap().site?.origin === SITE)
    bgNote(h, "bg2", "made at the first address")
    await until(() => h.w.prompts.length === 2)
    assert.deepEqual([h.w.prompts[1]!.session, h.w.creates], [bg, 2])
    await turn(h, bg)

    // Another conversation looked at, and this one come back to: its background one still.
    await h.cmd("newSession")
    await until(() => !!h.snap().session && h.snap().session!.id !== first)
    await h.cmd("openSession", first)
    await until(() => h.snap().session?.id === first)
    bgNote(h, "bg3", "after looking at another")
    await until(() => h.w.prompts.length === 3)
    assert.deepEqual([h.w.prompts[2]!.session, h.w.creates], [bg, 3])
  } finally {
    await h.close()
  }
})

test("settings from before, when each address had its own conversation: the project takes the one of the address seen last, its background one, and every pin", async () => {
  const OTHER = folder("other")
  const LIVE = "https://live.example"
  const sites = {
    [SITE]: { directory: REPO, session: "s_old", bg: "s_oldbg", pinned: ["s_a"], seen: 1 },
    [`${LIVE}#1`]: { directory: REPO, session: "s_new", bg: "s_newbg", pinned: ["s_b", "s_a"], url: `${LIVE}/`, seen: 5 },
    "b42:repo#1": { directory: REPO, session: "s_home" },
    [`${SITE}#2`]: { directory: OTHER, session: "s_other", seen: 9 },
  }
  const h = await boot({ settings: { version: 1, folder: REPO, lastUrl: `${LIVE}/`, sites } })
  try {
    const saved = await savedOnce(h, (s) => s.projects)
    assert.deepEqual(saved.projects, {
      [REPO]: { session: "s_new", bg: { s_new: "s_newbg", s_old: "s_oldbg" }, pinned: ["s_b", "s_a"] },
      [OTHER]: { session: "s_other" },
    })
    const { seen: _, ...live } = saved.sites[`${LIVE}#1`]
    assert.deepEqual(live, { directory: REPO, url: `${LIVE}/` }, "what stays the address's")
    assert.deepEqual(saved.sites["b42:repo#1"], { directory: REPO })
  } finally {
    await h.close()
  }
})

test("a new conversation asked for while the page goes to another address of the project is the one the page has there", async () => {
  const h = await boot()
  const LIVE = "https://live.example"
  try {
    const first = await h.ready()
    await h.cmd("renameSession", first, "Used")
    h.page.load(`${LIVE}/`)
    await until(() => h.snap().site?.origin === LIVE)
    h.page.load(`${SITE}/`)
    await until(() => h.snap().site?.origin === SITE)
    const asked = h.cmd("newSession")
    h.page.load(`${LIVE}/`)
    await asked
    await until(() => h.snap().site?.origin === LIVE && !!h.snap().session && h.snap().session!.id !== first)
    const made = h.snap().session!.id
    assert.equal(h.w.creates, 2)
    h.page.load(`${SITE}/`)
    await until(() => h.snap().site?.origin === SITE)
    await sleep(50)
    assert.deepEqual([h.snap().session?.id, h.w.creates], [made, 2])
  } finally {
    await h.close()
  }
})

test("a new conversation is not made while nothing is said in the open one", async () => {
  const h = await boot()
  try {
    const first = await h.ready()
    await h.cmd("newSession")
    await sleep(50)
    assert.deepEqual([h.snap().session?.id, h.w.creates], [first, 1], "the open one is the new one")
    h.note("now something is said")
    await until(() => h.w.prompts.length === 1)
    await h.cmd("newSession")
    await until(() => !!h.snap().session && h.snap().session!.id !== first)
    assert.equal(h.w.creates, 2)
  } finally {
    await h.close()
  }
})

test("Stop and a deleted conversation reach every address: the notes waiting or at work at another one stop or fail too, and nothing goes by itself when the page is back there", async () => {
  const h = await boot()
  const LIVE = "https://live.example"
  try {
    const first = await h.ready()
    h.note("a")
    h.note("b")
    await until(() => h.notes() === "1:working 2:queued" && h.w.prompts.length === 1)
    h.page.load(`${LIVE}/`)
    await until(() => h.snap().site?.origin === LIVE && h.snap().session?.id === first)
    await h.cmd("stop")
    await until(() => notesOnDisk(h) === "1:failed 2:failed")
    h.page.load(`${SITE}/`)
    await until(() => h.snap().site?.origin === SITE)
    await sleep(150)
    assert.equal(h.notes(), "1:failed 2:failed")
    assert.equal(h.w.prompts.length, 1, "the waiting note did not go by itself")

    // Deleted from the other address while a note is at work here: it fails here too.
    await h.cmd("retryNote", h.snap().review.notes[0]!.id)
    await until(() => h.notes() === "1:working 2:failed" && h.w.prompts.length === 2)
    h.page.load(`${LIVE}/`)
    await until(() => h.snap().site?.origin === LIVE)
    await h.cmd("deleteSession", first)
    await until(() => notesOnDisk(h).startsWith("1:failed"))
  } finally {
    await h.close()
  }
})

test("another conversation comes on screen in one swap: what was said in it reaches the window before the window is told it is open", async () => {
  const h = await boot()
  try {
    const first = await h.ready()
    h.note("said in the first")
    await until(() => h.w.prompts.length === 1)
    await turn(h, first)
    await h.cmd("newSession")
    await until(() => !!h.snap().session && h.snap().session!.id !== first)
    const from = h.shell.sent.length
    await h.cmd("openSession", first)
    const opens = ([k, v]: [string, unknown]) => k === "state" && (v as AppState).session?.id === first
    await until(() => h.shell.sent.slice(from).some(opens))
    const sent = h.shell.sent.slice(from)
    const reset = sent.findIndex(([k, v]) => k === "chat" && (v as ChatEvent).type === "reset" && (v as ChatEvent & { session: string }).session === first)
    const told = sent.findIndex(opens)
    assert.ok(reset >= 0 && told > reset, `the reset (${reset}) before the state that opens it (${told})`)
    const items = (sent[reset]![1] as ChatEvent & { items: { kind: string }[] }).items
    assert.ok(items.some((i) => i.kind === "user"), "with what was said in it")
  } finally {
    await h.close()
  }
})

test("a conversation is a day's: the first thing said on a later day starts a new one, the earlier one stays in the list, and one opened from the list is gone on in", async () => {
  const h = await boot()
  const real = clock.now
  let ahead = 0
  clock.now = () => real() + ahead
  try {
    const first = await h.ready()
    // (The conversations' own times are the real clock's: `ahead` is a later day only while it is set.)
    // Nothing said yet: tomorrow it is still the conversation to say it in.
    ahead = 26 * 3_600_000
    await h.cmd("send", "tighten the header")
    await until(() => h.w.prompts.length === 1)
    assert.equal(h.w.prompts[0]!.session, first)
    // While the agent works in it, the next day too: said in the same one.
    await h.cmd("send", "and the footer")
    ahead = 0
    await turn(h)
    await until(() => h.w.prompts.length === 2)
    await turn(h)
    await until(() => h.snap().session?.busy === false && h.snap().session?.title !== "New conversation")
    assert.deepEqual(h.w.prompts.map((p) => p.session), [first, first])

    // A later day, nothing under way: what is said next is said in a new one.
    ahead = 26 * 3_600_000
    await h.cmd("send", "a new day")
    ahead = 0
    await until(() => h.w.prompts.length === 3)
    const second = h.w.prompts[2]!.session
    assert.notEqual(second, first)
    assert.deepEqual([h.snap().session?.id, h.snap().sessions.some((x) => x.id === first)], [second, true])
    await turn(h)
    await until(() => h.snap().session?.busy === false)

    // Today's deleted: back to the one before, though it is an earlier day's; not one more new one.
    ahead = 26 * 3_600_000
    await h.cmd("deleteSession", second)
    await until(() => h.snap().session?.id === first)
    assert.equal(h.snap().sessions.filter((x) => x.id !== first).length, 0)
    ahead = 0
    await h.cmd("send", "a third day")
    await until(() => h.w.prompts.length === 4)
    await turn(h)
    await until(() => h.snap().session?.busy === false)
    await h.cmd("runCommand", "clear", "")
    await until(() => !!h.snap().session && h.snap().session!.id !== first)

    // Opened from the list: theirs to go on in, whatever its day.
    await h.cmd("openSession", first)
    await until(() => h.snap().session?.id === first)
    ahead = 26 * 3_600_000
    await h.cmd("send", "back in the first")
    await until(() => h.w.prompts.length === 5)
    assert.equal(h.w.prompts[4]!.session, first)
  } finally {
    clock.now = real
    await h.close()
  }
})

test("setDirectory: the site on screen goes to the folder with its notes, unless the folder has this address already", async () => {
  const h = await boot()
  const [MOVED, OTHER] = [folder("moved"), folder("other")]
  try {
    await h.ready()
    const first = h.snap().session!.id
    h.note("made before the code moved")
    await until(() => h.snap().review.notes.length === 1)
    // The code moved (or the folder was the wrong one): the notes stay with the page.
    await h.cmd("setDirectory", MOVED)
    await until(() => !!h.snap().session && h.snap().session!.id !== first)
    const moved = h.snap().session!.id
    assert.deepEqual([h.snap().site, h.snap().review.notes.length], [{ origin: SITE, directory: MOVED }, 1])

    // Another project at the address, then the first one's folder chosen from there: its own place opens, and this one is kept.
    await h.cmd("openProject", OTHER)
    h.page.load(`${SITE}/`)
    await until(() => h.snap().site?.origin === SITE && !!h.snap().session)
    const other = h.snap().session!.id
    assert.deepEqual([h.snap().site!.directory, h.snap().review.notes.length], [OTHER, 0])
    await h.cmd("setDirectory", MOVED)
    await until(() => h.snap().session?.id === moved)
    assert.deepEqual([h.snap().site, h.snap().review.notes.length], [{ origin: SITE, directory: MOVED }, 1])
    await h.cmd("openProject", OTHER)
    await until(() => h.snap().session?.id === other)
    assert.deepEqual([h.snap().site, h.snap().review.notes.length], [{ origin: SITE, directory: OTHER }, 0])
  } finally {
    await h.close()
  }
})

test("the next launch: the address is opened in the project that was open, though another project had it first", async () => {
  const OTHER = folder("other")
  const sites = { [SITE]: { directory: REPO, session: "s_repo" }, [`${SITE}#2`]: { directory: OTHER, url: `${SITE}/about`, seen: 2 } }
  const note = (id: string) => ({ version: 1, enabled: true, draft: null, notes: [savedNote(id, 1, "done", `msg_${id}`, "s_gone")] })
  const h = await boot({ settings: { version: 1, folder: OTHER, lastUrl: `${SITE}/about`, sites }, reviews: { [SITE]: note("firsts"), [`${SITE}#2`]: note("seconds") } })
  try {
    // The shell loads the last address by itself (stubs/host.ts).
    await h.connect()
    await until(() => !!h.snap().session)
    assert.deepEqual([h.snap().page.url, h.snap().site, h.snap().review.notes.map((n) => n.text)], [`${SITE}/about`, { origin: SITE, directory: OTHER }, ["seconds"]])
  } finally {
    await h.close()
  }
})

test("a project whose folder is gone, at an address another project had first: the folder is asked for, now and at the next launch, and nothing of the project is lost", async () => {
  const sites = { [SITE]: { directory: REPO }, [`${SITE}#2`]: { directory: GONE, session: "s_x", pinned: ["s_x"] } }
  const note = (id: string) => ({ version: 1, enabled: true, draft: null, notes: [savedNote(id, 1, "done", `msg_${id}`, "s_gone")] })
  const reviews = { [SITE]: note("firsts"), [`${SITE}#2`]: note("seconds") }
  const shown = (h: { snap(): AppState }) => [h.snap().site, h.snap().missingFolder, h.snap().session, h.snap().review.notes.map((n) => n.text)]
  let h = await boot({ settings: { version: 1, folder: GONE, lastUrl: `${SITE}/about`, sites }, reviews })
  let saved: { folder?: string; lastUrl?: string; sites: Record<string, { directory: string }>; projects?: Record<string, { session?: string; pinned?: string[] }> }
  try {
    await h.connect()
    await until(() => h.snap().missingFolder === GONE)
    // The page goes on meanwhile (it finishes loading, a link is followed).
    h.page.load(`${SITE}/pricing`)
    await sleep(30)
    assert.deepEqual(shown(h), [{ origin: SITE }, GONE, null, ["seconds"]])
    // Quit before a folder was chosen: what the project had is still on disk.
    saved = await savedOnce(h, (s) => s.projects?.[GONE] && s.folder === GONE)
    const kept = saved.projects?.[GONE]
    assert.deepEqual([saved.folder, saved.sites[`${SITE}#2`]?.directory, kept?.session, kept?.pinned], [GONE, GONE, "s_x", ["s_x"]])
  } finally {
    await h.close()
  }
  // The next launch, with what was saved.
  h = await boot({ settings: { version: 1, folder: saved.folder, lastUrl: saved.lastUrl, sites: saved.sites, projects: saved.projects }, reviews })
  try {
    await h.connect()
    await until(() => h.snap().missingFolder === GONE)
    assert.deepEqual(shown(h), [{ origin: SITE }, GONE, null, ["seconds"]])
    const FOUND = folder("found")
    await h.cmd("setDirectory", FOUND)
    await until(() => !!h.snap().session)
    assert.deepEqual([h.snap().site, h.snap().review.notes.map((n) => n.text)], [{ origin: SITE, directory: FOUND }, ["seconds"]])
  } finally {
    await h.close()
  }
})

test("a project whose folder is gone leaves its notes to no one: another project at its address starts with none", async () => {
  const note = { version: 1, enabled: true, draft: null, notes: [savedNote("the gone project's", 1, "done", "msg_1", "s_gone")] }
  const h = await boot({ settings: { version: 1, folder: GONE, lastUrl: `${SITE}/`, sites: { [SITE]: { directory: GONE } } }, reviews: { [SITE]: note } })
  const NEW = folder("new")
  try {
    await h.connect()
    await until(() => h.snap().missingFolder === GONE)
    await h.cmd("openProject", NEW)
    h.page.load(`${SITE}/`)
    await until(() => h.snap().site?.origin === SITE && !!h.snap().session)
    assert.deepEqual([h.snap().site, h.snap().review.notes.length], [{ origin: SITE, directory: NEW }, 0])
  } finally {
    await h.close()
  }
})

test("a project with no page keeps its conversation while another project is open", async () => {
  const h = await boot()
  const [A, B] = [folder("a"), folder("b")]
  try {
    await h.connect()
    await h.cmd("setDirectory", A)
    await until(() => !!h.snap().session)
    const a = h.snap().session!.id
    await h.cmd("openProject", B)
    await until(() => !!h.snap().session && h.snap().session!.id !== a)
    const b = h.snap().session!.id
    await h.cmd("openProject", A)
    await until(() => !!h.snap().session && h.snap().session!.id !== b)
    assert.deepEqual([h.snap().site, h.snap().session!.id, h.w.creates], [{ origin: "", directory: A }, a, 2])
    await h.cmd("openProject", B)
    await until(() => h.snap().session?.id === b)
    assert.equal(h.w.creates, 2)
  } finally {
    await h.close()
  }
})

test("openProject goes back to the site that was open last, though another one's address changed last", async () => {
  const h = await boot()
  const ELSEWHERE = folder("elsewhere")
  try {
    await h.connect()
    await h.cmd("setDirectory", REPO)
    for (const url of [`${SITE}/a`, "http://other.test/b", `${SITE}/a`]) {
      h.page.load(url)
      await until(() => h.snap().page.url === url && !!h.snap().session)
      await sleep(5) // the clock moves between visits
    }
    await h.cmd("openProject", ELSEWHERE)
    await until(() => h.snap().site?.directory === ELSEWHERE)
    await h.cmd("openProject", REPO)
    await until(() => h.snap().site?.directory === REPO)
    assert.equal(h.snap().page.url, `${SITE}/a`)
  } finally {
    await h.close()
  }
})

type Info = { id: string; name?: string; url: string; current: boolean; agent?: string; command?: string }

test("agents are remembered: a second one starts clean, and going back to the first brings its repo, page and notes", async () => {
  const h = await boot()
  const ELSEWHERE = folder("elsewhere")
  try {
    await h.connect()
    await h.cmd("setDirectory", REPO)
    h.page.load(`${SITE}/pricing`)
    await until(() => h.snap().site?.origin === SITE && !!h.snap().session)
    const first = h.snap().session!.id
    h.note("a note")
    await until(() => h.snap().review.notes.length === 1)
    await h.cmd("setServerName", "Studio")

    // Another agent: nothing of the first one's is here, and the same address is another site.
    await h.connect("fake-agent --second")
    await until(() => h.snap().connection.status === "online" && h.snap().harness?.name === "fake-agent" && !h.snap().site)
    assert.deepEqual([h.snap().site, h.snap().page.url, h.snap().session], [null, "", null])
    await h.cmd("setDirectory", ELSEWHERE)
    h.page.load(`${SITE}/pricing`)
    await until(() => h.snap().site?.origin === SITE && !!h.snap().session)
    assert.deepEqual([h.snap().site!.directory, h.snap().review.notes.length], [ELSEWHERE, 0])

    const list = (await h.cmd("servers")) as Info[]
    assert.deepEqual(list.map((x) => [x.command, x.current, x.name]), [["fake-agent --second", true, "fake-agent"], ["fake-agent", false, "Studio"]])
    await assert.rejects(Promise.resolve(h.cmd("forgetServer", list[0]!.id)), "not the one in use")

    // Back, by its id alone.
    await h.cmd("useServer", list[1]!.id)
    await until(() => h.snap().session?.id === first)
    assert.deepEqual([h.snap().site, h.snap().page.url, h.snap().review.notes.length, h.snap().serverName], [{ origin: SITE, directory: REPO }, `${SITE}/pricing`, 1, "Studio"])

    // Forgotten: gone from the list, and no longer to be connected to.
    await h.cmd("forgetServer", list[0]!.id)
    assert.deepEqual(((await h.cmd("servers")) as Info[]).map((x) => x.command), ["fake-agent"])
    await assert.rejects(Promise.resolve(h.cmd("useServer", list[0]!.id)))
  } finally {
    await h.close()
  }
})

test("a folder that is not there is not opened, nor offered; projects of other agents are listed with their agent and open there", async () => {
  const h = await boot()
  const [SITE_DIR, APP] = [folder("site"), folder("app")]
  try {
    await h.connect()
    await h.cmd("setDirectory", SITE_DIR)
    await until(() => !!h.snap().session)
    const first = h.snap().session!.id
    // The agent once worked in a folder that is gone since: it is not offered.
    h.w.fa.sessions.set("s_old", { id: "s_old", cwd: GONE, history: [], model: "fake/alpha", effort: "default", mode: "build" })
    assert.deepEqual(await h.cmd("projects"), [SITE_DIR])

    await h.connect("fake-agent --second")
    await assert.rejects(Promise.resolve(h.cmd("openProject", GONE)), /is not a folder/)
    const creates = h.agents("fake-agent --second").creates
    await h.cmd("setDirectory", GONE)
    await until(() => h.snap().missingFolder === GONE)
    assert.deepEqual([h.snap().site?.directory, h.snap().session, h.agents("fake-agent --second").creates], [undefined, null, creates])
    await h.cmd("setDirectory", APP)
    await until(() => !!h.snap().session)
    assert.equal(h.snap().missingFolder, undefined)

    type P = { directory: string; server?: string; on: string; open?: true }
    const all = (await h.cmd("allProjects")) as P[]
    assert.deepEqual(all.map((p) => [p.directory, !!p.server, !!p.open]), [[APP, false, true], [SITE_DIR, true, false]])

    // One choice: the other agent, and its project.
    await h.cmd("openProject", SITE_DIR, all[1]!.server)
    await until(() => h.snap().session?.id === first)
    assert.deepEqual([(await h.cmd("servers") as Info[]).find((x) => x.current)!.command, h.snap().site], ["fake-agent", { origin: "", directory: SITE_DIR }])
  } finally {
    await h.close()
  }
})

test("startSite asks the agent in the repo's conversation, and opens the address its answer ends with", async () => {
  const h = await boot()
  try {
    await h.connect()
    await assert.rejects(Promise.resolve(h.cmd("startSite")), "no repo: nobody to ask")
    await h.cmd("setDirectory", REPO)
    await until(() => !!h.snap().session)
    const id = h.snap().session!.id
    await h.cmd("startSite")
    await until(() => h.w.prompts.length === 1)
    const sent = h.w.prompts[0]!.text
    assert.match(sent, /^Get this project's site running/)
    assert.doesNotMatch(sent, /another computer/, "the agent is on this computer: localhost opens")
    assert.match(sent, /background command of your shell tool/)
    assert.match(sent, /SITE: <address>$/)
    assert.equal(h.snap().startingSite, true)

    // It asks instead of answering: nothing opens, and the app goes on waiting for an address.
    await (await h.agent.turn(id)).say("Which of the two apps, web or docs?")
    await turn(h, id)
    await until(() => !h.snap().startingSite)
    await sleep(50)
    assert.equal(h.snap().page.url, "")

    // The answer to the question brings the address, on a line of its own; other addresses in the reply are not it.
    await h.cmd("send", "web")
    await until(() => h.w.prompts.length === 2)
    await (await h.agent.turn(id)).say("Started `npm run dev` (docs are at http://docs.test/).\n\nSITE: http://127.0.0.1:5173/\n")
    await turn(h, id)
    await until(() => h.snap().page.url !== "")
    assert.equal(h.snap().page.url, "http://127.0.0.1:5173/")
    await until(() => h.snap().site?.origin === "http://127.0.0.1:5173" && h.snap().session?.id === id)
    assert.deepEqual(h.snap().site, { origin: "http://127.0.0.1:5173", directory: REPO })

    // Once a page is open, a later reply with such a line moves nothing.
    await h.cmd("send", "and docs?")
    await until(() => h.w.prompts.length === 3)
    await (await h.agent.turn(id)).say("SITE: http://elsewhere.test/")
    await turn(h, id)
    await sleep(80)
    assert.equal(h.snap().page.url, "http://127.0.0.1:5173/")
  } finally {
    await h.close()
  }
})

test("a note fired while the site's conversation is still opening does not create a second one", async () => {
  const h = await boot()
  try {
    await h.connect()
    h.page.load(`${SITE}/`)
    const opening = h.cmd("setDirectory", REPO) // not awaited: the reviewer is fast
    h.note("first")
    await opening
    await until(() => h.w.prompts.length === 1)
    assert.equal(h.w.creates, 1)
    assert.equal(h.w.prompts[0]!.session, h.snap().session!.id)
  } finally {
    await h.close()
  }
})

test("relaunch after the conversation was deleted: its notes fail, they are not called done", async () => {
  const h = await boot({
    settings: savedSite({ session: "s_gone" }),
    reviews: { [SITE]: { version: 1, notes: [savedNote("a", 1, "working", "msg_a", "s_gone"), savedNote("b", 2, "queued", "msg_b", "s_gone")] } },
  })
  try {
    assert.equal(h.notes(), "1:working 2:queued", "before connecting nothing is known")
    await h.connect()
    await until(() => !!h.snap().session)
    await until(() => h.notes() === "1:failed 2:failed")
    assert.notEqual(h.snap().session!.id, "s_gone")
  } finally {
    await h.close()
  }
})

test("relaunch: the conversation is the one saved, finished notes stay done, and nothing is sent again", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    h.note("a")
    await until(() => h.notes() === "1:working")
    await turn(h, s)
    await until(() => h.notes() === "1:done")
    await h.relaunch() // (a quit writes what is pending)
    await h.connect()
    await until(() => !!h.snap().session)
    await sleep(100)
    assert.equal(h.snap().session!.id, s, "the saved conversation is reused")
    assert.deepEqual([h.notes(), h.w.creates, h.w.prompts.length], ["1:done", 1, 1])
  } finally {
    await h.close()
  }
})

test("one note is one turn: the next goes when the one before is done, and not while a typed message runs", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    h.note("a")
    h.note("b")
    h.note("c")
    await until(() => h.notes() === "1:working 2:queued 3:queued" && h.w.prompts.length === 1)
    assert.deepEqual(h.snap().review.notes.map((n) => !!n.sent), [true, false, false], "only the first is with the agent")
    await turn(h, s)
    await until(() => h.w.prompts.length === 2 && h.notes() === "1:done 2:working 3:queued")
    await turn(h, s)
    await until(() => h.w.prompts.length === 3)
    await turn(h, s)
    await until(() => h.notes() === "1:done 2:done 3:done")

    // A message typed in the chat starts a run: a note made right after waits, even before the
    // agent has it.
    const before = h.w.prompts.length
    await h.cmd("send", "make the header blue")
    h.note("d")
    await until(() => h.notes() === "1:done 2:done 3:done 4:queued" && h.w.prompts.length > before)
    await sleep(100)
    assert.equal(h.w.prompts.length, before + 1, "only the typed message went; the note waits")
    assert.equal(h.snap().review.notes[3]?.sent, undefined)
    await turn(h, s)
    await until(() => h.w.prompts.length === before + 2)
    await turn(h, s)
    await until(() => h.notes() === "1:done 2:done 3:done 4:done")
  } finally {
    await h.close()
  }
})

test("a prompt of the app's own holds a note like a typed one, and so does the agent's /compact", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    h.note("a")
    await until(() => h.w.prompts.length === 1)
    await turn(h, s)
    await until(() => h.notes() === "1:done")
    await sleep(50)

    // Commit changes starts a run before the agent has it: the note made right after waits.
    const before = h.w.prompts.length
    await h.cmd("commitChanges", "Tidy the hero")
    h.note("b")
    await until(() => h.notes() === "1:done 2:queued" && h.w.prompts.length > before)
    await sleep(100)
    assert.equal(h.w.prompts.length, before + 1, "only the commit prompt went; the note waits")
    await turn(h, s)
    await until(() => h.w.prompts.length === before + 2)
    await turn(h, s)
    await until(() => h.notes() === "1:done 2:done")
    await sleep(50)

    // The agent's own /compact is a turn of its: the note waits for it, then goes.
    await until(() => h.snap().can?.compact === true)
    await h.cmd("runCommand", "compact", "")
    h.note("c")
    await until(() => h.w.prompts.length === before + 3)
    assert.equal(lastPrompt(h).text, "/compact")
    await sleep(100)
    assert.equal(h.w.prompts.length, before + 3, "the note waits for the summary")
    await turn(h, s)
    await until(() => h.w.prompts.length === before + 4)
  } finally {
    await h.close()
  }
})

test("the page is laid out where the window last put it, hidden, before it loads; the window's word is kept for the next start", async () => {
  const at = { x: 12, y: 60, width: 900, height: 700 }
  const h = await boot({ settings: { ...savedSite(), pageBounds: at } })
  const saved = () => settingsOf(h).pageBounds as unknown
  try {
    // As the shell starts it (stubs/host.ts, like index.ts): its place of last time, out of sight, the last address.
    assert.deepEqual(h.core.lastPageBounds(), at)
    assert.deepEqual(h.page.calls.slice(0, 3), [["bounds", at], ["bounds", null], ["load", `${SITE}/`]])
    // What was sent to the window before it could listen is there for it to ask for.
    assert.equal(h.snap().page.url, `${SITE}/`)
    // The window's own word shows the page, and is where the next start begins.
    const now = { x: 12, y: 60, width: 640, height: 700 }
    await h.cmd("setPageBounds", now)
    assert.deepEqual(h.page.calls.at(-1), ["bounds", now])
    await until(() => JSON.stringify(saved()) === JSON.stringify(now))
    // A dialog over the page hides it; that is no place to come back to.
    await h.cmd("setPageBounds", null)
    assert.deepEqual(h.page.calls.at(-1), ["bounds", null])
    await sleep(400)
    assert.deepEqual(saved(), now)
  } finally {
    await h.close()
  }
})

test("the page's place, said many times a second while the window is resized, is written once it has come to rest, and at quit", async () => {
  const h = await boot({ settings: savedSite() })
  const file = path.join(h.dir, "settings.json")
  const saved = () => JSON.parse(fs.readFileSync(file, "utf8")).pageBounds as unknown
  // Every write of a file ends in a rename onto it (store.ts): counted, not timed.
  const rename = fs.renameSync
  let writes = 0
  fs.renameSync = ((from: fs.PathLike, to: fs.PathLike) => {
    if (to === file) writes++
    rename(from, to)
  }) as typeof fs.renameSync
  try {
    await sleep(600) // (what the start has to write is written)
    writes = 0
    // A second of a window being resized: another place every 40 ms.
    const place = (i: number) => ({ x: 12, y: 60, width: 900 - i, height: 700 })
    for (let i = 1; i <= 25; i++) {
      await h.cmd("setPageBounds", place(i))
      await sleep(40)
    }
    assert.equal(writes, 0, "nothing is written while the place keeps changing")
    // (In memory it is the newest at once: whoever asks the controller gets that.)
    assert.deepEqual(h.core.lastPageBounds(), place(25))
    await until(() => writes > 0)
    await sleep(500)
    assert.equal(writes, 1, "one write, once it has come to rest")
    assert.deepEqual(saved(), place(25))
    // A quit in the middle of a resize: the last place is on disk all the same.
    await h.cmd("setPageBounds", place(30))
    await h.core.dispose()
    assert.deepEqual(saved(), place(30))
  } finally {
    fs.renameSync = rename
    await h.close()
  }
})

test("a first start, or a place on disk that is no rectangle: the page still loads hidden, with no place of last time", async () => {
  for (const pageBounds of [undefined, { x: 0, y: 0, width: 0, height: 700 }, { x: 0, y: 0, width: Infinity, height: 700 }, "wide"]) {
    const h = await boot({ settings: { ...savedSite(), ...(pageBounds === undefined ? {} : { pageBounds }) } })
    try {
      assert.equal(h.core.lastPageBounds(), undefined)
      assert.deepEqual(h.page.calls.slice(0, 2), [["bounds", null], ["load", `${SITE}/`]])
    } finally {
      await h.close()
    }
  }
})

test("relaunch with a note that was waiting in the app: it is sent, pictures and all, from what was kept on disk", async () => {
  const held = { id: "b", n: 1, text: "b", status: "queued", lane: "main", held: true, anchor: {} }
  const lost = { id: "c", n: 2, text: "c", status: "queued", lane: "main", held: true, anchor: {} }
  const h = await boot({
    settings: savedSite(),
    reviews: { [SITE]: { version: 1, notes: [held, lost] } },
    outbox: { b: { text: "UI review note 1\nNote: b", files: [{ name: "note-1.jpg", uri: `data:image/jpeg;base64,${Buffer.from("ABC").toString("base64")}` }] } },
  })
  try {
    await h.connect()
    // The lane is free, so the waiting one goes.
    await until(() => h.w.prompts.length === 1)
    assert.deepEqual([lastPrompt(h).text, lastPrompt(h).images], ["UI review note 1\nNote: b", ["ABC"]])
    await until(() => h.notes() === "1:working 2:queued")
    // The one after it has nothing on disk to send: it fails when its turn comes, and says so.
    await turn(h)
    await until(() => h.notes() === "1:done 2:failed")
    assert.match(h.snap().review.notes[1]!.error ?? "", /screenshot is gone/)
  } finally {
    await h.close()
  }
})

test("an OpenCode server saved by an earlier version is put aside at start: not connected to, its password gone, what was its own kept on disk, and said once", async () => {
  const space = { folder: "/agent-repo", sites: { [`${SITE}#a`]: { directory: "/agent-repo" } }, prefix: "srv_b~" }
  const settings = {
    version: 1,
    server: { url: "http://box.example:4096", password: "plain:secret-pw", name: "Studio" },
    current: "srv_a",
    servers: [
      { id: "srv_a", url: "http://box.example:4096", password: "plain:secret-pw", name: "Studio" },
      { id: "srv_l", local: true },
      { id: "srv_b", agent: "claude", command: ["claude-agent-acp"], space },
    ],
    prefix: "",
    folder: "/repo",
    lastUrl: `${SITE}/`,
    sites: { [SITE]: { directory: "/repo", session: "ses_9" } },
    defaultModel: { providerID: "anthropic", id: "sonnet" },
  }
  const review = { version: 1, notes: [savedNote("n1", 1, "done", "msg_1", "ses_9")] }
  const h = await boot({ settings, reviews: { [SITE]: review } })
  try {
    await sleep(300)
    assert.equal(h.snap().connection.status, "unconfigured", "nothing is connected to")
    assert.equal(h.w.fa.starts, 0)
    assert.equal(h.snap().harness, undefined)
    assert.equal(h.snap().serversRetired, true, "the connect screen says so")
    assert.equal(h.core.lastUrl(), "", "its page is not opened")
    assert.equal(h.snap().site, null)
    // Written a moment after the change (the store's debounce), later on a busy computer.
    await until(() => settingsOf(h).retired)
    const saved = settingsOf(h)
    assert.ok(!JSON.stringify(saved).includes("secret-pw"), "the password is gone from the settings")
    assert.deepEqual(saved.servers, [{ id: "srv_b", agent: "claude", command: ["claude-agent-acp"], space }], "the agent stays, with what is its own")
    assert.equal(saved.server, undefined)
    assert.equal(saved.current, undefined)
    assert.deepEqual(saved.sites, {})
    assert.notEqual(saved.prefix, "", "the next agent's notes are kept under a prefix of its own")
    assert.deepEqual(
      saved.retired,
      [
        { id: "srv_a", url: "http://box.example:4096", name: "Studio", space: { folder: "/repo", lastUrl: `${SITE}/`, defaultModel: settings.defaultModel, sites: settings.sites, prefix: "" } },
        { id: "srv_l", local: true },
      ],
      "what was the server's own is kept as it was",
    )
    assert.ok(fs.existsSync(path.join(h.dir, "reviews", `${encodeURIComponent(SITE)}.json`)), "its notes stay on disk")
    assert.deepEqual(h.snap().review.notes, [], "and are not reached")
    // The connect screen closes: said once.
    await h.cmd("leaveSsh")
    assert.equal(h.snap().serversRetired, undefined)
    await until(() => settingsOf(h).retired && settingsOf(h).serversRetired === undefined)
    // An agent started now starts clean.
    await h.ready()
    assert.deepEqual([h.snap().site, h.snap().review.notes], [{ origin: SITE, directory: REPO }, []])
  } finally {
    await h.close()
  }
})

test("the agent does not start at launch, and can later: the app tries again by itself", async () => {
  const h = await boot()
  try {
    await h.ready()
    await h.relaunch() // (a quit writes what is pending)
    // The saved agent dies at once each time it is started: offline, and tried again.
    h.w.fa.dieAfterInit = true
    await until(() => h.snap().connection.status === "offline", 10_000)
    const c = h.snap().connection
    assert.equal(c.status === "offline" && c.retry, true, "said to be tried again")
    const starts = h.w.fa.starts
    h.w.fa.dieAfterInit = false
    await until(() => h.snap().connection.status === "online", 10_000)
    assert.ok(h.w.fa.starts > starts, "started again without being asked")
    await until(() => !!h.snap().session)
  } finally {
    await h.close()
  }
})

test("settings from a newer version are left alone, and the user is told", async () => {
  const future = { version: 2, shape: "unknown to this build" }
  const h = await boot({ settings: future })
  try {
    await until(() => h.shell.dialogs.length === 1)
    await h.connect()
    await sleep(400) // longer than the store's debounce
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.dir, "settings.json"), "utf8")), future)
  } finally {
    await h.close()
  }
})

/** A fake agent that takes `ms` to answer `initialize` (one slow to start), and why its process
 *  ended. */
function slowAgent(h: H, command: string, ms: number) {
  const w = h.agents(command)
  w.fa.startDelay = ms
  const ends: string[] = []
  const connect = w.fa.connect.bind(w.fa)
  w.fa.connect = () => {
    const t = connect()
    void t.exited.then((why) => ends.push(why))
    return t
  }
  return { w, ends }
}

test("an agent that finishes starting after another was chosen meanwhile lets go of it, and the choice stays", async () => {
  const h = await boot()
  try {
    const slow = slowAgent(h, "slow", 500)
    const started = h.connect("slow")
    await sleep(50) // it is starting, and answers in a moment
    await h.connect() // the reviewer's own choice, at once
    await until(() => h.snap().connection.status === "online")
    const url = (h.snap().connection as { url?: string }).url
    await started
    await sleep(50)
    assert.equal((h.snap().connection as { url?: string }).url, url, "the window keeps the agent chosen meanwhile")
    assert.deepEqual(((await h.cmd("servers")) as { command?: string; current: boolean }[]).map((x) => [x.command, x.current]), [[FAKE, true]], "and that one alone is saved")
    assert.equal(slow.w.creates, 0, "the one overtaken opened nothing")
    assert.deepEqual(slow.ends.length, 1, "its process ended")
  } finally {
    await h.close()
  }
})

test("Disconnect during a slow start: the agent it was for does not come back", async () => {
  const h = await boot()
  try {
    const slow = slowAgent(h, "slow", 500)
    const started = h.connect("slow")
    await sleep(50)
    await h.cmd("disconnect")
    await started
    await sleep(50)
    assert.equal(h.snap().connection.status, "unconfigured", "still disconnected")
    assert.deepEqual(await h.cmd("servers"), [], "nothing of it is saved")
    assert.equal(slow.w.creates, 0)
    assert.deepEqual(slow.ends.length, 1, "its process ended")
  } finally {
    await h.close()
  }
})

test("forgetting the agent last used leaves nothing of it for the agent connected after it", async () => {
  const h = await boot()
  try {
    await h.connect()
    await h.cmd("setDirectory", REPO)
    h.page.load(`${SITE}/`)
    await until(() => h.snap().site?.origin === SITE && !!h.snap().session)
    h.note("A note")
    await until(() => h.snap().review.notes.length === 1)

    const [mine] = (await h.cmd("servers")) as Info[]
    await h.cmd("disconnect")
    await h.cmd("forgetServer", mine!.id)
    assert.deepEqual(await h.cmd("servers"), [], "gone from the list")

    await h.connect("fake-agent --second")
    await until(() => h.snap().connection.status === "online")
    assert.deepEqual([h.snap().site, h.snap().page.url, h.snap().session], [null, "", null], "no site of the one forgotten")
    assert.deepEqual(h.snap().review.notes, [], "nor its notes")
    // Its notes are kept under a prefix of its own, as they are when the one before is not forgotten.
    await sleep(400) // the store's debounce
    assert.notEqual(settingsOf(h).prefix, "")
  } finally {
    await h.close()
  }
})

for (const works of [true, false])
  test(`the saved agent, slow to come back at launch, ${works ? "does not take over from a choice made meanwhile" : "is still used when the choice made meanwhile can't start"}`, async () => {
    const h = await boot()
    try {
      const slow = slowAgent(h, "slow", 0)
      await h.connect("slow")
      const saved = (h.snap().connection as { url?: string }).url
      slow.w.fa.startDelay = 400
      await h.relaunch()
      await sleep(50) // it is on its way back
      if (!works) h.agents("other").fa.connect = () => { throw new Error("no such program") }
      const said = await h.connect("other").then(() => "", String)
      assert.equal(said.includes("no such program"), !works, said)
      await sleep(600)
      assert.equal(h.snap().connection.status, "online")
      assert.equal((h.snap().connection as { url?: string }).url === saved, !works)
    } finally {
      await h.close()
    }
  })
