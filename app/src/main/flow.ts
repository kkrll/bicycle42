// A project's flow: the map of a process of its site that /flow asks the agent for, which the
// reviewer edits and has built (shared/flow.ts has its shape and its edits). Here: the map each
// project has, the messages about it, the page brought to a step, and the steps' pictures. core.ts
// only wires it.
//
// What the agent sends is checked (readFlow) and never trusted further: an address is the site's
// own with a path behind it, a click that deletes, pays or sends is pressed only once the reviewer
// has said so (one word of theirs, one press), and a step's id becomes a file name only as its hash.
//
//   <dir>/flows/<hash of the computer and the folder>/flow.json       the map, and as the agent sent it
//   <dir>/flows/<…>/<hash of a step's id>.jpg                         its picture
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { editFlow, flowChanges, keepPlaces, readFlow, stopsAt, type Flow, type FlowEdit, type FlowPicture, type FlowScreen, type FlowState, type FlowStep } from "../shared/flow"
import type { BackendEvent, CommandResult } from "../shared/types"
import type { VariantCommand } from "./code-command"
import type { Walked } from "./flow-walk"
import type { Page } from "./page"
import { createQueue } from "./queue"
import { captureNow, turnJpeg, type AskFrame } from "./turn-pictures"

// ── what the agent is asked ─────────────────────────────────────────────────────────────────────
// Each starts with a line the chat reads back (parseFlowAsk), so the reviewer sees their own words
// there and not the whole of it.

const MAP_HEAD = "Draw a flow of this web app as a map in Bicycle42: "
const CHANGE_HEAD = "Change the flow's map in Bicycle42: "
const BUILD_HEAD = "Build the flow in Bicycle42: "

const SHAPE = `The map is an object of this shape:

{
  title: "up to 5 words",
  mode: "now" | "new",              // how it works today, or a flow being designed
  summary: "one or two sentences: what the reviewer should know first",
  steps: [{
    id: "short-slug",               // lowercase letters, digits and dashes; a step keeps its id when the map is sent again
    title: "up to 5 words, as a user would say it",
    kind: "screen" | "system" | "choice" | "end",
    state: "exists" | "changed" | "new",   // as the app is now, to be changed, or to be made
    side: false,                    // true: not on the main path (errors, cancel, edge cases)
    what: "one sentence: what the user sees or what happens",
    sure: true,                     // false: you could not confirm it in the code
    code: [{ file: "path", line: 12 }],
    screen: {                       // for every "screen" that exists or is changed, and no other step
      path: "/address",             // where the app opens for it, from the site's root
      needs: "signed in, a saved project",   // what must be true first, or ""
      clicks: ["Account", "More"],  // the labels to press in order, from that address to this state; [] if the address is enough
      risky: false,                 // true: the last click changes, sends or deletes something for real
      look: "the visible text or aria-label of the one element this step is about",
    },
    sketch: ["Heading: …", "Field: …", "Button: …"],  // only for a new screen, or what is added to a changed one: its parts, top to bottom, up to 7
  }],
  links: [{ from: "id", to: "id", label: "what the user does or what is true, up to 4 words, or empty" }],
  questions: ["decisions only the reviewer can make, up to 4; none for mode now unless the code leaves something unclear"],
  findings: ["mode now: things in the flow that look wrong, missing or surprising, each with file:line, up to 4"],
}`

const RULES = `Rules:
- Screens first. A step is something the user sees, or something that happens that they would care about. Functions, components and files are not steps; they go in "code".
- The main path in 4 to 9 steps, and at most 6 side steps. Fold small things into the step they belong to.
- Different states of one screen (a menu open, a button armed, an error shown) are steps of their own when the user has to act or decide there.
- "code" points at the line that makes the step true: where it is drawn, or where it happens. Open the file and check the line. A step you have inferred has sure: false.
- "clicks" are pressed by the app, in order, word for word: the exact visible labels (or aria-labels) in the code, nothing else. The app stops by itself before one that deletes, pays or sends.
- mode "new": reuse what exists. Say which screens exist, which change and which are new, and follow how the app already words and does things. Pick the simplest design that works; put real alternatives in "questions", not in the map.
- Every step but the first is reached by a link, and every step but an "end" leads somewhere.`

const SEND = `with the execute tool of the bicycle42 MCP server: \`await b42.flow.set({ … })\`. If it throws, it says what to put right: do that, and send the whole map again.`

/** The map as the agent is given it: where the steps are drawn is not its concern. */
const plain = (flow: Flow) => editFlow(flow, { op: "tidy" })
const bullets = (lines: string[]) => lines.map((l) => `- ${l}`).join("\n")
/** In one line whatever is in it, so that the prompt's first line can be read back. */
const oneLine = (text: string) => JSON.stringify(text.replace(/\s+/g, " ").trim())

export function mapPrompt(ask: string) {
  return [
    `${MAP_HEAD}${oneLine(ask)}`,
    "",
    "The reviewer sees it beside the running app: every step that is a screen shows a picture of it, and clicking a step opens the app there. They will edit the map, and later ask for what is different in it to be built.",
    "",
    "Read the code, and change no file. Run nothing but reads and searches.",
    "",
    `Send the map ${SEND}`,
    "",
    SHAPE,
    "",
    RULES,
    "",
    "Once it is taken, reply in one or two sentences. Do not repeat the map in the chat.",
  ].join("\n")
}

/** `edits`: what the reviewer changed since the agent sent the map, one line each. */
export function changePrompt(words: string, flow: Flow, edits: string[]) {
  return [
    `${CHANGE_HEAD}${oneLine(words)}`,
    "",
    "The map as it stands:",
    "```json",
    JSON.stringify(plain(flow)),
    "```",
    ...(edits.length
      ? [
          "",
          "The reviewer changed this in it since you sent it. Keep these edits: a step they touch is \"changed\" or \"new\", not \"exists\", and what they took out is said in the \"what\" of the step before it.",
          bullets(edits),
        ]
      : []),
    "",
    "Change no file. Change in the map what the reviewer asks for, and leave the rest of it, and the steps' ids, as they are.",
    "",
    `Send the whole map again ${SEND}`,
    "",
    SHAPE,
    "",
    RULES,
    "",
    "Once it is taken, reply in one or two sentences. If they only asked something, answer it, and send the map again all the same.",
  ].join("\n")
}

export function buildPrompt(flow: Flow, changes: string[]) {
  return [
    `${BUILD_HEAD}${changes.length} ${changes.length === 1 ? "change" : "changes"}`,
    "",
    "Build what is different from the app as it is, and nothing else:",
    bullets(changes),
    "",
    "The whole flow, for where each belongs:",
    "```json",
    JSON.stringify(plain(flow)),
    "```",
    "",
    "Reuse what the app has, and follow how it already words and does things. A step that is not in the list stays as it is.",
    "",
    `When it is built, send the whole map again as the app now is ${SEND}`,
    'What you built is then "exists", with its "code" and, for a screen, its "screen"; what you could not build keeps its state. Steps keep their ids.',
    "",
    SHAPE,
  ].join("\n")
}

/** What a message of these asks, in the reviewer's own words, by its first line (asks.ts). */
export function parseFlowAsk(line: string): string | undefined {
  if (line.startsWith(BUILD_HEAD)) return /^\d+ changes?$/.test(line.slice(BUILD_HEAD.length)) ? `Build the flow: ${line.slice(BUILD_HEAD.length)}` : undefined
  for (const [head, before] of [[MAP_HEAD, "/flow "], [CHANGE_HEAD, ""]] as const) {
    if (!line.startsWith(head)) continue
    try {
      const words: unknown = JSON.parse(line.slice(head.length))
      return typeof words === "string" ? `${before}${words}` : undefined
    } catch {
      return undefined // not as it was written here
    }
  }
  return undefined
}

// ── the module ──────────────────────────────────────────────────────────────────────────────────

/** A project is its folder, on its computer (none: this one). */
export type FlowProject = { host?: string; directory: string }
/** A message in a conversation. */
export type FlowMessage = { session: string; message: string }

export type FlowsDeps = {
  /** The app's data folder: the maps are kept under `flows/` there. */
  dataDir: string
  /** The project that is open. */
  project(): FlowProject | undefined
  /** The origin of the site under review, "" while there is none. */
  origin(): string
  page(): Page | undefined
  /** The board is over the page: it can't be pictured. */
  boardOpen(): boolean
  /** Puts the page in preview mode, where a press is the site's. */
  preview(): void
  frame: AskFrame
  /** One at a time with the other pictures taken of the page. */
  serial<T>(job: () => Promise<T>): Promise<T>
  /** The open conversation, and an id for a message to it. Rejects with a sentence. */
  open(): Promise<FlowMessage>
  /** Sends it, if it is still `wanted` as it goes to the agent (rejects when not). `name`: what the
   *  conversation is about, while it has no name. */
  send(to: FlowMessage, text: string, name: string, wanted: () => boolean): Promise<void>
  /** Whether the message is still with the agent: waiting, or its conversation at work. */
  waits(to: FlowMessage): Promise<boolean>
  /** Takes the message out of the agent's queue. */
  cancel(to: FlowMessage): Promise<void>
  /** Stops that message and no other, at work or waiting. False when it is neither. */
  halt(to: FlowMessage): Promise<boolean>
  /** What waited behind a message stopped so goes on: the conversation's messages, and notes. */
  carryOn(to: FlowMessage): void
  /** What waits in its conversation goes on, if nothing runs there. */
  resume(to: FlowMessage): Promise<void>
  /** The flow's state changed: the window is told. */
  onChange(): void
  log(level: "info" | "warn" | "error", msg: string, data?: unknown): void
}

export type Flows = {
  /** The open project's, for the window. */
  state(): FlowState | undefined
  /** `/flow <ask>`; without one, the map there is. */
  start(ask: string): Promise<CommandResult | void>
  open(open: boolean): void
  send(text: string): Promise<void>
  build(): Promise<void>
  edit(edit: FlowEdit): void
  undo(): void
  redo(): void
  /** Stops the message about the map, and nothing else of the agent's. */
  halt(): Promise<void>
  drop(): void
  /** Resolves once the page is on its way: how it goes is in `state().shown`. */
  showStep(step: string, press: boolean): Promise<void>
  /** …and here in `state().picturing`. */
  takePictures(): Promise<void>
  usePage(step: string): Promise<void>
  picture(step: string): Promise<string | null>
  /** Code Mode's `b42.flow`, from an agent at work in `project`. */
  command(project: FlowProject, command: VariantCommand): unknown
  /** What the agent in use said: a message about a map ends with its turn. */
  event(e: BackendEvent): void
  /** The agent in use was let go of: nothing of its turns is heard any more. */
  agentGone(): void
  /** The reviewer sent the page somewhere (an address, back, reload). */
  moved(): void
  /** The page, or the project, is another than it was, whoever did it. */
  pageChanged(): void
  /** The page has a new document. */
  document(): void
  /** Before a quit: resolves once all is on disk. */
  dispose(): Promise<void>
}

/** A message about the map that is with the agent. `sent` once it was accepted, `started` once its
 *  turn began, `answered` once a map came in it, `halted` once the
 *  reviewer stopped it. */
type Work = FlowMessage & { kind: "mapping" | "building"; sent?: true; started?: true; answered?: true; halted?: true }
/** A map, and the one the agent sent that its edits are counted from. */
type Was = { flow: Flow; base: Flow }
/** A project's map, and everything about it. */
type Held = {
  id: string
  open: boolean
  ask: string
  flow?: Flow
  /** The map as the agent last sent it: what the edits are counted from. */
  base?: Flow
  /** The map before each edit and each map of the agent's that changed it, the oldest first. A
   *  build clears it: the code is no longer as those maps have it. */
  before: Was[]
  /** …and those taken back, the last of them last. */
  after: Was[]
  changes: string[]
  /** Those of `changes` that are the reviewer's own; the rest the agent sent as to be built. */
  edits: string[]
  work?: Work
  error?: string
  built?: true
  pictures: Map<string, FlowPicture>
  shown?: FlowState["shown"]
  /** Where the page waits for the reviewer's word: the click (its place among `clicks`) not
   *  pressed, and the page then. */
  stop?: { screen: string; at: number; url: string; documents: number }
  picturing?: FlowState["picturing"]
}
/** `locked`: a file is there that is not ours to write (a newer Bicycle42's, or one that can't be
 *  read), and the sentence that says so. */
type Place = { dir: string; held?: Held; locked?: string; dirty?: true }
/** The page on its way to a step, or through several. There is one at most; whatever takes its
 *  place, or ends it, makes `run` another one. */
type Run = { place: Place; held: Held; origin: string; walk?: AbortController; home?: boolean; strayed?: true }
type Arrival =
  | { state: "there"; look?: FlowPicture["look"] }
  | { state: "stopped"; next: string; at: number }
  | { state: "lost"; say: string }

/** In one place so the tests can shorten it. How long a message that waits behind a stopped turn is
 *  left to go by itself, in ms. */
export const flowTiming = { resume: 1000 }

const VERSION = 1
const JPEG = "data:image/jpeg;base64,"
/** How many edits can be taken back. */
const UNDO_MAX = 200
const HOW = "Type what to map after /flow: “/flow show me how account deletion works now”, or “/flow a new flow for project sharing”."
const AT_WORK = "The agent is at work on the map. Wait until it is done, or stop it first."
const MID_NOTE = "Finish the open note or edit on the page first."
const NO_MAP = "There is no map yet. Type /flow and what to map."

const say = (err: unknown) => (err instanceof Error ? err.message : String(err))
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)
const isNumber = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x)
const sameScreen = (screen: FlowScreen | undefined) => JSON.stringify(screen) ?? ""
const needs = (screen: FlowScreen) => (screen.needs ? ` (the step needs: ${screen.needs.replace(/\.$/, "")})` : "")
const stepOf = (flow: Flow | undefined, id: string) => flow?.steps.find((s) => s.id === id)
const pictureFile = (step: string) => `${crypto.createHash("sha1").update(step).digest("hex")}.jpg`
const originOf = (url: string) => {
  try {
    const u = new URL(url)
    return /^https?:$/.test(u.protocol) ? u.origin : ""
  } catch {
    return ""
  }
}
/** The next click from `at` on that the app does not press by itself, as an index; -1 for none. */
function nextStop(screen: FlowScreen, at: number) {
  const i = stopsAt({ ...screen, clicks: screen.clicks.slice(at) })
  return i < 0 ? -1 : at + i
}
/** What was read from disk, as a picture's numbers. */
function readPicture(x: unknown): FlowPicture | undefined {
  if (!isObject(x) || ![x.width, x.height, x.taken].every((n) => isNumber(n) && n > 0)) return undefined
  const l = x.look
  const look = isObject(l) && [l.x, l.y, l.width, l.height].every(isNumber) ? { x: l.x as number, y: l.y as number, width: l.width as number, height: l.height as number } : undefined
  return { width: x.width as number, height: x.height as number, taken: x.taken as number, ...(look ? { look } : {}) }
}

export function createFlows(deps: FlowsDeps): Flows {
  const { log, onChange } = deps
  const places = new Map<string, Place>()
  /** The files of one project are written and removed one at a time, in the order asked. */
  const queue = createQueue()
  let run: Run | undefined
  /** How many documents the page has had: one that reloaded is not where it was. */
  let documents = 0
  /** A step led the page to another site, which the app then takes for the one under review: the
   *  steps still open on the site it came from, until the reviewer sends the page somewhere. */
  let strayed: { at: string; from: string } | undefined
  /** What the last "/flow <ask>" said it would take the place of. */
  let asked: { flow: Flow; ask: string } | undefined

  // ── the map each project has, in memory and on disk ─────────────────────────────────────────────

  const fresh = (ask: string): Held => ({ id: `flow_${crypto.randomBytes(6).toString("hex")}`, open: false, ask, before: [], after: [], changes: [], edits: [], pictures: new Map() })

  function placeOf({ host, directory }: FlowProject): Place {
    const key = `${host ?? ""}\0${directory}`
    let place = places.get(key)
    if (!place) {
      place = { dir: path.join(deps.dataDir, "flows", crypto.createHash("sha256").update(key).digest("hex").slice(0, 32)) }
      places.set(key, place)
      place.held = read(place)
    }
    return place
  }
  function current(): Place | undefined {
    const project = deps.project()
    return project && placeOf(project)
  }
  function need(): Place {
    const place = current()
    if (!place) throw new Error("Open a project first.")
    if (place.locked) throw new Error(place.locked)
    return place
  }
  function needMap() {
    const place = need()
    const held = place.held
    if (!held?.flow || !held.base) throw new Error(NO_MAP)
    return { place, held: held as Held & { flow: Flow; base: Flow } }
  }
  function needStep(id: unknown) {
    const { place, held } = needMap()
    const step = typeof id === "string" ? stepOf(held.flow, id) : undefined
    if (!step) throw new Error("That step is not on the map any more.")
    return { place, held, step }
  }

  /** The map is now `flow`. What was shown or pictured of a step that is gone, or whose screen is
   *  another, goes with it. (A picture of a step the reviewer removed stays until the map is
   *  another of the agent's: they may take that back.) */
  function put(held: Held, flow: Flow, base = held.base!) {
    const was = held.flow
    const another = base !== held.base
    delete held.built
    held.flow = flow
    held.base = base
    held.changes = flowChanges(base, flow)
    const sent = flowChanges(base, base)
    held.edits = held.changes.filter((c) => !sent.includes(c))
    const same = (id: string) => !!stepOf(flow, id) && sameScreen(stepOf(was, id)?.screen) === sameScreen(stepOf(flow, id)?.screen)
    if (held.shown && !same(held.shown.step)) {
      if (run?.held === held && !held.picturing) stop()
      delete held.shown
      delete held.stop
    }
    if (another) for (const id of [...held.pictures.keys()]) if (!same(id)) held.pictures.delete(id)
  }

  /** What is on disk, checked as what an agent sends is. A file that can't be read is moved aside,
   *  one of a newer version is left alone (as store.ts does). */
  function read(place: Place): Held | undefined {
    const file = path.join(place.dir, "flow.json")
    let text: string
    try {
      text = fs.readFileSync(file, "utf8")
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        place.locked = "This project's map could not be read from the disk. Start Bicycle42 again to try once more."
        log("error", "flow: can't read file", { file, error: String(err) })
      }
      return undefined
    }
    try {
      const raw: unknown = JSON.parse(text)
      if (!isObject(raw)) throw new Error("not a JSON object")
      if (typeof raw.version === "number" && raw.version > VERSION) {
        place.locked = "This project's map was made by a newer Bicycle42. Update the app to go on with it."
        log("error", "flow: the map was written by a newer Bicycle42; this version won't change it", file)
        return undefined
      }
      const held = fresh(typeof raw.ask === "string" ? raw.ask : "")
      // readFlow takes no places; each is put back as a move of the reviewer's is.
      let flow = readFlow(raw.flow)
      for (const s of (raw.flow as { steps: Array<{ id: string; at?: { x: number; y: number } }> }).steps) if (s.at) flow = editFlow(flow, { op: "move", step: s.id, at: s.at })
      put(held, flow, readFlow(raw.base))
      for (const s of flow.steps) {
        const picture = isObject(raw.pictures) && Object.hasOwn(raw.pictures, s.id) ? readPicture(raw.pictures[s.id]) : undefined
        if (picture) held.pictures.set(s.id, picture)
      }
      return held
    } catch (err) {
      log("warn", "flow: unreadable map moved aside", { file, reason: say(err) })
      try {
        fs.renameSync(file, `${file}.corrupt-${Date.now()}`)
      } catch {} // the next save replaces it
      return undefined
    }
  }

  /** Whole or not at all: a quit or a crash meanwhile leaves the file it replaces. */
  async function write(file: string, data: string | Buffer) {
    await fs.promises.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    const tmp = `${file}.tmp`
    const handle = await fs.promises.open(tmp, "w", 0o600)
    try {
      await handle.writeFile(data)
      // On disk before the rename, or a power cut could leave the new name on an empty file.
      await handle.sync()
    } finally {
      await handle.close()
    }
    await fs.promises.rename(tmp, file)
  }

  /** What is on disk becomes what is in memory: the map, or none, and no picture it does not have.
   *  Several asked for while one is written are one. */
  function save(place: Place) {
    if (place.locked || place.dirty) return
    place.dirty = true
    void queue.run(place.dir, async () => {
      delete place.dirty
      const held = place.held
      // (The agent does not have the message yet, and may never: until then the map that was there,
      // and its pictures, are left as they are. A save follows either way.)
      if (held?.work && !held.work.sent && !held.flow) return
      const file = path.join(place.dir, "flow.json")
      try {
        if (held?.flow) await write(file, JSON.stringify({ version: VERSION, ask: held.ask, flow: held.flow, base: held.base, pictures: Object.fromEntries(held.pictures) }))
        else await fs.promises.rm(file, { force: true })
        const kept = new Set([...(held?.pictures.keys() ?? [])].map(pictureFile))
        for (const f of await fs.promises.readdir(place.dir).catch(() => [])) if (/\.(jpg|tmp)$/.test(f) && !kept.has(f)) await fs.promises.rm(path.join(place.dir, f), { force: true })
      } catch (err) {
        log("error", "flow: save failed, will try again with the next change", { file, error: String(err) })
      }
    })
  }

  // ── the messages about it ───────────────────────────────────────────────────────────────────────

  /** Where a message of this project's goes. */
  async function conversation(place: Place, held?: Held): Promise<FlowMessage> {
    const to = await deps.open()
    if (current() !== place) throw new Error("The project changed meanwhile. Try again.")
    if (held && place.held !== held) throw new Error("The map changed meanwhile. Try again.")
    return to
  }

  async function tell(held: Held, kind: Work["kind"], to: FlowMessage, text: string, name: string) {
    // (Here, with nothing awaited before it is set: of two asked for at once, one goes.)
    if (held.work) throw new Error(AT_WORK)
    const work: Work = { ...to, kind }
    held.work = work
    delete held.error
    delete held.built
    onChange()
    try {
      await deps.send(to, text, name, () => !work.halted)
      work.sent = true
    } catch (err) {
      if (held.work === work) delete held.work
      onChange()
      if (!work.halted) throw err
      deps.carryOn(work)
      throw new Error("Stopped. The agent never got the message.")
    }
    // (Stopped as it was on its way: the agent has it only now.)
    if (work.halted) await halt(held, work)
  }

  /** The message's turn is over, or will never be. */
  function end(held: Held, how: "done" | "failed" | "stopped" | "unread" | "gone", why = "") {
    const work = held.work
    if (!work) return
    delete held.work
    const map = held.flow ? "the map again" : "a map"
    if (work.halted && how !== "gone") {
      how = "stopped"
      // (The reviewer stopped the map only. Once the turn that ended has let go of the conversation.)
      queueMicrotask(() => deps.carryOn(work))
    }
    if (work.answered && work.kind === "building" && how === "done") held.built = true
    // (The map there was is still the map: the reviewer who stopped a change of it is told nothing new.)
    const meant = work.halted && work.kind === "mapping" && !!held.flow
    if (!work.answered && !meant)
      held.error = {
        done: `The agent ended its turn without sending ${map}.`,
        failed: `The agent failed before it sent ${map}${why ? `: ${why.replace(/\.$/, "")}` : ""}.`,
        stopped: `The agent was stopped before it sent ${map}.`,
        unread: "The agent did not get to the message about the map.",
        gone: `The agent went away before it sent ${map}.`,
      }[how] + (work.kind === "building" && work.started && how !== "done" ? " What it had changed in your files stays changed." : "")
    onChange()
  }

  async function halt(held: Held, work: Work) {
    work.halted = true
    // (Not with the agent: its end was missed, or it is on its way there, and `tell` sees to it.)
    if (!(await deps.halt(work)) && work.sent && held.work === work) end(held, "stopped")
  }

  /** Something was missed: asked, instead of waited for. */
  async function check(held: Held, work: Work) {
    const waits = await deps.waits(work).catch(() => true)
    if (!waits && held.work === work) end(held, work.started ? "done" : "unread")
  }

  function event(e: BackendEvent) {
    for (const { held } of places.values()) {
      const work = held?.work
      if (!held || !work) continue
      /** Nothing more will be heard of it. */
      const lost = (what: string, err: unknown) => {
        log("warn", what, say(err))
        if (held.work === work && !work.started) end(held, "unread")
      }
      if (e.type === "connection") {
        // (Out of reach, it works on there.)
        if (e.state.status === "offline" && !e.state.away) end(held, "gone")
        continue
      }
      if (e.type === "resync" && !e.session && work.sent) void check(held, work)
      if (!("session" in e) || e.session !== work.session) continue
      if (e.type === "resync" && work.sent) void check(held, work)
      else if (e.type === "session-gone") end(held, "gone")
      else if (e.type === "inbox" && e.id === work.message) {
        if (e.status === "working") work.started = true
        else if (e.status === "cancelled") end(held, "unread")
      } else if (e.type === "inbox" && e.status === "working" && work.started) end(held, "done") // the next message was handed over: this one's turn is over
      else if (e.type === "run" && e.status !== "started") {
        if (work.started) end(held, e.status === "succeeded" ? "done" : e.status === "failed" ? "failed" : "stopped", e.error)
        // What waits behind a turn that failed goes only once something else is sent: the map
        // would be "being drawn" until then. It is taken out, and the reviewer asks again.
        else if (e.status === "failed") void deps.cancel(work).catch((err) => lost("can't take back a message about the map", err))
        // A Stop takes out what waits. One that was sent as the turn was still winding down is left
        // there, and the reviewer meant it to go: it does, after whatever else is on its way.
        // (So with one behind a turn that ended by itself as it was being stopped.)
        else
          setTimeout(() => {
            if (held.work === work && !work.started) void deps.resume(work).catch((err) => lost("can't go on with a message about the map", err))
          }, flowTiming.resume).unref()
      }
    }
  }

  const remember = (held: Was & { before: Was[] }) => void (held.before = [...held.before, { flow: held.flow, base: held.base }].slice(-UNDO_MAX))

  function command(project: FlowProject, c: VariantCommand): unknown {
    const place = placeOf(project)
    const held = place.held
    if (c.op === "flow.get") return held?.flow ? plain(held.flow) : null
    if (c.op !== "flow.set") throw new Error("There is no such command.")
    if (!held?.work?.started) throw new Error("The flow was not taken: a map is sent only in answer to the reviewer's own message about one (/flow).")
    if (held.work.halted) throw new Error("The flow was not taken: the reviewer stopped this. Do not send it again.")
    const next = keepPlaces(readFlow(c.map), held.flow)
    // (An answer that changes nothing of it is no step to take back, and leaves the edits to be built.)
    if (held.work.kind === "mapping" && JSON.stringify(next) === JSON.stringify(held.flow)) {
      held.work.answered = true
      return { steps: next.steps.length }
    }
    // (One message can send it more than once: what the reviewer takes back is the whole answer.)
    if (held.work.kind === "building") held.before = []
    else if (held.flow && !held.work.answered) remember(held as Held & Was)
    held.after = []
    // (What was just built looks like its picture no more.)
    if (held.work.kind === "building") for (const s of held.flow?.steps ?? []) if (s.state !== "exists") held.pictures.delete(s.id)
    put(held, next, next)
    held.work.answered = true
    delete held.error
    save(place)
    onChange()
    return { steps: next.steps.length }
  }

  // ── the page brought to a step ──────────────────────────────────────────────────────────────────

  /** The walk under way ends where it is, and nothing more of it is pressed or shown. */
  function stop() {
    const was = run
    run = undefined
    if (!was) return
    was.walk?.abort()
    // (Here and not in `takePictures`: a quit waits for what is asked for by now.)
    if (was.held.picturing) save(was.place)
    delete was.held.picturing
    if (was.held.shown?.state === "walking") delete was.held.shown
  }
  function begin(place: Place, held: Held, origin: string): Run {
    stop()
    delete held.stop
    return (run = { place, held, origin })
  }
  const finish = (r: Run) => void (run === r && (run = undefined))

  function pageChanged() {
    const r = run
    if (!r) return
    if (current() !== r.place) return stop(), onChange()
    const at = originOf(deps.page()?.state().url ?? "")
    if (at === r.origin) r.home = true
    else if (r.home && !r.strayed) {
      // A click, or the site itself, led to another site: nothing is pressed there.
      r.strayed = true
      if (at) strayed = { at, from: r.origin }
      r.walk?.abort()
    }
  }
  function moved() {
    strayed = undefined
    const held = current()?.held
    if (held) delete held.stop
    if (run) stop(), onChange()
  }
  const siteOrigin = () => (strayed && strayed.at === deps.origin() ? strayed.from : deps.origin())

  async function walk(r: Run, to: Parameters<Page["walk"]>[0]): Promise<Walked> {
    const p = deps.page()
    if (!p) throw new Error("No page is open.")
    if (run !== r || r.strayed) throw new Error("The walk is over.")
    const end = (r.walk = new AbortController())
    // (Not left waiting for a page that does not hear it.)
    const ended = new Promise<never>((_, reject) => end.signal.addEventListener("abort", () => reject(new Error("The walk is over.")), { once: true }))
    return Promise.race([p.walk(to, end.signal), ended])
  }

  /** Brings the page to a screen, up to the first click that is the reviewer's to approve.
   *  `approved`: the one they did, the page waiting at it. It is pressed by itself: what comes
   *  after it is looked at again, and may stop again. */
  async function go(r: Run, screen: FlowScreen, approved?: number): Promise<Arrival> {
    const missing = (label: string): Arrival => ({ state: "lost", say: `“${label}” was not found on the page${needs(screen)}.` })
    const elsewhere = (): Arrival => ({ state: "lost", say: "The page went on to another site, so the app stopped there." })
    delete r.strayed
    r.home = approved !== undefined
    let from = 0
    try {
      if (approved !== undefined) {
        const label = screen.clicks[approved]!
        const pressed = await walk(r, { origin: r.origin, clicks: [label], look: "", asked: true })
        if (pressed.missing !== undefined) return missing(pressed.missing)
        if (pressed.stopped !== undefined) return { state: "lost", say: `“${label}” could not be pressed.` }
        from = approved + 1
      }
      const until = nextStop(screen, from)
      const clicks = screen.clicks.slice(from, until < 0 ? undefined : until)
      // (Behind the site's own origin, so that no path can lead to another.)
      const got = await walk(r, { ...(approved === undefined ? { url: `${r.origin}${screen.path}` } : {}), origin: r.origin, clicks, look: until < 0 ? screen.look : "" })
      if (r.strayed || originOf(deps.page()?.state().url ?? "") !== r.origin) return elsewhere()
      if (got.missing !== undefined) return missing(got.missing)
      // A click that turned out to do something for real (it sends a form) waits like a risky one.
      const at = got.stopped !== undefined ? from + got.stopped : until
      const look = got.look ? { look: got.look } : {}
      if (at >= 0) return { state: "stopped", next: screen.clicks[at]!, at }
      // The page is open and the step is not on it (signed in where it needs signed out): that is
      // no picture of it.
      if (screen.look && !got.look) return { state: "lost", say: `The page is open, but “${screen.look}” is not on it${needs(screen)}.` }
      return { state: "there", ...look }
    } catch (err) {
      return r.strayed ? elsewhere() : { state: "lost", say: say(err) }
    }
  }

  /** …for the reviewer: what is shown says how it goes, and the step has its picture once it is there. */
  async function show(r: Run, step: FlowStep & { screen: FlowScreen }, approved?: number) {
    const { held } = r
    held.shown = { step: step.id, state: "walking" }
    onChange()
    const to = await go(r, step.screen, approved)
    if (run !== r) return
    const url = deps.page()?.state().url ?? ""
    held.shown = { step: step.id, state: to.state, ...(to.state === "lost" ? { say: to.say } : {}), ...(to.state === "stopped" ? { next: to.next } : {}) }
    if (to.state === "stopped") held.stop = { screen: sameScreen(step.screen), at: to.at, url, documents }
    onChange()
    // (Stopped, the page is still at the step before: the reviewer can take it with Use this page.)
    if (to.state === "there") await takePicture(r, step, to.look)
    finish(r)
  }

  /** The reviewer is writing a note or has edits on the page: it is not taken from under them.
   *  (A page that loads has neither, and would be waited for.) */
  const midNote = async (p: Page) => !p.state().loading && (await p.busy())
  function needPage() {
    const p = deps.page()
    const origin = siteOrigin()
    if (!p || !origin) throw new Error("Open the site first: the steps open in it.")
    return { p, origin }
  }

  async function showStep(id: string, press: boolean) {
    const { place, held, step } = needStep(id)
    const waits = held.shown?.step === step.id && held.shown.state === "stopped"
    if (press && !waits) throw new Error("No click waits for you at that step.")
    if (!step.screen) {
      stop()
      held.shown = { step: step.id, state: "still" }
      return onChange()
    }
    const { p, origin } = needPage()
    const at = held.stop
    const r = begin(place, held, origin)
    if (press) r.home = true
    const movedOn = () => press && (!at || at.screen !== sameScreen(step.screen) || at.url !== p.state().url || at.documents !== documents || p.state().loading || originOf(at.url) !== origin)
    const refuse = () => {
      finish(r)
      held.shown = { step: step.id, state: "lost", say: "The page has moved on since. Open the step again." }
      onChange()
    }
    if (movedOn()) return refuse()
    const was = held.shown
    held.shown = { step: step.id, state: "walking" }
    onChange()
    const busy = await midNote(p)
    if (run !== r) return
    if (busy) {
      finish(r)
      if (was) held.shown = was
      else delete held.shown
      if (press) held.stop = at
      onChange()
      throw new Error(MID_NOTE)
    }
    // (Again: it may have while it was asked whether a note is open on it.)
    if (movedOn()) return refuse()
    deps.preview()
    void show(r, step as FlowStep & { screen: FlowScreen }, press ? at!.at : undefined)
  }

  // ── the steps' pictures ─────────────────────────────────────────────────────────────────────────

  /** Pictures the page as the step's, while it is where it is now and `r` goes on. False when it
   *  could not be: a picture is never worth an error by itself. */
  function takePicture(r: Run, step: FlowStep, look: FlowPicture["look"]): Promise<boolean> {
    const { place, held } = r
    const p = deps.page()
    const url = p?.state().url
    const here = () => run === r && deps.page() === p && p?.state().url === url && !deps.boardOpen()
    /** The step is still on the map, with the screen that is pictured. */
    const its = () => place.held === held && sameScreen(stepOf(held.flow, step.id)?.screen) === sameScreen(step.screen) && !!stepOf(held.flow, step.id)
    return deps.serial(async () => {
      if (!p || !here() || place.locked) return false
      const frames = p.holdFrames()
      try {
        const got = await captureNow(p, deps.frame)
        if (!got || !here()) return false
        const size = got.frame.getSize()
        const picture: FlowPicture = { width: got.width, height: Math.round((got.width * size.height) / size.width), ...(look ? { look } : {}), taken: Date.now() }
        const jpeg = Buffer.from((await turnJpeg(got.frame)).slice(JPEG.length), "base64")
        const kept = await queue.run(place.dir, async () => {
          if (!its()) return false
          await write(path.join(place.dir, pictureFile(step.id)), jpeg)
          // (Gone while it was written: the save that follows removes the file.)
          return its() && !!held.pictures.set(step.id, picture)
        })
        // (One of several: they are saved together, once they are all taken or the run is stopped.)
        if (run !== r || !held.picturing) save(place)
        if (kept) onChange()
        return kept
      } catch (err) {
        log("warn", "no picture of a flow's step", say(err))
        return false
      } finally {
        frames()
      }
    })
  }

  async function takePictures() {
    const { place, held } = needMap()
    const wants = (s: FlowStep | undefined): s is FlowStep & { screen: FlowScreen } => !!s?.screen && !held.pictures.has(s.id) && stopsAt(s.screen) < 0
    const todo = held.flow.steps.filter(wants).map((s) => s.id)
    if (!todo.length) return
    const { p, origin } = needPage()
    if (await midNote(p)) throw new Error(MID_NOTE)
    if (place.held !== held || current() !== place || deps.page() !== p) return
    const r = begin(place, held, origin)
    const from = p.state().url
    held.picturing = { done: 0, total: todo.length }
    onChange()
    deps.preview()
    void (async () => {
      for (const [i, id] of todo.entries()) {
        // (The map may have changed since.)
        const step = stepOf(held.flow, id)
        if (wants(step)) {
          const to = await go(r, step.screen)
          if (run !== r) return
          if (to.state === "there") await takePicture(r, step, to.look)
          if (run !== r) return
        }
        held.picturing = { done: i + 1, total: todo.length }
        onChange()
      }
      delete held.picturing
      save(place)
      const shown = held.shown && held.shown.state !== "still" ? stepOf(held.flow, held.shown.step) : undefined
      if (shown?.screen) return show(r, shown as FlowStep & { screen: FlowScreen })
      finish(r)
      if (from) p.load(from)
      onChange()
    })()
  }

  async function usePage(id: string) {
    const { place, held, step } = needStep(id)
    const p = deps.page()
    const origin = originOf(p?.state().url ?? "")
    if (!p || !origin || p.state().error) throw new Error("Open the page that is the step first.")
    const { url } = p.state()
    if (await midNote(p)) throw new Error(MID_NOTE)
    if (place.held !== held || current() !== place || deps.page() !== p || p.state().url !== url) throw new Error("The page changed meanwhile. Try again.")
    const { stop: waits } = held
    const r = begin(place, held, origin)
    r.home = true
    onChange()
    const look = step.screen?.look ? await walk(r, { origin, clicks: [], look: step.screen.look }).then((w) => w.look, () => undefined) : undefined
    if (run !== r) return
    const taken = await takePicture(r, step, look)
    if (run !== r) return
    finish(r)
    // (Their word that this is the step: there is no click to approve any more. Without the
    // picture all is as it was.)
    if (!taken) held.stop = waits
    else if (held.shown?.step === step.id) (held.shown = { step: step.id, state: "there" }), onChange()
    if (!taken) throw new Error("The page could not be pictured. Try again once it has loaded.")
  }

  /** One step back or forward: the map goes from one pile to the other. */
  function step(from: "before" | "after", to: "before" | "after") {
    const { place, held } = needMap()
    if (held.work) throw new Error(AT_WORK)
    const next = held[from].pop()
    if (!next) return
    held[to].push({ flow: held.flow, base: held.base })
    delete held.error
    put(held, next.flow, next.base)
    save(place)
    onChange()
  }

  return {
    state() {
      const held = current()?.held
      if (!held) return undefined
      const { id, open, ask, flow, work, error, changes, before, after, built, pictures, shown, picturing } = held
      return {
        id,
        open,
        ask,
        ...(flow ? { flow } : {}),
        ...(work ? { work: work.kind } : {}),
        ...(error ? { error } : {}),
        changes,
        undo: before.length > 0,
        redo: after.length > 0,
        ...(built ? { built } : {}),
        pictures: Object.fromEntries(pictures),
        ...(shown ? { shown } : {}),
        ...(picturing ? { picturing } : {}),
      }
    },

    async start(words) {
      const place = need()
      const was = place.held
      const ask = words.trim()
      if (!ask) {
        if (!was?.flow && !was?.work) return { say: HOW }
        was.open = true
        return onChange()
      }
      if (was?.work) throw new Error(AT_WORK)
      // One yes for one question, as with /undo: the same words again, and the map as it was then.
      const yes = asked
      asked = undefined
      if (was?.flow && was.edits.length && !(yes?.flow === was.flow && yes.ask === ask)) {
        asked = { flow: was.flow, ask }
        return { say: `“${was.flow.title}” has edits of yours that are not built, and the new map takes its place. Press Enter to draw the new one.`, draft: `/flow ${ask}` }
      }
      const to = await conversation(place)
      if (place.held?.work) throw new Error(AT_WORK)
      stop()
      const held = (place.held = { ...fresh(ask), open: true })
      try {
        await tell(held, "mapping", to, mapPrompt(ask), ask)
      } catch (err) {
        // The agent never heard of it: the map there was is still the map.
        if (place.held === held) (place.held = was), save(place), onChange()
        throw err
      }
      save(place)
    },

    open(open) {
      const held = current()?.held
      if (held && !open) delete held.built
      if (!held) {
        if (open) throw new Error(NO_MAP)
        return
      }
      held.open = open
      if (!open) stop()
      onChange()
    },

    async send(text) {
      const { place, held } = needMap()
      const words = text.trim()
      if (!words) return
      if (held.work) throw new Error(AT_WORK)
      const to = await conversation(place, held)
      // (As it is now, the edits made meanwhile included.)
      await tell(held, "mapping", to, changePrompt(words, held.flow, held.edits), words)
    },

    async build() {
      const { place, held } = needMap()
      if (held.work) throw new Error(AT_WORK)
      if (!held.changes.length) throw new Error("There is nothing to build: the map shows the app as it is.")
      const to = await conversation(place, held)
      if (!held.changes.length) throw new Error("There is nothing to build any more.")
      await tell(held, "building", to, buildPrompt(held.flow, held.changes), `Build: ${held.flow.title}`)
    },

    edit(edit) {
      const { place, held } = needMap()
      if (held.work && edit?.op !== "move" && edit?.op !== "tidy") throw new Error(AT_WORK)
      const next = editFlow(held.flow, edit)
      if (next === held.flow) return
      remember(held)
      held.after = []
      put(held, next)
      save(place)
      onChange()
    },

    undo: () => step("before", "after"),
    redo: () => step("after", "before"),

    async halt() {
      const held = current()?.held
      if (held?.work) await halt(held, held.work)
    },

    drop() {
      const place = current()
      if (!place?.held) return
      if (run?.place === place) stop()
      place.held = undefined
      save(place)
      onChange()
    },

    showStep,
    takePictures,
    usePage,

    async picture(id) {
      const place = current()
      const held = place?.held
      const picture = typeof id === "string" ? held?.pictures.get(id) : undefined
      if (!place || !held || !picture) return null
      const read = () => fs.promises.readFile(path.join(place.dir, pictureFile(id))).catch(() => undefined)
      // (At once, and beside the others: a file is there whole or not at all. One that is not may be
      // on its way, so it is looked for again after what is being written.)
      const bytes = (await read()) ?? (await queue.run(place.dir, read))
      if (bytes) return `${JPEG}${bytes.toString("base64")}`
      // Its file is gone: it has no picture then, and can have one again.
      if (place.held === held && held.pictures.get(id) === picture && held.pictures.delete(id)) onChange()
      return null
    },

    command,
    event,
    agentGone() {
      for (const { held } of places.values()) if (held) end(held, "gone")
    },
    moved,
    pageChanged,
    document: () => void documents++,
    dispose() {
      stop()
      return queue.idle()
    },
  }
}
