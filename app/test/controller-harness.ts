// The harness of the controller's tests (controller*.test.ts): a fresh controller for each test, with
// its own profile, in a shell that is not Electron, over the fake ACP agent the test plays.
//
// The tests are in several files because node runs files at the same time and a file's tests one after
// another: one file of them all was the longest thing CI waited for.
import crypto from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after } from "node:test"
import { timing } from "../src/main/acp"
import type { ChatEvent, Pane } from "../src/shared/types"
import { playedAgent, type Played } from "./played-agent"
import { pictureTiming } from "../src/main/turn-pictures"
import { testShell, type TestShell } from "./stubs/host"

timing.retryMin = 50
timing.retryMax = 200
pictureTiming.wait = 150
pictureTiming.settle = 50
/** Longer than a settled picture takes, for the checks that none is. */
export const PAST_PICTURE = 700

export const SITE = "http://site.test"
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export async function until(what: () => unknown, ms = 8000) {
  const end = Date.now() + ms
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out")
    await sleep(10)
  }
}

/** The folders the agent works in: real ones, since an agent on this computer works in this
 *  computer's. `folder("repo")` makes one; one never made is a folder that is gone. */
export const ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-ctl-folders-")))
after(() => fs.rmSync(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))
export const folder = (name: string) => {
  const p = path.join(ROOT, name)
  fs.mkdirSync(p, { recursive: true })
  return p
}
export const REPO = folder("repo")
export const GONE = path.join(ROOT, "gone")

/** The command the app is given for the fake agent; another word makes another agent. */
export const FAKE = "fake-agent"

export async function boot(opts: { settings?: Record<string, unknown>; reviews?: Record<string, unknown>; outbox?: Record<string, unknown>; docks?: Pane[]; agent?: (w: Played) => void; dir?: string; capture?: boolean; board?: boolean } = {}) {
  const dir = opts.dir ?? fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-ctl-"))
  // What a note sends, as the app left it on disk (src/main/outbox.ts), by the note's id.
  for (const [id, payload] of Object.entries(opts.outbox ?? {})) {
    fs.mkdirSync(path.join(dir, "outbox"), { recursive: true })
    fs.writeFileSync(path.join(dir, "outbox", `${crypto.createHash("sha1").update(id).digest("hex")}.json`), JSON.stringify(payload))
  }
  // A model is saved, so the app does not stop to ask which of the agent's two to start with.
  const settings = opts.settings ?? { version: 1 }
  if (settings.version === 1 && !("defaultModel" in settings)) settings.defaultModel = { providerID: "fake", id: "fake/alpha" }
  if (opts.settings || !opts.dir) fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(settings))
  for (const [origin, review] of Object.entries(opts.reviews ?? {})) {
    fs.mkdirSync(path.join(dir, "reviews"), { recursive: true })
    fs.writeFileSync(path.join(dir, "reviews", `${encodeURIComponent(origin)}.json`), JSON.stringify(review))
  }
  /** The agents, by the command that starts them. */
  const agents = new Map<string, Played>()
  const agentOf = (command = FAKE) => {
    let w = agents.get(command)
    if (!w) agents.set(command, (w = playedAgent())), opts.agent?.(w)
    return w
  }
  const w = agentOf()
  const quiet = { log: console.log, warn: console.warn, error: console.error }
  if (!process.env.V) console.log = console.warn = console.error = () => {}
  const shells: TestShell[] = []
  const shellOn = () => {
    const s = testShell(dir, { docks: opts.docks, capture: opts.capture, board: opts.board, agent: (command) => agentOf(command.join(" ")).fa.connect() })
    shells.push(s)
    return s
  }
  let shell = shellOn()
  const cmd = (name: string, ...args: unknown[]) => shell.core.invoke(name, args)
  const snap = () => shell.core.snapshot()
  const notes = () => snap().review.notes.map((n) => `${n.n}:${n.status}`).join(" ")
  let k = 0
  const note = (text: string, id = `n${++k}`) => {
    shell.page.message({ type: "note", note: { id, text, url: `${SITE}/`, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }, targets: [], area: null, strokes: [], bounds: { x: 1, y: 2, w: 3, h: 4 } } })
    return id
  }
  const agent = {
    /** The turn under way in `s` (in any conversation without), the oldest first: once the agent
     *  has the message (a note reads "working" a moment before). */
    async turn(s?: string) {
      const find = () => w.live.find((x) => !x.ended && (!s || x.session === s))
      await until(find).catch(() => {
        throw new Error(`no turn under way${s ? ` in ${s}` : ""}`)
      })
      return find()!
    },
    async finishes(s?: string) {
      ;(await agent.turn(s)).end()
    },
    /** It says it was cancelled (stopped where it was). */
    async isStopped(s?: string) {
      ;(await agent.turn(s)).end("cancelled")
    },
  }
  const h = {
    dir,
    w,
    agents: agentOf,
    cmd,
    snap,
    notes,
    note,
    agent,
    get shell() {
      return shell
    },
    get core() {
      return shell.core
    },
    get page() {
      return shell.page
    },
    chat: () => shell.sent.filter((x) => x[0] === "chat").map((x) => x[1] as ChatEvent),
    /** Starts the agent (the fake, or the one `command` names). */
    connect: (command = FAKE) => cmd("connectAgent", { id: "custom", command }),
    /** Start the agent, open the site, pick its folder; resolves once a conversation is open. */
    async ready(at = REPO) {
      await h.connect()
      shell.page.load(`${SITE}/`)
      await cmd("setDirectory", at)
      await until(() => !!snap().session)
      await sleep(30)
      return snap().session!.id
    },
    /** The app quits, and starts again on the same data. */
    async relaunch() {
      await shell.core.dispose()
      shell = shellOn()
    },
    async close() {
      for (const s of shells) await Promise.resolve(s.core.invoke("disconnect", [])).catch(() => undefined)
      for (const s of shells) await s.core.dispose()
      Object.assign(console, quiet)
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    },
  }
  return h
}
export type H = Awaited<ReturnType<typeof boot>>

/** The agent finishes the turn under way. One note is one turn: the next waiting note is sent
 *  only once this one's run has ended. */
export const turn = (h: H, s?: string) => h.agent.finishes(s)
export const lastPrompt = (h: H) => h.w.prompts.at(-1)!
export const savedSite = (extra: Record<string, unknown> = {}) => ({ version: 1, lastUrl: `${SITE}/`, sites: { [SITE]: { directory: REPO, ...extra } } })
export const savedNote = (id: string, n: number, status: string, message: string, session: string) => ({ id, n, text: id, status, lane: "main", message, session, anchor: {} })
export const settingsOf = (h: H) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(h.dir, "settings.json"), "utf8"))
  } catch {
    return {} // not written yet
  }
}
/** The settings on disk once `there` holds for them. The store writes a moment after a change,
 *  later still on a busy computer: a fixed wait read the old file there, and failed. */
export async function savedOnce(h: H, there: (saved: ReturnType<typeof settingsOf>) => unknown) {
  await until(() => there(settingsOf(h)))
  return settingsOf(h)
}

export const shot = (name: string) => {
  const s = { getSize: () => ({ width: 800, height: 600 }), crop: () => s, resize: () => s, toJPEG: () => Buffer.from(name) }
  return s
}
