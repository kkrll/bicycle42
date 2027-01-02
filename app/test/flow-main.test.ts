// A project's flow in the controller (src/main/flow.ts): the map the agent sends through Code Mode,
// the messages about it, the page brought to a step and the steps' pictures, and what is kept on
// disk. The harness, and what it stands in for: controller-harness.ts. The scripts run in the real
// sandbox and go over the project's real socket, as an agent's do.
import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { test } from "node:test"
import { executeCode } from "../src/main/code-mode"
import { parseAsk } from "../src/main/asks"
import { buildPrompt, changePrompt, createFlows, flowTiming, mapPrompt } from "../src/main/flow"
import { readFlow, type FlowState } from "../src/shared/flow"
import { boot, folder, lastPrompt, REPO, shot, SITE, sleep, turn, until, type H } from "./controller-harness"

flowTiming.resume = 50

const screen = (clicks: string[], more: Record<string, unknown> = {}) => ({ path: "/app", needs: "", clicks, look: "", ...more })
const map = () => ({
  title: "Delete an account",
  mode: "now",
  summary: "",
  steps: [
    { id: "room", title: "Your room", kind: "screen", what: "The app.", screen: screen([], { path: "/", look: "Account" }) },
    { id: "menu", title: "Account menu", kind: "screen", what: "A menu.", screen: screen(["Account"], { needs: "signed in." }) },
    { id: "armed", title: "Armed", kind: "screen", what: "Gone.", screen: screen(["Account", "Delete account", "Next", "Delete for good", "Done"]) },
    { id: "mail", title: "Mail", kind: "system", what: "A letter." },
    { id: "gone", title: "Deleted", kind: "end", what: "All of it." },
  ],
  links: [{ from: "room", to: "menu" }, { from: "menu", to: "armed" }, { from: "armed", to: "gone" }],
})

/** A script of the agent's, in a conversation that works in `dir`. */
function script(h: H, code: string, dir = REPO) {
  const made = h.w.fa.calls.filter((c) => c.params.mcpServers && c.params.cwd === dir).at(-1)!
  const [server] = made.params.mcpServers as Array<{ args: string[] }>
  return executeCode(code, (command) =>
    new Promise((resolve, reject) => {
      const socket = net.createConnection(server!.args[1]!, () => socket.write(`${JSON.stringify(command)}\n`))
      let data = ""
      socket.on("data", (d) => void (data += d)).on("error", reject).on("end", () => {
        const { result, error } = JSON.parse(data) as { result?: unknown; error?: string }
        error ? reject(new Error(error)) : resolve(result)
      })
    }),
  )
}
const set = (h: H, m: unknown = map(), dir?: string) => script(h, `return await b42.flow.set(${JSON.stringify(m)})`, dir)
const flow = (h: H): FlowState => h.snap().flow!
const walks = (h: H) => h.page.calls.filter((c) => c[0] === "walk").map((c) => {
  const { origin: _, ...to } = c[1] as { url?: string; origin?: string; clicks: string[]; asked?: boolean }
  return to
})
/** The reviewer asks for a map, and the agent has the message. */
async function asked(h: H, words = "show me how account deletion works now") {
  const n = h.w.prompts.length
  await h.cmd("runCommand", "flow", words)
  await until(() => h.w.prompts.length === n + 1)
}
/** …and has sent it. */
async function mapped(h: H, m: unknown = map()) {
  await asked(h)
  await set(h, m)
  await turn(h)
  await until(() => !flow(h).work)
}
const shown = async (h: H, step: string, state: string, press?: boolean) => {
  await h.cmd("showFlowStep", step, press)
  await until(() => flow(h).shown?.step === step && flow(h).shown?.state === state)
  return flow(h).shown!
}
/** The turns of an agent's process that is gone are over, whatever the played agent thinks. */
const buried = (h: H) => h.w.live.forEach((l) => (l.ended = true))
const withPictures = (h: H) => {
  h.page.viewport = { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }
  h.page.capture = () => shot(h.snap().page.url) as never
}

test("a map is taken only in answer to the reviewer's message, edited by them, and built", async () => {
  const h = await boot()
  try {
    await h.ready()
    assert.equal(await script(h, "return await b42.flow.get()"), null)
    await assert.rejects(set(h), /only in answer to the reviewer/)
    assert.match(((await h.cmd("runCommand", "flow", "")) as { say: string }).say, /after \/flow/)
    await asked(h)
    assert.deepEqual([flow(h).open, flow(h).work, flow(h).flow], [true, "mapping", undefined])
    assert.deepEqual(parseAsk(lastPrompt(h).text), { title: "/flow show me how account deletion works now" })
    await assert.rejects(h.cmd("runCommand", "flow", "another"), /at work on the map/)
    await assert.rejects(set(h, { ...map(), mode: "then" }), /^Error: (Error: )?The flow was not taken: mode must be one of "now", "new"\.$/)
    assert.deepEqual(await set(h), { steps: 5 })
    await h.cmd("editFlow", { op: "move", step: "menu", at: { x: 5, y: 6 } })
    await assert.rejects(h.cmd("editFlow", { op: "title", step: "room", title: "Home" }), /at work on the map/)
    await turn(h)
    await until(() => !flow(h).work)
    assert.equal(flow(h).error, undefined)
    await assert.rejects(set(h), /only in answer to the reviewer/)
    await assert.rejects(h.cmd("buildFlow"), /nothing to build/)

    await h.cmd("editFlow", { op: "title", step: "room", title: "Home" })
    assert.deepEqual(flow(h).changes, ["“Your room” becomes “Home”"])
    // An edit not built is not thrown away without a word.
    const first = (await h.cmd("runCommand", "flow", "another")) as { say: string; draft: string }
    assert.deepEqual([first.draft, /not built/.test(first.say), h.w.prompts.length], ["/flow another", true, 1])
    // The agent reads the reviewer's edits, and not where they put a step.
    const got = (await script(h, "return await b42.flow.get()")) as { steps: Array<{ title: string; at?: unknown }> }
    assert.deepEqual([got.steps[0]!.title, got.steps[1]!.at], ["Home", undefined])
    // Two presses of Build are one message.
    const both = await Promise.allSettled([h.cmd("buildFlow"), h.cmd("buildFlow")])
    assert.deepEqual(both.map((x) => x.status), ["fulfilled", "rejected"])
    await until(() => h.w.prompts.length === 2)
    assert.equal(flow(h).work, "building")
    assert.deepEqual(parseAsk(lastPrompt(h).text), { title: "Build the flow: 1 change" })
    assert.match(lastPrompt(h).text, /^- “Your room” becomes “Home”$/m)
    await set(h, { ...map(), steps: [{ ...map().steps[0], title: "Home" }, ...map().steps.slice(1)] })
    await turn(h)
    await until(() => !flow(h).work)
    assert.deepEqual([flow(h).changes, flow(h).undo, flow(h).flow!.steps[1]!.at], [[], false, { x: 5, y: 6 }])
  } finally {
    await h.close()
  }
})

test("undo goes back over the agent's map as over an edit, redo forward, and a build starts afresh", async () => {
  const h = await boot()
  const titles = () => flow(h).flow!.steps.map((s) => s.title).join()
  try {
    await h.ready()
    withPictures(h)
    await mapped(h)
    h.page.walk = (to) => (to.look ? { look: { x: 1, y: 2, width: 3, height: 4 } } : {})
    await shown(h, "room", "there")
    await until(() => flow(h).pictures.room)
    const first = titles()
    // Caught 2027-01-01: the picture of a step taken out was gone when it was back.
    await h.cmd("editFlow", { op: "remove", step: "room" })
    await h.cmd("undoFlow")
    assert.deepEqual([titles(), !!flow(h).pictures.room, flow(h).undo, flow(h).redo], [first, true, false, true])
    await h.cmd("editFlow", { op: "title", step: "room", title: "Home" })
    assert.equal(flow(h).redo, false)
    const edited = titles()

    await h.cmd("sendFlow", "call the menu something else")
    await until(() => h.w.prompts.length === 2)
    const other = { ...map(), steps: map().steps.map((s) => (s.id === "menu" ? { ...s, title: "Profile" } : s)) }
    // Sent twice in one answer: one step back all the same.
    await set(h, { ...other, title: "Half done" })
    await set(h, other)
    await turn(h)
    await until(() => !flow(h).work)
    const changed = titles()
    assert.deepEqual([changed.includes("Profile"), flow(h).undo, flow(h).changes], [true, true, []])
    await h.cmd("undoFlow")
    assert.deepEqual([titles(), flow(h).changes, flow(h).redo], [edited, ["“Your room” becomes “Home”"], true])
    await h.cmd("undoFlow")
    assert.deepEqual([titles(), flow(h).undo], [first, false])
    await h.cmd("redoFlow")
    await h.cmd("redoFlow")
    assert.deepEqual([titles(), flow(h).changes, flow(h).redo], [changed, [], false])

    // An answer that changes nothing leaves both piles as they are.
    await h.cmd("undoFlow")
    await h.cmd("sendFlow", "why is it so?")
    await until(() => h.w.prompts.length === 3)
    await script(h, "return await b42.flow.set(await b42.flow.get())")
    await turn(h)
    await until(() => !flow(h).work)
    assert.deepEqual([titles(), flow(h).error, flow(h).undo, flow(h).redo, flow(h).changes.length], [edited, undefined, true, true, 1])
    await h.cmd("redoFlow")

    await h.cmd("editFlow", { op: "title", step: "room", title: "Start" })
    await h.cmd("buildFlow")
    await until(() => h.w.prompts.length === 4)
    await set(h, { ...other, steps: other.steps.map((s) => (s.id === "room" ? { ...s, title: "Start" } : s)) })
    await turn(h)
    await until(() => !flow(h).work)
    assert.deepEqual([flow(h).built, flow(h).changes, flow(h).undo, flow(h).redo], [true, [], false, false])
    await h.cmd("editFlow", { op: "title", step: "room", title: "Begin" })
    assert.equal(flow(h).built, undefined)
  } finally {
    await h.close()
  }
})

test("a message about the map stopped before the agent has it never gets there", async () => {
  // Caught 2027-01-01: a Build stopped while the app still read the file history was sent after it.
  const sent: string[] = []
  let go = () => {}
  let work: { session: string; message: string } | undefined
  const dir = folder("flows-alone")
  const flows = createFlows({
    dataDir: dir, project: () => ({ directory: "/p" }), origin: () => SITE, page: () => undefined, boardOpen: () => false, preview() {},
    frame: (() => {}) as never, serial: (job) => job(), open: async () => (work = { session: "s", message: "m" }),
    async send(_to, text, _name, wanted) {
      await new Promise<void>((r) => (go = r))
      if (!wanted()) throw new Error("no")
      sent.push(text)
    },
    waits: async () => true, cancel: async () => {}, halt: async () => false, carryOn: () => void sent.push("on"), resume: async () => {}, onChange() {}, log() {},
  })
  const asking = flows.start("how it works")
  await until(() => !!work && !!flows.state()?.work)
  await flows.halt()
  go()
  await assert.rejects(asking, /never got the message/)
  assert.deepEqual([sent, flows.state()], [["on"], undefined])
  await flows.dispose()
})

test("the map's own Stop stops its message only, at work or waiting", async () => {
  const h = await boot()
  try {
    await h.ready()
    await asked(h)
    await h.cmd("send", "typed meanwhile", [], { delivery: "queue" })
    await h.cmd("stopFlow")
    await until(() => !flow(h).work)
    assert.match(flow(h).error ?? "", /was stopped before it sent a map/)
    // What the reviewer wrote behind it goes on.
    await until(() => lastPrompt(h).text === "typed meanwhile")
    await h.cmd("runCommand", "flow", "one that waits")
    const n = h.w.prompts.length
    await h.cmd("stopFlow")
    await until(() => !flow(h).work)
    assert.match(flow(h).error ?? "", /was stopped/)
    await turn(h)
    await sleep(60)
    assert.equal(h.w.prompts.length, n)

    await mapped(h)
    await h.cmd("sendFlow", "another way")
    await until(() => lastPrompt(h).text.includes("another way"))
    await h.cmd("stopFlow")
    await until(() => !flow(h).work)
    assert.equal(flow(h).error, undefined)
    await h.cmd("editFlow", { op: "title", step: "room", title: "Home" })
    await h.cmd("buildFlow")
    await until(() => /Build the flow/.test(String(parseAsk(lastPrompt(h).text)?.title)))
    const stopped = h.cmd("stopFlow")
    // Caught 2027-01-01: what an agent sends after Stop took the place of the reviewer's map.
    await assert.rejects(set(h), /reviewer stopped this|only in answer/)
    await stopped
    await until(() => !flow(h).work)
    assert.match(flow(h).error ?? "", /stays changed/)
    assert.deepEqual([flow(h).changes.length, flow(h).built], [1, undefined])

    // Caught 2027-01-01: a note made meanwhile stayed where it was, with the agent free.
    await h.cmd("sendFlow", "once more")
    await until(() => lastPrompt(h).text.includes("once more"))
    h.page.message({ type: "note", note: { id: "behind", text: "make it blue", url: `${SITE}/`, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }, targets: [], area: null, strokes: [], bounds: { x: 1, y: 2, w: 3, h: 4 } } } as never)
    await until(() => h.snap().review.notes.length === 1)
    await h.cmd("stopFlow")
    await until(() => lastPrompt(h).text.includes("make it blue"))
  } finally {
    await h.close()
  }
})

test("what the chat shows of each message is the reviewer's words", () => {
  const f = readFlow(map())
  assert.deepEqual(parseAsk(mapPrompt('a "new"\nflow')), { title: '/flow a "new" flow' })
  assert.deepEqual(parseAsk(changePrompt("add a warning", f, [])), { title: "add a warning" })
  assert.deepEqual(parseAsk(buildPrompt(f, ["a", "b"])), { title: "Build the flow: 2 changes" })
})

test("the work on a map ends with its message, however that ends", async () => {
  const h = await boot()
  const ended = async (says: RegExp) => {
    await until(() => !flow(h).work)
    assert.match(flow(h).error ?? "", says)
  }
  try {
    await h.ready()
    await asked(h)
    await turn(h)
    await ended(/without sending a map/)
    await asked(h)
    assert.equal(flow(h).error, undefined)
    ;(await h.agent.turn()).fail("out of credit")
    await ended(/failed before it sent a map: .*out of credit/)
    await asked(h)
    await h.cmd("stop")
    await ended(/was stopped/)
    await asked(h)
    h.w.fa.exit()
    buried(h)
    await ended(/failed|went away/)
    await until(() => h.snap().connection.status === "online")

    // Behind another message: that one's end is not its own, and its map is not taken yet.
    await h.cmd("send", "typed", [], {})
    await until(() => lastPrompt(h).text === "typed")
    await h.cmd("runCommand", "flow", "one that waits")
    await assert.rejects(set(h), /only in answer/)
    await turn(h)
    await until(() => lastPrompt(h).text.includes("one that waits"))
    await sleep(30)
    assert.equal(flow(h).work, "mapping")
    // The next message is handed over: the map's turn is over.
    await h.cmd("send", "after", [], { delivery: "queue" })
    await turn(h)
    await ended(/without sending/)
    // Taken out of the queue, and left behind a turn that failed.
    await h.cmd("runCommand", "flow", "cancelled")
    await h.cmd("stop")
    // Sent while the stopped turn is still winding down: it goes all the same.
    await ended(/did not get to/)
    await h.cmd("runCommand", "flow", "after a stop")
    await until(() => lastPrompt(h).text.includes("after a stop"))
    await turn(h)
    await ended(/without sending/)
    await h.cmd("send", "fails", [], {})
    await until(() => lastPrompt(h).text === "fails")
    await h.cmd("runCommand", "flow", "behind it")
    ;(await h.agent.turn()).fail("no")
    await ended(/did not get to/)
    await asked(h)
    await h.cmd("disconnect")
    await sleep(20)
    assert.equal(h.snap().flow?.work, undefined)
  } finally {
    await h.close()
  }
})

test("the page is brought to a step up to the first click that is the reviewer's, and one word of theirs is one press", async () => {
  const h = await boot()
  try {
    await h.ready()
    await mapped(h)
    assert.equal(h.snap().review.enabled, true)
    await shown(h, "menu", "there")
    assert.equal(h.snap().review.enabled, false)
    assert.deepEqual(walks(h), [{ url: `${SITE}/app`, clicks: ["Account"], look: "" }])
    assert.equal((await shown(h, "mail", "still")).step, "mail")
    await assert.rejects(h.cmd("showFlowStep", "menu", true), /No click waits/)

    h.page.calls.length = 0
    assert.equal((await shown(h, "armed", "stopped")).next, "Delete account")
    await h.cmd("showFlowStep", "armed", true)
    await until(() => flow(h).shown?.next === "Delete for good")
    assert.deepEqual(walks(h), [
      { url: `${SITE}/app`, clicks: ["Account"], look: "" },
      { clicks: ["Delete account"], look: "", asked: true },
      { clicks: ["Next"], look: "" },
    ])
    // The page has moved on (another document at the same address): nothing is pressed.
    h.page.calls.length = 0
    h.page.message({ type: "ready", url: `${SITE}/app`, viewport: {} })
    assert.match((await shown(h, "armed", "lost", true)).say!, /moved on/)
    assert.deepEqual(walks(h), [])

    // A click the page view would not make by itself waits like a risky one.
    h.page.walk = (to) => (to.asked ? {} : to.clicks.includes("Account") ? { stopped: 0 } : {})
    assert.equal((await shown(h, "menu", "stopped")).next, "Account")
    await shown(h, "menu", "there", true)
    h.page.walk = () => ({ missing: "Account" })
    assert.equal((await shown(h, "menu", "lost")).say, "“Account” was not found on the page (the step needs: signed in).")
    // The page is open and is not the step: that is said, and it is no picture of it.
    h.page.walk = () => ({})
    assert.equal((await shown(h, "room", "lost")).say, "The page is open, but “Account” is not on it.")
    assert.deepEqual(flow(h).pictures, {})
    h.page.walk = () => Promise.reject(new Error("The page did not load."))
    assert.equal((await shown(h, "menu", "lost")).say, "The page did not load.")
    h.page.busy = true
    await assert.rejects(h.cmd("showFlowStep", "menu"), /Finish the open note/)
    assert.equal(flow(h).shown!.state, "lost")
  } finally {
    await h.close()
  }
})

test("a walk ends when another begins, the map is closed, or the page goes elsewhere, and never leaves the site", async () => {
  const h = await boot()
  try {
    await h.ready()
    await mapped(h)
    const signals: AbortSignal[] = []
    h.page.walk = (_to, signal) => (signals.push(signal), new Promise(() => undefined))
    const ends = async (what: () => unknown) => {
      await shown(h, "menu", "walking")
      await until(() => signals.length && !signals.at(-1)!.aborted)
      const mine = signals.at(-1)!
      await what()
      assert.equal(mine.aborted, true)
    }
    await ends(() => shown(h, "room", "walking"))
    await ends(() => h.cmd("openFlow", false))
    assert.equal(flow(h).shown, undefined)
    await ends(() => h.cmd("navigate", `${SITE}/else`))
    assert.equal(flow(h).shown, undefined)
    await ends(() => h.cmd("dropFlow"))
    assert.equal(h.snap().flow, undefined)

    await mapped(h)
    // The site itself led to another one: nothing more is pressed, and the next step is the site's again.
    await ends(() => h.page.load("http://login.test/"))
    await until(() => flow(h).shown?.state === "lost")
    assert.match(flow(h).shown!.say!, /another site/)
    delete h.page.walk
    await shown(h, "room", "there")
    assert.equal(walks(h).at(-1)!.url, `${SITE}/`)
    await until(() => h.snap().site?.origin === SITE)
  } finally {
    await h.close()
  }
})

test("steps are pictured where no click is risky; maps and pictures are the project's, also after a restart", async () => {
  const h = await boot()
  const files = () => fs.readdirSync(path.join(h.dir, "flows"), { recursive: true }).map(String).filter((f) => f.includes(".")).sort()
  try {
    await h.ready()
    withPictures(h)
    await mapped(h)
    h.page.walk = (to) => (to.look ? { look: { x: 1, y: 2, width: 3, height: 4 } } : {})
    await shown(h, "menu", "there")
    await until(() => flow(h).pictures.menu)
    await h.cmd("takeFlowPictures")
    await until(() => flow(h).pictures.room && !flow(h).picturing && flow(h).shown?.state === "there")
    assert.deepEqual(Object.keys(flow(h).pictures).sort(), ["menu", "room"])
    assert.equal(walks(h).some((w) => w.clicks.some((c) => /Delete/.test(c))), false)
    assert.equal(walks(h).at(-1)!.url, `${SITE}/app`)
    const { taken: _, ...room } = flow(h).pictures.room!
    assert.deepEqual(room, { width: 800, height: 600, look: { x: 1, y: 2, width: 3, height: 4 } })
    const jpeg = (x: unknown) => Buffer.from(String(x).split(",")[1]!, "base64").toString()
    assert.equal(jpeg(await h.cmd("flowPicture", "room")), `${SITE}/`)
    await h.cmd("navigate", `${SITE}/by-hand`)
    await h.cmd("useFlowPage", "armed")
    assert.equal(jpeg(await h.cmd("flowPicture", "armed")), `${SITE}/by-hand`)
    assert.equal(await h.cmd("flowPicture", "constructor"), null)

    // Another project has a map of its own, or none.
    await h.cmd("editFlow", { op: "title", step: "room", title: "Home" })
    await h.cmd("editFlow", { op: "move", step: "room", at: { x: 1, y: 2 } })
    const before = flow(h)
    await h.cmd("openProject", folder("other-flow"))
    assert.equal(h.snap().flow, undefined)
    await h.cmd("openProject", REPO)
    await until(() => h.snap().flow)

    await h.cmd("sendFlow", "add a warning")
    await until(() => lastPrompt(h).text.includes("add a warning"))
    await h.relaunch()
    buried(h)
    await until(() => h.snap().session)
    const after = flow(h)
    assert.deepEqual([after.flow, after.changes, after.pictures, after.ask], [before.flow, before.changes, before.pictures, before.ask])
    assert.deepEqual([after.work, after.undo, after.open], [undefined, false, false])
    assert.equal(jpeg(await h.cmd("flowPicture", "room")), `${SITE}/`)

    // The next map keeps the pictures of the screens that are as they were.
    await h.cmd("sendFlow", "again")
    await until(() => lastPrompt(h).text.includes('"again"'))
    const next = map()
    next.steps[1]!.screen!.path = "/elsewhere"
    await set(h, next)
    assert.deepEqual(Object.keys(flow(h).pictures).sort(), ["armed", "room"])
    await until(() => files().length === 3)
    assert.ok(files().every((f) => /^[0-9a-f]{32}\/([0-9a-f]{40}\.jpg|flow\.json)$/.test(f)), files().join())

    // A file that can't be read is put aside, and the project has no map.
    await h.core.dispose()
    const file = path.join(h.dir, "flows", files().find((f) => f.endsWith(".json"))!)
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replaceAll("/elsewhere", "//evil.example"))
    await h.relaunch()
    buried(h)
    await until(() => h.snap().session)
    assert.equal(h.snap().flow, undefined)
    assert.ok(files().some((f) => f.includes("flow.json.corrupt-")))
    await mapped(h)
    await h.cmd("dropFlow")
    await until(() => !files().some((f) => /\.(jpg|json)$/.test(f)))
  } finally {
    await h.close()
  }
})

/** Four screens, none with a click of the reviewer's. */
const screens = () => ({ ...map(), steps: ["a", "b", "c", "d"].map((id) => ({ id, title: id, kind: "screen", what: "A page.", screen: screen([], { path: `/${id}` }) })), links: [] })
/** How often the map was saved while `what` runs; no file is written between `hold` and `go`. */
async function writes(what: (saved: () => number, hold: () => void, go: () => void) => Promise<void>) {
  const { open, rename } = fs.promises
  let held: Promise<void> | undefined
  let go = () => {}
  let saved = 0
  fs.promises.open = (async (...a: Parameters<typeof open>) => (await held, open(...a))) as typeof open
  fs.promises.rename = async (from, to) => (await rename(from, to), void (path.basename(String(to)) === "flow.json" && saved++))
  try {
    await what(() => saved, () => void (held = new Promise((r) => (go = r))), () => go())
  } finally {
    go()
    Object.assign(fs.promises, { open, rename })
  }
}

test("pictures taken together are shown as they come and saved once: at the end, on a stop, and before a quit", async () => {
  const h = await boot()
  const taken = () => Object.keys(flow(h).pictures).join("")
  const onDisk = () => {
    const dir = path.join(h.dir, "flows")
    if (!fs.existsSync(dir)) return ""
    const name = fs.readdirSync(dir)[0]
    if (!name) return ""
    const at = path.join(dir, name)
    const file = path.join(at, "flow.json")
    if (!fs.existsSync(file)) return ""
    return Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).pictures).join("") + fs.readdirSync(at).filter((f) => f.endsWith(".jpg")).length
  }
  /** Takes them, up to a page that never comes. */
  const upTo = async (last: string) => {
    h.page.walk = (to) => (to.url?.endsWith(last) ? new Promise(() => undefined) : {})
    await h.cmd("takeFlowPictures")
    await until(() => flow(h).picturing && h.page.calls.some((c) => c[0] === "walk" && (c[1] as { url: string }).url.endsWith(last)))
  }
  try {
    await h.ready()
    withPictures(h)
    await mapped(h, screens())
    await until(() => onDisk() === "0")
    await sleep(50)
    await writes(async (saved) => {
      await upTo("/c")
      assert.deepEqual([taken(), flow(h).picturing, onDisk(), saved()], ["ab", { done: 2, total: 4 }, "2", 0])
      await h.cmd("openFlow", false)
      await until(() => onDisk() === "ab2")
      assert.equal(saved(), 1)
    })
    await upTo("/d")
    await h.relaunch()
    buried(h)
    await until(() => h.snap().session)
    assert.equal(taken(), "abc")

    await mapped(h, { ...screens(), title: "Again", steps: screens().steps.map((s) => ({ ...s, screen: { ...s.screen, path: `/again${s.screen.path}` } })) })
    await until(() => onDisk() === "0")
    await sleep(50)
    withPictures(h)
    await writes(async (saved) => {
      await h.cmd("takeFlowPictures")
      await until(() => !flow(h).picturing)
      await until(() => onDisk() === "abcd4")
      await sleep(50)
      assert.equal(saved(), 1)
    })
  } finally {
    await h.close()
  }
})

test("a map asked for while pictures are taken, and never sent, leaves the map there was with its pictures", async () => {
  const dir = folder("flows-refused")
  let refuse: (() => void) | undefined
  let last = ""
  const page = {
    state: () => ({ url: last || `${SITE}/`, loading: false }), busy: async () => false, holdFrames: () => () => {}, load() {},
    capture: async () => shot(last),
    walk: async (to: { url: string }) => ((last = to.url), to.url.endsWith("/c") ? new Promise(() => undefined) : {}),
  }
  const flows = createFlows({
    dataDir: dir, project: () => ({ directory: "/p" }), origin: () => SITE, page: () => page as never, boardOpen: () => false, preview() {},
    frame: async () => 800, serial: (job) => job(), open: async () => ({ session: "s", message: "m" }),
    send: async (_to, text) => (text.includes("another") ? new Promise((_, no) => (refuse = () => no(new Error("no agent")))) : undefined),
    waits: async () => true, cancel: async () => {}, halt: async () => false, carryOn() {}, resume: async () => {}, onChange() {}, log() {},
  })
  const files = () => fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.(jpg|json)$/.test(f)).length
  await flows.start("how it works")
  flows.event({ type: "inbox", session: "s", id: "m", status: "working" } as never)
  flows.command({ directory: "/p" }, { op: "flow.set", map: screens() } as never)
  flows.event({ type: "run", session: "s", status: "succeeded" } as never)
  await flows.takePictures()
  await until(() => flows.state()?.picturing?.done === 2)
  const asking = flows.start("another")
  await until(() => refuse)
  await sleep(50)
  assert.equal(files(), 3)
  refuse!()
  await assert.rejects(asking, /no agent/)
  await flows.dispose()
  assert.deepEqual([files(), Object.keys(flows.state()!.pictures), flows.state()!.flow!.title], [3, ["a", "b"], map().title])
  assert.match(String(await flows.picture("a")), /^data:image/)
})

test("a picture is read while another file is written, and is not taken for gone while it is on its way", async () => {
  const h = await boot()
  const read = async (id: string) => Buffer.from(String(await h.cmd("flowPicture", id)).split(",")[1] ?? "", "base64").toString()
  const late = <T>(p: Promise<T>) => Promise.race([p, sleep(300).then(() => "late" as const)])
  try {
    await h.ready()
    withPictures(h)
    await mapped(h, screens())
    await h.cmd("takeFlowPictures")
    await until(() => !flow(h).picturing && Object.keys(flow(h).pictures).length === 4)
    await sleep(50)
    await writes(async (_, hold, go) => {
      hold()
      await h.cmd("editFlow", { op: "title", step: "a", title: "A" })
      assert.deepEqual(await late(Promise.all(["a", "b", "c", "d"].map(read))), ["a", "b", "c", "d"].map((id) => `${SITE}/${id}`))

      const dir = path.join(h.dir, "flows")
      for (const f of fs.readdirSync(dir, { recursive: true }).map(String)) if (f.endsWith(".jpg")) fs.rmSync(path.join(dir, f))
      await h.cmd("navigate", `${SITE}/by-hand`)
      const using = h.cmd("useFlowPage", "a")
      await sleep(50)
      const [a, b] = [read("a"), read("b")]
      assert.equal(await late(a), "late")
      assert.equal(!!flow(h).pictures.a, true)
      go()
      await using
      assert.deepEqual([await a, await b], [`${SITE}/by-hand`, ""])
      assert.deepEqual(Object.keys(flow(h).pictures).sort(), ["a", "c", "d"])
    })
  } finally {
    await h.close()
  }
})

// Caught 2027-01-01, in review: each left the map at work for ever, or went on with one that was gone.
test("what goes away while something of the map is under way takes it along", async () => {
  const h = await boot()
  try {
    await h.ready()
    await mapped(h)
    await h.cmd("editFlow", { op: "title", step: "room", title: "Home" })
    const sent = h.w.prompts.length
    const [built] = await Promise.allSettled([h.cmd("buildFlow"), h.cmd("dropFlow")])
    assert.deepEqual([built.status, h.w.prompts.length, h.snap().flow], ["rejected", sent, undefined])

    await mapped(h)
    h.page.calls.length = 0
    await Promise.allSettled([h.cmd("takeFlowPictures"), h.cmd("dropFlow")])
    await sleep(20)
    assert.deepEqual(walks(h), [])

    // The conversation it was asked in is deleted.
    await asked(h)
    await h.cmd("deleteSession", h.snap().session!.id)
    await until(() => !flow(h).work)
    buried(h)

    // Another folder for the site: the walk was the other project's.
    await h.ready()
    await mapped(h)
    let signal: AbortSignal | undefined
    h.page.walk = (_to, s) => ((signal = s), new Promise(() => undefined))
    await shown(h, "menu", "walking")
    await until(() => signal)
    await h.cmd("setDirectory", folder("other"))
    assert.equal(signal!.aborted, true)
  } finally {
    await h.close()
  }
})

test("a map of a newer Bicycle42 is said to be one, and left as it is", async () => {
  const h = await boot()
  try {
    await h.ready()
    await mapped(h)
    await sleep(50)
    const dir = path.join(h.dir, "flows")
    const file = path.join(dir, fs.readdirSync(dir)[0]!, "flow.json")
    const newer = JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), version: 99 })
    await h.core.dispose()
    fs.writeFileSync(file, newer)
    await h.relaunch()
    buried(h)
    await until(() => h.snap().session)
    await assert.rejects(h.cmd("runCommand", "flow", "another"), /newer Bicycle42/)
    assert.equal(fs.readFileSync(file, "utf8"), newer)
  } finally {
    await h.close()
  }
})

// Caught 2027-01-01, in review: the message went from waiting to at work between two questions about it, and was taken for over.
test("a map can be asked for as soon as an agent that crashed is back", async () => {
  const h = await boot()
  try {
    await h.ready()
    await mapped(h)
    h.w.fa.exit()
    await until(() => h.snap().connection.status !== "online")
    await until(() => h.snap().connection.status === "online" && h.snap().session)
    buried(h)
    await mapped(h, { ...map(), title: "Again" })
    assert.deepEqual([flow(h).flow!.title, flow(h).error], ["Again", undefined])
  } finally {
    await h.close()
  }
})
