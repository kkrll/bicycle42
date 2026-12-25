// The controller's unhappy paths, on: the message box, canvas notes, the app's slash commands, the
// model a conversation starts with, and what conversations are called. The harness, and what it
// stands in for: controller-harness.ts.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { SITE, sleep, until, folder, REPO, boot, turn, lastPrompt, settingsOf, savedOnce, savedSite, shot } from "./controller-harness"

// ── the message box ─────────────────────────────────────────────────────────────────────────────

test("send: a file mention goes as a link to the file under the site's folder; steer joins the turn under way, queue waits", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    const text = "make @hero.tsx and @src/ui match"
    await h.cmd("send", text, [], {
      mentions: [
        { kind: "file", id: "src/hero.tsx", start: 5, end: 14 },
        { kind: "folder", id: "src/ui", start: 19, end: 26 },
        { kind: "nonsense", id: "x", start: 0, end: 1 },
      ],
      delivery: "steer",
    })
    // Nothing under way: it is a turn of its own.
    await until(() => h.w.prompts.length === 1)
    assert.deepEqual(lastPrompt(h), { session: s, text, images: [], links: [`file://${REPO}/src/hero.tsx`, `file://${REPO}/src/ui`] })
    // While that turn goes on, steer joins it; queue waits for it to end.
    await h.cmd("send", "and smaller", [], { delivery: "steer" })
    await until(() => h.w.fa.steered.length === 1)
    await h.cmd("send", "plain")
    await sleep(50)
    assert.equal(h.w.prompts.length, 1)
    await turn(h, s)
    await until(() => h.w.prompts.length === 2)
    assert.equal(lastPrompt(h).text, "plain")
  } finally {
    await h.close()
  }
})

test("mentions: files and folders of the site's code, best first, at most 20", async () => {
  const h = await boot()
  const work = folder("mentions")
  fs.mkdirSync(path.join(work, "src"), { recursive: true })
  for (let i = 0; i < 25; i++) fs.writeFileSync(path.join(work, "src", `store${i}.ts`), "")
  fs.writeFileSync(path.join(work, "README.md"), "")
  try {
    await h.ready(work)
    const found = (await h.cmd("mentions", "store")) as { kind: string; id: string }[]
    assert.equal(found.length, 20)
    assert.ok(found.every((o) => o.kind === "file" && /^src\/store\d+\.ts$/.test(o.id)), JSON.stringify(found))
    const folders = (await h.cmd("mentions", "src")) as { kind: string; id: string }[]
    assert.deepEqual([folders[0]!.kind, folders[0]!.id], ["folder", "src"], "the folder itself first")
  } finally {
    await h.close()
  }
})

test("commands, runCommand, cancelQueued: the agent's own, run in the open conversation; a waiting message is taken out of the queue", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    const theirs = async () => ((await h.cmd("commands")) as { name: string; builtin?: true }[]).filter((c) => !c.builtin)
    await until(() => h.snap().can?.compact === true)
    assert.deepEqual(await theirs(), [{ name: "review", description: "Review" }])

    await h.cmd("runCommand", "review", "the hero")
    await until(() => h.w.prompts.length === 1)
    assert.deepEqual([lastPrompt(h).session, lastPrompt(h).text], [s, "/review the hero"])

    // A message sent while that runs waits; taken out, it never goes.
    await h.cmd("send", "never mind")
    const waiting = [...new Set(h.chat().flatMap((e) => (e.type === "item" && e.item.kind === "user" && e.item.pending && e.item.text === "never mind" ? [e.item.id] : [])))]
    assert.equal(waiting.length, 1)
    await h.cmd("cancelQueued", waiting[0])
    await until(() => h.chat().some((e) => e.type === "remove" && e.item === waiting[0]))
    await turn(h, s)
    await sleep(100)
    assert.equal(h.w.prompts.length, 1)
  } finally {
    await h.close()
  }
})

test("cancelNote: a note waiting in the app is stopped and stays on the list; one the agent has is no longer waiting", async () => {
  const h = await boot()
  try {
    await h.ready()
    const [a, b] = [h.note("a"), h.note("b")]
    await until(() => h.notes() === "1:working 2:queued" && h.w.prompts.length === 1)
    await assert.rejects(h.cmd("cancelNote", "nope"), /no longer waiting/)
    await h.cmd("cancelNote", b)
    assert.equal(h.notes(), "1:working 2:failed")
    assert.deepEqual([h.snap().review.notes[1]!.stopped, h.snap().review.notes[1]!.error], [true, "Cancelled."])
    await assert.rejects(h.cmd("cancelNote", a), /no longer waiting/, "only a waiting note")
    await sleep(50)
    assert.equal(h.w.prompts.length, 1, "nothing of it reached the agent")
  } finally {
    await h.close()
  }
})

// ── canvas notes ─────────────────────────────────────────────────────────────────────────────────

const EDITS = [
  { kind: "gap", selector: "main", tag: "main", label: "Section · Plans", prop: "gap", from: "16px", to: "32px" },
  { kind: "hide", selector: "span.badge", tag: "span", label: "Badge · New" },
]
const EDITS_NAME = '2 canvas edits: gap 16px → 32px, removed "Badge · New"'
const canvasNote = (id: string, extra: Record<string, unknown> = {}) => ({
  type: "note",
  note: { id, text: "", url: `${SITE}/`, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }, targets: [], area: null, strokes: [], bounds: { x: 100, y: 100, w: 200, h: 100 }, edits: EDITS, ...extra },
})
/** A picture stand-in whose JPEG is its name (every crop and resize of it is still "it"). */

test("a canvas note: before and after pictures, the edits switched off only for the first, then on again", async () => {
  const h = await boot()
  try {
    await h.ready()
    // What the page shows decides the picture: the edits are on until the overlay is told otherwise.
    let on = true
    h.page.capture = () => shot(on ? "after" : "before")
    h.page.sent.length = 0
    h.page.message(canvasNote("c1"))
    await until(() => h.page.sent.some((m) => m.type === "edits"))
    assert.deepEqual(h.page.sent.find((m) => m.type === "edits"), { type: "edits", id: "c1", show: false })
    assert.equal(h.page.sent.some((m) => m.type === "captured"), false, "the note card stays hidden until both pictures are taken")
    assert.equal(h.w.prompts.length, 0)
    // An answer about another note, or about the wrong state, is not the one waited for.
    h.page.message({ type: "edits-shown", id: "other", show: false })
    h.page.message({ type: "edits-shown", id: "c1", show: true })
    await sleep(50)
    assert.equal(h.page.sent.filter((m) => m.type === "edits").length, 1)

    on = false
    h.page.message({ type: "edits-shown", id: "c1", show: false })
    await until(() => h.page.sent.filter((m) => m.type === "edits").length === 2)
    assert.deepEqual(h.page.sent.filter((m) => m.type === "edits")[1], { type: "edits", id: "c1", show: true })
    on = true
    h.page.message({ type: "edits-shown", id: "c1", show: true })

    await until(() => h.w.prompts.length === 1)
    const order = h.page.sent.filter((m) => m.type === "edits" || m.type === "captured").map((m) => (m.type === "edits" ? `edits:${m.show}` : "captured"))
    assert.deepEqual(order, ["edits:false", "edits:true", "captured"])
    const body = lastPrompt(h)
    assert.deepEqual(body.images, ["before", "after", "after"], "the area before, after, and the viewport")
    assert.match(body.text, /^Image 1 is .*before the canvas edits/m)
    assert.match(body.text, /^1\. Gap in "Section · Plans": 16px → 32px\. \[main\]$/m)
    // Named the same in the list, on the pin and in the prompt's Note line (which the chat shows).
    const row = h.snap().review.notes[0]!
    assert.equal(row.text, EDITS_NAME)
    assert.deepEqual(row.edits, ['Gap in "Section · Plans": 16px → 32px.', 'Removed "Badge · New".'])
    assert.equal(body.text.split("\n")[1], `Note: ${EDITS_NAME}`)
    const pins = h.page.sent.filter((m) => m.type === "pins").at(-1) as unknown as { pins: { note?: string }[] }
    assert.equal(pins.pins[0]!.note, EDITS_NAME)
  } finally {
    await h.close()
  }
})

test("a canvas note whose overlay never answers: it goes with the after picture only, and the edits are turned back on", async () => {
  const h = await boot()
  try {
    await h.ready()
    h.page.capture = () => shot("after")
    h.page.sent.length = 0
    const started = Date.now()
    h.page.message(canvasNote("c1", { text: "more room", bounds: null }))
    await until(() => h.w.prompts.length === 1, 5000)
    assert.ok(Date.now() - started >= 900, "it did wait for the overlay")
    const order = h.page.sent.filter((m) => m.type === "edits" || m.type === "captured").map((m) => (m.type === "edits" ? `edits:${m.show}` : "captured"))
    assert.deepEqual(order, ["edits:false", "edits:true", "captured"])
    const body = lastPrompt(h)
    assert.deepEqual(body.images, ["after"])
    assert.doesNotMatch(body.text, /before the canvas edits/)
    assert.match(body.text, /^The screenshot was taken after the canvas edits/m)
    assert.equal(body.text.split("\n")[1], "Note: more room")
    assert.equal(h.snap().review.notes[0]!.text, "more room")
    // An answer that comes too late changes nothing.
    h.page.message({ type: "edits-shown", id: "c1", show: false })
    await sleep(50)
    assert.equal(h.page.sent.filter((m) => m.type === "edits").length, 2)
  } finally {
    await h.close()
  }
})

test("a canvas note with no screenshot at all still goes, and a plain note asks the overlay nothing", async () => {
  const h = await boot()
  try {
    await h.ready()
    h.page.sent.length = 0
    h.page.message(canvasNote("c1"))
    h.note("plain")
    await until(() => h.notes() === "1:working 2:queued")
    assert.equal(h.page.sent.some((m) => m.type === "edits"), false)
    await until(() => h.w.prompts.length === 1)
    const first = h.w.prompts[0]!
    assert.deepEqual(first.images, [])
    assert.match(first.text, /^Canvas edits, made on the live page/m)
    assert.doesNotMatch(first.text, /Image 1|screenshot/)
  } finally {
    await h.close()
  }
})

test("a note the app does not take is answered, so the page never shows it as sent; a second one with the same id is left alone", async () => {
  const h = await boot()
  try {
    await h.ready()
    h.page.sent.length = 0
    const answers = () => h.page.sent.filter((m) => m.type === "captured")
    // Edits the page made up are dropped; with no words either there is nothing to send.
    h.page.message(canvasNote("empty", { edits: [{ kind: "teleport", selector: "x" }] }))
    // Not a note at all.
    h.page.message({ type: "note", note: { id: "broken", text: 5 } })
    h.page.message({ type: "note", note: "nothing" })
    await sleep(50)
    assert.deepEqual(answers(), [
      { type: "captured", id: "empty", ok: false, why: "there is nothing in it the app can send" },
      { type: "captured", id: "broken", ok: false, why: "the app could not read the note" },
    ])
    assert.equal(h.notes(), "")
    // A note that is taken is answered once, without `ok`; its double gets no answer of its own
    // (it has the same id: a refusal would take the first one back in the page).
    h.page.sent.length = 0
    h.note("a", "same")
    h.note("a", "same")
    await until(() => h.w.prompts.length >= 1)
    await sleep(100)
    assert.deepEqual(answers(), [{ type: "captured", id: "same" }])
    assert.equal(h.notes(), "1:working")
  } finally {
    await h.close()
  }
})

test("Retry of a canvas note sends its edits and both pictures again", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    let on = true
    h.page.capture = () => shot(on ? "after" : "before")
    h.page.sent.length = 0
    h.page.message(canvasNote("c1"))
    await until(() => h.page.sent.some((m) => m.type === "edits"))
    on = false
    h.page.message({ type: "edits-shown", id: "c1", show: false })
    await until(() => h.page.sent.filter((m) => m.type === "edits").length === 2)
    on = true
    h.page.message({ type: "edits-shown", id: "c1", show: true })
    await until(() => h.notes() === "1:working" && h.w.prompts.length === 1)
    const first = lastPrompt(h)

    await h.agent.isStopped(s)
    await until(() => h.notes() === "1:failed")
    await h.cmd("retryNote", "c1")
    await until(() => h.notes() === "1:working" && h.w.prompts.length === 2)

    const again = lastPrompt(h)
    assert.equal(again.text, first.text)
    assert.match(again.text, /^2\. Removed "Badge · New"\. \[span\.badge\]$/m)
    assert.deepEqual(again.images, first.images)
    assert.equal(again.images.length, 3)
    assert.equal(h.page.sent.filter((m) => m.type === "edits").length, 2, "no second round of pictures")
    assert.deepEqual(h.snap().review.notes[0]!.edits, ['Gap in "Section · Plans": 16px → 32px.', 'Removed "Badge · New".'])
  } finally {
    await h.close()
  }
})

test("a note that is only new CSS rules is a note: named, pictured before and after, sent fenced", async () => {
  const h = await boot()
  try {
    await h.ready()
    let on = true
    h.page.capture = () => shot(on ? "after" : "before")
    h.page.sent.length = 0
    const css = ".bg-stripes {\n  --stripe-period: 6px;\n}"
    h.page.message(canvasNote("s1", { edits: undefined, css, bounds: null }))
    await until(() => h.page.sent.some((m) => m.type === "edits"))
    on = false
    h.page.message({ type: "edits-shown", id: "s1", show: false })
    await until(() => h.page.sent.filter((m) => m.type === "edits").length === 2)
    on = true
    h.page.message({ type: "edits-shown", id: "s1", show: true })
    await until(() => h.w.prompts.length === 1)
    const body = lastPrompt(h)
    assert.deepEqual(body.images, ["before", "after"])
    assert.ok(body.text.includes(`New CSS rules to add (put them where this project keeps its styles, renamed to its conventions if needed):\n\`\`\`css\n${css}\n\`\`\`\n`))
    assert.equal(body.text.split("\n")[1], "Note: 1 canvas edit: 1 new CSS rule")
    assert.deepEqual(h.snap().review.notes[0], { id: "s1", n: 1, text: "1 canvas edit: 1 new CSS rule", status: "working", lane: "main", edits: ["1 new CSS rule."], sent: true, session: h.snap().session!.id, pictures: "before" })
    // Too long to be carried, and nothing else in the note: there is no note.
    h.page.message(canvasNote("s2", { edits: undefined, css: "x".repeat(8001) }))
    await sleep(100)
    assert.equal(h.notes(), "1:working")
  } finally {
    await h.close()
  }
})

// ── the app's own slash commands ─────────────────────────────────────────────────────────────────

test("commands: the app's own come first and win over the agent's of the same name; an agent that offers none still has them", async () => {
  const h = await boot()
  try {
    await h.ready()
    await until(() => h.snap().can?.compact === true)
    const list = (await h.cmd("commands")) as { name: string; description?: string; builtin?: true }[]
    assert.deepEqual(list.map((c) => `${c.builtin ? "*" : ""}${c.name}`), ["*compact", "*new", "*clear", "*undo", "*redo", "*rename", "*fork", "*checkpoint", "*takes", "review"])
    assert.ok(list.every((c) => !c.builtin || c.description), "each says what it does")
  } finally {
    await h.close()
  }
  // An agent that says no commands has no /compact to be asked: the app's own leaves it out too.
  const none = await boot({ agent: (w) => (w.fa.commands = []) })
  try {
    await none.ready()
    await sleep(100)
    const list = (await none.cmd("commands")) as { name: string }[]
    assert.deepEqual(list.map((c) => c.name), ["new", "clear", "undo", "redo", "rename", "fork", "checkpoint", "takes"])
  } finally {
    await none.close()
  }
})

test("/rename, /fork and /new: the name is the conversation's, a fork becomes the site's conversation, /new starts one", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    await assert.rejects(Promise.resolve(h.cmd("runCommand", "rename", "  ")), /Type the new name after \/rename\./)
    assert.deepEqual(await h.cmd("runCommand", "rename", " Pricing page "), { say: 'Renamed to "Pricing page".' })
    assert.equal(h.snap().session!.title, "Pricing page")

    const forked = (await h.cmd("runCommand", "fork", "")) as { say: string }
    assert.match(forked.say, /^This is a copy\./)
    const copy = h.snap().session!.id
    assert.notEqual(copy, s)
    assert.deepEqual(h.w.fa.calls.filter((c) => c.method === "session/fork").map((c) => c.params.sessionId), [s])
    h.note("goes to the copy")
    await until(() => h.w.prompts.length === 1)
    assert.equal(h.w.prompts[0]!.session, copy)

    const creates = h.w.creates
    await h.cmd("runCommand", "new", "")
    assert.equal(h.w.creates, creates + 1)
    assert.notEqual(h.snap().session!.id, copy)
  } finally {
    await h.close()
  }
})

test("the context: its count is the agent's, against the window it says; a new conversation starts with nothing counted", async () => {
  const h = await boot()
  try {
    const s = await h.ready()
    const context = () => h.snap().context
    assert.equal(context(), undefined, "nothing has been counted yet")
    h.note("a")
    await until(() => h.w.prompts.length === 1)
    await (await h.agent.turn(s)).usage(124000, 200000)
    await until(() => !!context())
    assert.deepEqual(context(), { used: 124000, limit: 200000 })
    await (await h.agent.turn(s)).usage(130000, 200000)
    await until(() => context()?.used === 130000)
    await turn(h, s)
    await until(() => h.notes() === "1:done")
    assert.deepEqual(context(), { used: 130000, limit: 200000 })

    // Another conversation starts with nothing counted.
    await h.cmd("newSession")
    await until(() => !!h.snap().session && h.snap().session!.id !== s)
    assert.equal(context(), undefined)
  } finally {
    await h.close()
  }
})

// ── the model new conversations start with ───────────────────────────────────────────────────────

/** An agent that says its models before any conversation (session/options), as Claude Code's adapter does. */
const MODELS = [
  { value: "acme/text-only", name: "Text only" },
  { value: "acme/vision", name: "Vision" },
  { value: "acme/vision-mini", name: "Vision mini" },
]
async function withModels(models: { value: string; name: string }[], settings: Record<string, unknown> = {}) {
  const h = await boot({
    settings: { ...savedSite(), defaultModel: undefined, ...settings },
    agent: (w) => {
      w.fa.models = models
      w.fa.capabilities = { ...w.fa.capabilities, sessionCapabilities: { ...(w.fa.capabilities.sessionCapabilities as object), options: {} } }
    },
  })
  await h.connect()
  const created = () => h.w.fa.calls.filter((c) => c.method === "session/set_config_option" && c.params.configId === "model").map((c) => c.params.value)
  return { h, created }
}

test("first launch with an agent of several models: the app asks, makes no conversation meanwhile, and the first one starts on the answer", async () => {
  const { h, created } = await withModels(MODELS)
  try {
    await until(() => !!h.snap().modelChoice)
    assert.deepEqual(h.snap().modelChoice, { suggested: { providerID: "acme", id: "acme/text-only" } }, "the first is offered: every one takes screenshots")
    await sleep(100)
    assert.equal(h.snap().session, null)
    assert.equal(h.w.creates, 0, "no conversation on a model nobody chose")

    await assert.rejects(Promise.resolve(h.cmd("setDefaultModel", { providerID: "acme", id: "gone" })))
    await assert.rejects(Promise.resolve(h.cmd("setDefaultModel", null)))
    assert.ok(h.snap().modelChoice, "still asking")

    await h.cmd("setDefaultModel", { providerID: "acme", id: "acme/vision-mini" })
    assert.equal(h.snap().modelChoice, undefined)
    assert.deepEqual(h.snap().defaultModel, { providerID: "acme", id: "acme/vision-mini" })
    await until(() => !!h.snap().session)
    assert.equal(h.w.creates, 1)
    assert.deepEqual(created(), ["acme/vision-mini"])

    // Changed later (the settings dialog): the open conversation stays as it is, the next new one follows.
    const open = h.snap().session!.id
    await h.cmd("setDefaultModel", { providerID: "acme", id: "acme/vision" })
    assert.equal(h.snap().session!.id, open)
    // Adjusting reasoning here must leave the new default alone.
    await h.cmd("setModel", { providerID: "acme", id: "acme/vision-mini", variant: "high" })
    assert.deepEqual(h.snap().session!.model, { providerID: "acme", id: "acme/vision-mini", variant: "high" })
    assert.deepEqual(h.snap().defaultModel, { providerID: "acme", id: "acme/vision" })
    assert.deepEqual(created(), ["acme/vision-mini"], "no model switch for a reasoning change")
    await h.cmd("renameSession", open, "Used")
    await h.cmd("newSession")
    assert.deepEqual(created(), ["acme/vision-mini", "acme/vision"])
    await savedOnce(h, (s) => s.defaultModel?.id === "acme/vision")
    assert.deepEqual(settingsOf(h).defaultModel, { providerID: "acme", id: "acme/vision" })
  } finally {
    await h.close()
  }
})

test("the picker under the box shows the model the agent says the conversation is on, not only the one asked for", async () => {
  const { h } = await withModels(MODELS, { defaultModel: { providerID: "acme", id: "acme/vision" } })
  try {
    await until(() => !!h.snap().session)
    assert.equal(h.snap().session!.model?.id, "acme/vision")
    // Asked for the small one, the agent keeps the conversation on another.
    h.w.fa.swap["acme/vision-mini"] = "acme/text-only"
    await h.cmd("setModel", { providerID: "acme", id: "acme/vision-mini" })
    assert.equal(h.snap().session!.model?.id, "acme/text-only")
    // What was asked for is still the person's choice for new conversations.
    assert.deepEqual(h.snap().defaultModel, { providerID: "acme", id: "acme/vision-mini" })
  } finally {
    await h.close()
  }
})

test("a saved model the agent still offers: nothing is asked", async () => {
  const { h, created } = await withModels(MODELS, { defaultModel: { providerID: "acme", id: "acme/vision" } })
  try {
    await until(() => !!h.snap().session)
    assert.equal(h.snap().modelChoice, undefined)
    assert.deepEqual(created(), ["acme/vision"])
  } finally {
    await h.close()
  }
})

test("a saved model the agent no longer offers: the app asks again and says which one went", async () => {
  const { h } = await withModels(MODELS, { defaultModel: { providerID: "retired", id: "old-model", variant: "high" } })
  try {
    await until(() => !!h.snap().modelChoice)
    assert.deepEqual(h.snap().modelChoice, { suggested: { providerID: "acme", id: "acme/text-only" }, previous: { providerID: "retired", id: "old-model", variant: "high" } })
    await h.cmd("setDefaultModel", { providerID: "acme", id: "acme/vision" })
    assert.equal(h.snap().modelChoice, undefined)
    await until(() => !!h.snap().session)
    // Another agent, another list: asked as for a first one. The model chosen for the one before is its own.
    const other = h.agents("fake-agent --other")
    other.fa.models = [{ value: "zeta/a", name: "A" }, { value: "zeta/b", name: "B" }]
    other.fa.capabilities = { ...other.fa.capabilities, sessionCapabilities: { ...(other.fa.capabilities.sessionCapabilities as object), options: {} } }
    await h.connect("fake-agent --other")
    await until(() => !!h.snap().modelChoice)
    assert.deepEqual(h.snap().modelChoice, { suggested: { providerID: "zeta", id: "zeta/a" } })
    await Promise.resolve(h.cmd("disconnect")).catch(() => undefined)
    assert.equal(h.snap().modelChoice, undefined)
  } finally {
    await h.close()
  }
})

test("one model: nothing is asked, it is saved, and setup goes on", async () => {
  const one = await withModels([{ value: "acme/only", name: "Only" }])
  try {
    await until(() => !!one.h.snap().session)
    assert.equal(one.h.snap().modelChoice, undefined)
    await savedOnce(one.h, (s) => s.defaultModel)
    assert.deepEqual(settingsOf(one.h).defaultModel, { providerID: "acme", id: "acme/only" }, "nothing to choose between: it is saved")
  } finally {
    await one.h.close()
  }
})

test("the agent's process dies and its first load after says the conversation is not found: the same conversation stays open, and is read once the agent can", async () => {
  // Claude Code's adapter answers a load with -32002 "Resource not found" whenever the Claude
  // program it starts quits before it answers ("Query closed before response received"), as it
  // does while whatever ended the process before is still wrong. The conversation is there.
  const h = await boot()
  try {
    const first = await h.ready()
    h.note("hello there")
    await h.agent.finishes(first)
    await until(() => h.notes() === "1:done")
    const site = () => (settingsOf(h).projects as Record<string, { session?: string }> | undefined)?.[REPO]?.session
    await until(() => site() === first)
    let refuse = 2
    h.w.fa.onLoad = async () => {
      if (refuse-- > 0) throw Object.assign(new Error("Resource not found"), { code: -32002 })
    }
    h.w.fa.exit()
    await until(() => h.snap().connection.status === "offline")
    // Started again by itself, and the open conversation read again (resync): refused.
    await until(() => h.snap().connection.status === "online")
    await sleep(300)
    assert.equal(h.snap().session?.id, first, "the conversation it was in stays open")
    assert.equal(site(), first, "and stays the site's")
    assert.equal(h.w.creates, 1, "no new conversation is made")
    // What it showed before stays readable, with why it was not read again under it.
    const last = h.chat().filter((e) => e.type === "reset" && e.session === first).at(-1)
    const items = last?.type === "reset" ? last.items : []
    assert.ok(items.some((i) => i.kind === "user" && i.text.includes("hello there")), JSON.stringify(items))
    const end = items.at(-1)
    assert.match(end?.kind === "marker" ? end.text : "", /Resource not found/)
    // Retry, as the banner's, once the agent can load it: the same conversation, with what was said.
    await h.cmd("reconnect")
    await until(() => h.snap().connection.status === "online" && h.snap().session?.id === first)
    await until(() => h.chat().some((e) => e.type === "reset" && e.session === first && e.items.some((i) => i.kind === "user" && i.text.includes("hello there"))))
    assert.equal(site(), first)
    assert.equal(h.w.creates, 1)
  } finally {
    await h.close()
  }
})

test("a conversation the agent really no longer has (not in its list either) is let go, and the site gets a new one", async () => {
  const h = await boot()
  try {
    const first = await h.ready()
    h.w.fa.sessions.delete(first)
    h.w.fa.exit()
    await until(() => h.snap().connection.status === "online" && !!h.snap().session && h.snap().session!.id !== first)
    assert.equal(h.w.creates, 2)
  } finally {
    await h.close()
  }
})

test("lost counts the list's notes the page says it can't place now, and nothing in Preview or after a new document", async () => {
  const h = await boot()
  try {
    await h.ready()
    h.page.message({ type: "ready" })
    const [a, b] = [h.note("a"), h.note("b")]
    await until(() => h.snap().review.notes.length === 2)
    const lost = () => h.snap().review.unplaced
    h.page.message({ type: "pins-placement", unplaced: [a, b] })
    assert.equal(lost(), 2)
    await h.cmd("setMode", "preview")
    assert.equal(lost(), 0, "Preview draws no pins: nothing is said of them")
    await h.cmd("setMode", "notes")
    assert.equal(lost(), 2, "back in review, what the page said last")

    // The owner's way into "4 unpinned" (now "4 lost") that nothing cleared: the notes go while in Preview, where
    // the page reports no placement, and a reload starts the page's report over from nothing, so
    // an empty list is never reported.
    await h.cmd("setMode", "preview")
    await h.cmd("removeNote", a)
    await h.cmd("removeNote", b)
    h.page.message({ type: "ready" })
    await h.cmd("setMode", "notes")
    await until(() => h.snap().review.notes.length === 0)
    assert.equal(lost(), 0, "no notes, nothing lost")

    // A new document has placed nothing yet: what the last one said is gone.
    const c = h.note("c")
    await until(() => h.snap().review.notes.length === 1)
    h.page.message({ type: "pins-placement", unplaced: [c] })
    assert.equal(lost(), 1)
    h.page.message({ type: "ready" })
    assert.equal(lost(), 0, "a new document starts with nothing said")
  } finally {
    await h.close()
  }
})

test("the top bar's switch: Preview, Notes and Edit, and the brush, go to the page; what the page says back is what shows", async () => {
  const h = await boot()
  try {
    await h.ready()
    const review = () => {
      const r = h.snap().review
      return `${r.mode}${r.brush ? "+brush" : ""}${r.enabled ? "" : " off"}`
    }
    const sent = () => h.page.sent.filter((m) => m.type === "mode" || m.type === "enabled").map((m) => JSON.stringify(m))
    h.page.message({ type: "ready" })
    assert.equal(review(), "notes")

    h.page.sent.length = 0
    await h.cmd("setMode", "edit")
    assert.deepEqual([review(), sent()], ["edit", ['{"type":"mode","mode":"canvas"}']])
    // The overlay's own keys (mod+U/P/O/I, Esc) change it too.
    h.page.message({ type: "mode", mode: "notes", brush: false })
    assert.equal(review(), "notes")
    h.page.message({ type: "mode", mode: "canvas", brush: false })
    assert.equal(review(), "edit")

    // Preview is review off; the page keeps its mode for when review comes back.
    h.page.sent.length = 0
    await h.cmd("setMode", "preview")
    assert.deepEqual([review(), sent()], ["preview off", ['{"type":"enabled","enabled":false}']])
    await h.cmd("toggleReview")
    assert.equal(review(), "edit")

    // The brush belongs to notes mode, and turns review on.
    await h.cmd("setMode", "preview")
    h.page.sent.length = 0
    await h.cmd("toggleBrush")
    assert.deepEqual([review(), sent()], ["notes+brush", ['{"type":"enabled","enabled":true}', '{"type":"mode","brush":true}']])
    h.page.message({ type: "mode", mode: "notes", brush: true })
    await h.cmd("toggleBrush")
    assert.equal(review(), "notes")
    await h.cmd("toggleBrush")
    await h.cmd("setMode", "edit")
    assert.equal(review(), "edit", "edit mode has no brush")

    // A new document starts in notes mode until its overlay says otherwise (a reload while editing).
    h.page.message({ type: "ready" })
    assert.equal(review(), "notes")
    h.page.message({ type: "mode", mode: "canvas", brush: false })
    assert.equal(review(), "edit")
    // Anything else in the message is not a mode.
    h.page.message({ type: "mode", mode: "everything", brush: "yes" })
    assert.equal(review(), "notes")
  } finally {
    await h.close()
  }
})

test("an agent's name: saved with it, kept when the same agent is started again, its own for another one", async () => {
  const h = await boot()
  try {
    await h.ready()
    assert.equal(h.snap().serverName, "fake-agent", "until it is named, it goes by its program's name")
    assert.deepEqual(h.snap().harness, { kind: "custom", name: "fake-agent", here: true })
    await h.cmd("setServerName", "  Studio   Mac ")
    assert.equal(h.snap().serverName, "Studio Mac")
    assert.equal(h.snap().harness?.name, "Studio Mac", "the reviewer's name wins in the window too")
    const listed = (await h.cmd("servers")) as { current: boolean; kind: string; here: boolean; name?: string }[]
    assert.deepEqual(listed.filter((x) => x.current).map((x) => [x.kind, x.here, x.name]), [["custom", true, "Studio Mac"]])
    const named = (name?: string) => savedOnce(h, (s) => s.server && s.server.name === name)
    await named("Studio Mac")
    await h.cmd("setServerName", "x".repeat(200))
    assert.equal(h.snap().serverName?.length, 60, "a label, not a description")
    await h.cmd("setServerName", "Studio Mac")
    // the same agent again: still named
    await h.connect()
    assert.equal(h.snap().serverName, "Studio Mac")
    // an empty name goes back to its own
    await h.cmd("setServerName", "   ")
    assert.equal(h.snap().serverName, "fake-agent")
    await named(undefined)
    // a name does not follow to another agent
    await h.cmd("setServerName", "Studio Mac")
    await h.connect("fake-agent --other")
    assert.equal(h.snap().serverName, "fake-agent")
    await h.cmd("disconnect")
    assert.equal(h.snap().harness, undefined, "nothing is in use")
    await assert.rejects(Promise.resolve(h.cmd("setServerName", "x")), /Connect/)
  } finally {
    await h.close()
  }
})

// ── conversations: what they are called, and the list ──────────────────────────────────────────

test("a conversation is named after the first thing said in it, once; a name somebody gave is kept", async () => {
  const h = await boot({ agent: (w) => (w.fa.capabilities = { ...w.fa.capabilities, sessionCapabilities: { ...(w.fa.capabilities.sessionCapabilities as object), title: {} } }) })
  const titled = (s: string) => h.w.fa.calls.filter((c) => c.method === "session/set_title" && c.params.sessionId === s).map((c) => c.params.title).at(-1)
  try {
    const s = await h.ready()
    assert.equal(h.snap().session!.title, "New conversation", "until something is said, it has no name of its own")
    h.note("make the  buy button bigger.\nand greener")
    await until(() => h.snap().session!.title === "Make the buy button bigger")
    await until(() => titled(s) === "Make the buy button bigger", 2000)
    assert.deepEqual(h.snap().sessions.map((x) => [x.title, x.notes, x.said]), [["Make the buy button bigger", 1, "make the  buy button bigger.\nand greener"]])
    await turn(h, s)
    await until(() => h.notes() === "1:done")
    h.note("the footer is too tall")
    await until(() => h.w.prompts.length === 2)
    await sleep(50)
    assert.equal(h.snap().session!.title, "Make the buy button bigger", "the second note does not rename it")
    await turn(h, s)

    // A new conversation, named by a message typed into the chat; then by hand, which stays.
    await h.cmd("newSession")
    await until(() => !!h.snap().session && h.snap().session!.id !== s)
    const second = h.snap().session!.id
    await h.cmd("send", "why is the header sticky?")
    await until(() => h.snap().session!.title === "Why is the header sticky?")
    await h.cmd("renameSession", second, "  Header   questions ")
    assert.equal(h.snap().session!.title, "Header questions")
    await turn(h, second)
    await h.cmd("send", "and the footer?")
    await sleep(50)
    assert.equal(titled(second), "Header questions")
    assert.equal(h.snap().session!.title, "Header questions")
    await assert.rejects(h.cmd("renameSession", second, "   "))
  } finally {
    await h.close()
  }
})

test("the list: a pin goes first and is saved; archiving or deleting the open conversation opens the most recent other one", async () => {
  const h = await boot({ agent: (w) => (w.fa.capabilities = { ...w.fa.capabilities, sessionCapabilities: { ...(w.fa.capabilities.sessionCapabilities as object), archive: {} } }) })
  try {
    const first = await h.ready()
    // (One with nothing said in it is the new one: each is named, so it counts as used.)
    await h.cmd("renameSession", first, "First")
    await h.cmd("newSession")
    await until(() => !!h.snap().session && h.snap().session!.id !== first)
    const second = h.snap().session!.id
    await sleep(5)
    await h.cmd("renameSession", second, "Second")
    await h.cmd("newSession")
    await until(() => ![first, second, undefined].includes(h.snap().session?.id))
    const third = h.snap().session!.id
    await until(() => h.snap().sessions.length === 3)
    assert.deepEqual(h.snap().sessions.map((x) => x.id), [third, second, first], "newest first")

    await h.cmd("pinSession", first, true)
    await until(() => h.snap().sessions[0]!.id === first)
    assert.deepEqual(h.snap().sessions.map((x) => [x.id, !!x.pinned]), [[first, true], [third, false], [second, false]])
    const saved = () => settingsOf(h).projects?.[REPO]
    await until(() => saved()?.pinned?.[0] === first)

    // Archive the open one: out of the list, kept by the agent, and the site is on another.
    h.note("a")
    await until(() => h.w.prompts.length === 1)
    await h.cmd("archiveSession", third, true)
    await until(() => h.snap().session?.id === second)
    assert.deepEqual(h.snap().sessions.map((x) => x.id), [first, second])
    assert.equal(h.notes(), "1:working", "its note still runs")
    assert.deepEqual(((await h.cmd("archivedSessions")) as { id: string; archived?: boolean }[]).map((x) => [x.id, x.archived]), [[third, true]])
    await h.cmd("archiveSession", third, false)
    await until(() => h.snap().sessions.length === 3)
    assert.deepEqual(await h.cmd("archivedSessions"), [])

    // Delete the open one: the most recent other one opens, and no new conversation is made.
    const made = h.w.creates
    await h.cmd("deleteSession", second)
    await until(() => !!h.snap().session && h.snap().session!.id !== second)
    await sleep(50)
    assert.equal(h.snap().session!.id, third)
    assert.equal(h.w.creates, made)
    assert.deepEqual(h.snap().sessions.map((x) => x.id), [first, third])

    // Delete a pinned one that is not open: its pin goes with it, the site stays where it is.
    await h.cmd("deleteSession", first)
    await until(() => saved()?.pinned === undefined)
    assert.equal(h.snap().session!.id, third)
    assert.deepEqual(h.snap().sessions.map((x) => x.id), [third])

    // Delete the last one, with a note in flight: the note fails, and the site gets a new one.
    await h.cmd("deleteSession", third)
    await until(() => h.notes() === "1:failed")
    await until(() => !!h.snap().session && h.snap().session!.id !== third)
    assert.equal(h.w.creates, made + 1)
  } finally {
    await h.close()
  }
})
