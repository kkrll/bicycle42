// The ACP backend: an agent on this computer that speaks the Agent Client Protocol (Claude Code
// through its adapter, Codex, `agy acp`, `opencode acp`, …), run by the app as a child process
// and spoken to as JSON-RPC over its stdin and stdout. The only file that knows ACP.
//
//   process    one agent process for all of its conversations: started on the first call,
//              started again (with a growing pause) when it dies, ended with everything it
//              started when the app stops listening (quit, or another agent)
//   model      each conversation the app has opened in this process is kept here as ChatItems,
//              built by one path (`apply`) from live session/update notifications and from the
//              replay session/load sends, so a re-read gives the same items with the same ids
//              and part keys and never duplicates anything
//   queue      ACP takes one prompt at a time per conversation; the rest wait here, with inbox
//              and run events (queued, working, cancelled; started, ended) the notes move by
//   ledger     what ACP does not keep and the app needs (a file per agent in `stateDir`): the id
//              the app gave each message it sent (ACP lets a client choose none, and the replay
//              names messages its own way), how each turn ended, the folders and names of the
//              conversations, and the messages that were under way when the process ended
//   local      folders, files for `@`, the branch and its changes: read here, since the agent
//              runs on this computer too
//
// What ACP has no way to ask for (a summary without the agent's own /compact, archiving, forking
// where the agent has none): `can` says so, and those calls throw a sentence for the person.
// Undo and a turn's diff are the app's own (snapshots.ts), and so is the list of conversations'
// pins; a dev server the agent starts lives as long as its process.
//
// Agent payloads are untrusted: what is read beyond the SDK's own checks goes through rec/str/num/list.
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Readable, Writable } from "node:stream"
import { client, ndJsonStream, type ClientContext, type Stream } from "@agentclientprotocol/sdk/unstable"
import { thisMachine, type Machine } from "./machine"
import { clip, defined, endMarker, list, num, rec, str, userItem, type Raw } from "./chat-items"
import { unifiedPatch } from "./patch"
import { opsOf } from "./ops"
import { git } from "./vcs"
import { addKeyCommand, isOpenCode, NO_PICTURES, openCodeFacts, PICTURE_UNREAD, type ModelFacts } from "./model-facts"
import { modelLabel, modelTags, modelWords, plainName } from "../shared/models"
import type { NamePicture } from "./pictures"
import type {
  AgentInfo,
  Answer,
  Backend,
  BackendCan,
  BackendEvent,
  ChatAssistant,
  ChatEvent,
  ChatItem,
  ChatPart,
  ChatUser,
  ContextUse,
  DirEntry,
  FileChange,
  Mention,
  MentionOption,
  ModelInfo,
  ModelRef,
  PermissionAsk,
  PromptFile,
  Question,
  QuestionField,
  Refused,
  SessionSummary,
  SlashCommand,
  ToolStatus,
} from "../shared/types"

type Log = (level: "info" | "warn" | "error", msg: string, data?: unknown) => void

/** The ACP client: a Backend, plus what the controller asks of its backend beyond the contract. */
export type Acp = Backend & {
  mentionAgents(): Promise<MentionOption[]>
  /** Messages of this conversation that were with the agent, or waiting for it, when its process
   *  ended (the app quit, or the agent died) and will never finish. Each is said once. */
  lost(session: string): string[]
}

/** How the agent is reached. The app starts a process; the tests hand over a stream. */
export type Transport = {
  stream: Stream
  /** Resolves with why it ended, once it has. */
  exited: Promise<string>
  /** Ends it, and whatever it started; a promise resolves once they are gone. */
  kill(): void | Promise<void>
  /** Some of what it said was lost on its way (machine.Child.onGap). */
  onGap?(listener: () => void): void
}

export type AcpOptions = {
  /** Code Mode: the MCP servers a conversation in a folder is given, started on `machine`. */
  variants?: Pick<ReturnType<typeof import("./variant-bridge").variantBridge>, "forProject" | "close">
  /** Names the ledger's file: one per agent. */
  id: string
  /** What the person calls it: "Claude Code". */
  name: string
  /** The app's own version: told to the agent as the app it speaks to (app.getVersion(), from
   *  the shell around this). */
  version?: string
  /** How it is signed in to, in a terminal on its computer ("codex login"): said with an error
   *  that is a sign-in's, so the window can say what to do (a known agent's). */
  signIn?: string
  /** The mode every conversation is put in each time the agent opens it, when it offers it
   *  (agents.ts: `mode`). */
  mode?: string
  /** Sent as `_meta` each time a conversation is opened (agents.ts: `sessionMeta`). */
  sessionMeta?: Record<string, unknown>
  /** The program and its arguments. */
  command: string[]
  /** The folder the ledger is kept in. Without one it is kept in memory only. */
  stateDir?: string
  log?: Log
  pictures?: NamePicture
  /** The computer the agent runs on, and its folders are: this one unless said. */
  machine?: Machine
  /** For tests: instead of starting `command`. */
  connect?: () => Transport | Promise<Transport>
  /** Waited for after a message's turn is announced (the `run` and `inbox` events) and before
   *  the message goes to the agent: the controller's snapshot of the folder (core.ts, the app's
   *  own file history), so what the agent changes is never in the turn's "before". At most
   *  `timing.beforeTurn`; a failure does not hold the message. */
  beforeTurn?: (session: string) => Promise<unknown> | undefined
  /** Called right before a message goes to the agent without `beforeTurn` having finished (it
   *  took longer than `timing.beforeTurn`, or failed): what the agent changes in that turn may
   *  be in its "before". */
  turnUntrusted?: (session: string) => void
  /** What the agent says of its models beyond their names (which take pictures, which are free
   *  or pre-releases), by option value. Without it, OpenCode is asked through its own CLI
   *  (model-facts.ts) and any other agent is not. */
  modelFacts?: () => Promise<ModelFacts | undefined>
}

/** Exported so tests can shorten them. Milliseconds. */
export const timing = {
  /** npx fetches an adapter the first time it is run. */
  start: 180_000,
  /** Any call but a prompt, which takes as long as the agent works. */
  request: 120_000,
  retryMin: 1_000,
  retryMax: 30_000,
  /** A process that lived this long was not crashing at start: the next pause is short again. */
  healthy: 60_000,
  /** The longest a message waits for `beforeTurn` (a first snapshot of a large folder). */
  beforeTurn: 20_000,
  /** After Stop, how long the agent has to end its turn before its process is ended. */
  stopGrace: 10_000,
  /** An agent that dies this many times in a row soon after starting is not started again by
   *  itself: the window offers Retry. */
  crashes: 5,
  save: 300,
  /** How long the model list waits for what the agent says of its models (OpenCode's CLI); it
   *  is read again when that comes later. */
  facts: 4_000,
  /** How long an agent that spoke unasked (no message of ours under way) stays quiet before what
   *  it said is taken as ended. */
  unasked: 2_000,
  /** A conversation loaded in the agent and not used for this long is let go there (`letGoIdle`),
   *  and how often that is looked at. */
  idle: 10 * 60_000,
  idleSweep: 60_000,
  /** While a conversation is loaded: its history has come once nothing more of it has for this
   *  long (the rest of the load is the agent's program starting). */
  replayQuiet: 150,
}

/** What the ledger keeps, at most. */
const SESSIONS_KEPT = 400
const SENT_KEPT = 400
const DETAIL_MAX = 4096
/** At most this many files and folders per search: what one `@` list shows. */
const FIND_LIMIT = 20
const FILES_MAX = 50_000
const FILES_FRESH_MS = 15_000

// ── the ledger ──────────────────────────────────────────────────────────────────────────────────

/** A message the app sent: its id, a hash of its text (to know it again in a replay), when it was
 *  taken, and how its turn ended when that was not plainly ("interrupted", or failed with a
 *  reason) with when. */
type Sent = {
  id: string
  key: string
  time: number
  ended?: number
  end?: "interrupted" | "failed"
  error?: string
  /** The model that answered: the one the agent reported for the turn, else the conversation's
   *  when it began (an option value, or the id the agent reported). */
  model?: string
  /** The message had pictures the model did not see; `by` names that model. */
  unseen?: { by?: string }
  /** It failed because the model's provider refused the agent's key. */
  refused?: Refused
}
type Kept = {
  cwd: string
  title?: string
  /** The title is the person's (renamed): the agent's own does not replace it. */
  named?: true
  /** The background conversation of another: not in the list. */
  parent?: string
  updated: number
  archived?: true
  sent: Sent[]
  /** The messages waiting here to be sent, so a crash of the app does not leave them "queued". */
  queued?: string[]
  lost?: string[]
}
type Ledger = { version: 1; sessions: Record<string, Kept>; options?: unknown[]; modes?: unknown }

const textKey = (text: string) => crypto.createHash("sha1").update(text.trim()).digest("hex").slice(0, 16)

// ── the conversation as the app shows it ────────────────────────────────────────────────────────

type Queued = { id: string; text: string; files: PromptFile[]; mentions: Mention[]; time: number }

/** The turn under way (live), or being replayed: where the agent's output goes. */
type Turn = {
  user: string
  assistant: string
  time: number
  ordinal: { text: number; reasoning: number }
  /** The part text is being appended to, and the agent's id for its message: a new id, or a
   *  tool call in between, starts a new part. */
  open?: { key: string; message?: string }
  /** Replayed: what the ledger says of how it ended, put in once its output has been read. */
  sent?: Sent
  /** The conversation's model (its option value) when the turn began. */
  model?: string
  /** The model the agent said answered (Claude Code: `_claude/model` with its token count). */
  reported?: string
}

type Conv = {
  id: string
  items: ChatItem[]
  /** The process generation it is loaded in; 0 for none. */
  attached: number
  loading?: Promise<void>
  busy: boolean
  /** The message the agent is on, and how its run is going. */
  running?: { id: string; gen: number; cancelled?: true }
  queue: Queued[]
  /** A stop or a failure: what is queued waits until something is sent again. */
  parked: boolean
  turn?: Turn
  /** The message the agent was writing when another was steered into its turn: what more comes of
   *  it (by the agent's id for it) goes on in the reply above the steered message, where a re-read
   *  has it, not in the answer to that message. */
  tail?: { item: string; key: string; kind: "text" | "reasoning"; message: string }
  /** The agent spoke with no message of ours under way: when its words are taken as ended. */
  unasked?: ReturnType<typeof setTimeout>
  /** Tool calls by id, merged as their updates come: the part is built from the whole. */
  tools: Map<string, { item: string; raw: Raw }>
  options: Raw[]
  modes?: Raw
  commands: SlashCommand[]
  context?: ContextUse
  /** Some of the agent's output was lost while its computer could not be reached, during the run
   *  under way: the conversation is read again once that run ends. */
  stale?: true
  /** A model or effort the app is asking for right now: the agent's word of it is not news. */
  asking?: string
  /** During a replay: the user message being read, and where in the ledger the match is. */
  replay?: { cursor: number; group?: { message?: string; text: string; images: { mime: string; data: string }[] }; count: number; at?: number }
  /** When it was last used: read, sent to, or heard from. */
  used: number
  /** Let go in the agent while idle (`letGoIdle`): what is here of it is whole, so it is taken up
   *  again without its history being read again. */
  letGo?: true
  /** The process generation in which the agent started a command that runs on after its turn (a
   *  dev server): the agent's program for this conversation owns it, so it is never let go. */
  keeps?: number
}

type Pending<T> = { session: string; resolve: (value: T) => void }

const TOOL_STATUS: Record<string, ToolStatus> = { pending: "pending", in_progress: "running", completed: "done", failed: "error" }

/** The window's name for a kind of tool (its icon is picked by name, as OpenCode's tools are). */
const TOOL_NAME: Record<string, string> = { edit: "edit", delete: "edit", move: "edit", execute: "shell", read: "read", search: "grep", fetch: "webfetch", think: "think", switch_mode: "mode" }

/** Requests that carry a message to the model, and those that start the agent or a conversation. */
const PROMPTS = new Set(["session/prompt", "_session/steering"])
const STARTS = new Set(["initialize", "authenticate", "session/new", "session/load", "session/resume", "session/options", "session/list"])

const STOPPED_BY: Record<string, string> = {
  max_tokens: "the model reached its limit of words for one answer",
  max_turn_requests: "the agent reached its limit of steps for one message",
  refusal: "the model refused",
}

/** An error the agent sent (JSON-RPC), as a sentence. */
function said(err: unknown): string {
  const e = rec(err)
  const data = rec(e.data)
  const msg = str(data.message) ?? str(data.details) ?? str(e.message) ?? String(err)
  return msg.replace(/\s+/g, " ").trim().slice(0, 300)
}
const code = (err: unknown) => num(rec(err).code)

/** ACP's error for "authentication required", and what agents say when no one is signed in
 *  (not any message with "auth" in it: a path in src/auth/, an author). */
const AUTH_REQUIRED = -32000
const SIGN_IN = /\b(authentication required|auth(entication)? method|not (logged|signed) in|(log|sign) ?in (first|required|again)|please (run \/?login|(log|sign) ?in)|run \/login|login required|invalid api key|api key (is )?(missing|not (set|found))|no api key|unauthori[sz]ed)\b/i
export const needsSignIn = (err: unknown) => code(err) === AUTH_REQUIRED || SIGN_IN.test(said(err))

export { cmdLine } from "./machine"

/** When a file was last written; now when it can't be told. */
function fileTime(file: string): number {
  try {
    return fs.statSync(file).mtimeMs
  } catch {
    return Date.now()
  }
}

/** `file://` URL of an absolute path. */
const fileUri = (abs: string) => "file://" + abs.split("/").map(encodeURIComponent).join("/")

/** The base64 and type of a `data:` URI, as the app's pictures are. */
function dataUri(uri: string): { mime: string; data: string } | undefined {
  const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,(.*)$/is.exec(uri)
  return m ? { mime: m[1]!.toLowerCase(), data: m[2]! } : undefined
}

export function createAcp(opts: AcpOptions): Acp {
  const log: Log = opts.log ?? (() => {})
  const warned = new Set<string>()
  const warn = (msg: string, data?: unknown) => {
    if (warned.has(msg)) return
    warned.add(msg)
    log("warn", msg, data)
  }
  const name = opts.name
  const machine = opts.machine ?? thisMachine()

  // ── the ledger on disk ──────────────────────────────────────────────────────────────────────

  const file = opts.stateDir ? path.join(opts.stateDir, `${opts.id.replace(/[^a-z0-9_-]/gi, "_")}.json`) : undefined
  let ledger: Ledger = { version: 1, sessions: {} }
  if (file) {
    try {
      const read = rec(JSON.parse(fs.readFileSync(file, "utf8")))
      if (read.version === 1 && typeof read.sessions === "object" && read.sessions) ledger = read as unknown as Ledger
    } catch (err) {
      if (rec(err).code !== "ENOENT") warn("The agent's ledger can't be read; starting a new one", String(err))
    }
  }
  /** The app ended without saying so (a crash, a kill): the agent's process went with it, so a
   *  message that was with it (sent, never ended) or waiting here (queued) will never finish.
   *  Each is lost, said once by `lost`, and a turn's end is "failed" for its line in a re-read. */
  function lostAtLoad(at: number) {
    let changed = false
    for (const k of Object.values(ledger.sessions)) {
      if (!k || !Array.isArray(k.sent)) continue
      const ids = k.queued ?? []
      for (const s of k.sent)
        if (!s.ended) {
          Object.assign(s, { ended: Math.max(at, s.time), end: "failed" as const, error: `${name} was stopped` })
          ids.push(s.id)
        }
      if (k.queued) delete k.queued
      if (!ids.length) continue
      k.lost = [...new Set([...(k.lost ?? []), ...ids])]
      changed = true
    }
    if (changed) save()
  }
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  /** In the names of this one's temp files: one that replaces it (a reconnect) counts its writes
   *  from 1 again, in the same process, and must not touch those still in flight here. */
  const runId = crypto.randomUUID().slice(0, 8)
  /** Each write's number: a newer save makes an older one in flight drop its temp file. */
  let saveNo = 0
  /** Asynchronous writes, one after another (as store.ts's writeLater). */
  let saving: Promise<void> = Promise.resolve()
  function pruneLedger() {
    const ids = Object.keys(ledger.sessions)
    if (ids.length > SESSIONS_KEPT)
      for (const id of ids.sort((a, b) => ledger.sessions[a]!.updated - ledger.sessions[b]!.updated).slice(0, ids.length - SESSIONS_KEPT)) delete ledger.sessions[id]
  }
  /** Writes the ledger off the event loop, after any write already under way. */
  function saveLater() {
    if (!file) return
    const n = ++saveNo
    pruneLedger()
    const text = JSON.stringify(ledger)
    const step = async () => {
      // A newer save is queued, or was written at once by save(true): nothing older lands after it.
      if (n !== saveNo) return
      const tmp = `${file}.${process.pid}.${runId}.${n}.tmp`
      try {
        await fs.promises.mkdir(path.dirname(file), { recursive: true })
        await fs.promises.writeFile(tmp, text, { mode: 0o600 })
        if (n !== saveNo) return void (await fs.promises.rm(tmp, { force: true }).catch(() => undefined))
        fs.renameSync(tmp, file)
      } catch (err) {
        warn("The agent's ledger can't be written", String(err))
        await fs.promises.rm(tmp, { force: true }).catch(() => undefined)
      }
    }
    saving = saving.then(step, step)
  }
  function save(now = false) {
    if (!file) return
    clearTimeout(saveTimer)
    saveTimer = undefined
    if (!now) {
      saveTimer = setTimeout(saveLater, timing.save)
      return
    }
    saveNo++
    pruneLedger()
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const tmp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(ledger), { mode: 0o600 })
      fs.renameSync(tmp, file)
    } catch (err) {
      warn("The agent's ledger can't be written", String(err))
    }
  }
  if (file) lostAtLoad(fileTime(file))
  /** Keeps the ids waiting in a conversation's queue with its ledger. */
  function queuedNow(c: Conv) {
    const k = ledger.sessions[c.id]
    if (!k) return
    const ids = c.queue.map((q) => q.id)
    if (ids.join("\n") === (k.queued ?? []).join("\n")) return
    if (ids.length) k.queued = ids
    else delete k.queued
    save()
  }
  const kept = (id: string, cwd?: string): Kept | undefined => {
    let k = ledger.sessions[id]
    if (!k && cwd) k = ledger.sessions[id] = { cwd, updated: Date.now(), sent: [] }
    return k
  }

  // ── events ──────────────────────────────────────────────────────────────────────────────────

  let listener: ((event: BackendEvent) => void) | undefined
  function emit(event: BackendEvent) {
    if (!listener) return
    try {
      listener(event)
    } catch (err) {
      log("error", "The event listener threw", err)
    }
  }
  const chat = (event: ChatEvent) => emit({ type: "chat", event })

  // ── the process ─────────────────────────────────────────────────────────────────────────────

  /** `ended`: resolves with why the process ended, once it has. `ending`: the app ended it, and
   *  why (it would not stop a turn): not a crash, and that is its reason. `why`: once it has
   *  ended, the reason, for a message that was about to go to it. */
  type Proc = { gen: number; agent: ClientContext; init: Raw; transport: Transport; started: number; ended: Promise<string>; ending?: string; keepQueue?: true; why?: string }
  let proc: Proc | undefined
  let starting: Promise<Proc> | undefined
  /** An agent that would not stop is being ended: until it is gone, with what it started, no
   *  message goes to the next one, or two would write in the folder at once. */
  let goingAway: Promise<unknown> | undefined
  let gen = 0
  /** The last lines the agent wrote to stderr: what it says when it fails to start. */
  let stderrTail: string[] = []
  /** What the agent said it can do, from its answer to `initialize`. */
  let caps: Raw = {}
  let steering = false
  let promptCaps: Raw = {}

  async function mcpServers(directory: string) {
    try {
      return await opts.variants?.forProject(directory) ?? []
    } catch (err) {
      warn("Code Mode is unavailable", said(err))
      return []
    }
  }

  async function spawnAgent(): Promise<Transport> {
    const env = await machine.agentEnv()
    const [program, ...args] = opts.command
    if (!program) throw new Error(`No command to start ${name} with.`)
    const exe = (await machine.which(program, env)) ?? program
    const child = machine.spawn(exe, args, { cwd: machine.home, env })
    stderrTail = []
    child.stderr.on("data", (d: Buffer) => {
      for (const line of String(d).split("\n")) if (line.trim()) stderrTail.push(line.trim().slice(0, 300))
      if (stderrTail.length > 20) stderrTail = stderrTail.slice(-20)
    })
    const exited = child.exited.then((e) =>
      e.error ? (e.error.code === "ENOENT" ? `${program} was not found on ${machine.where}` : said(e.error)) : e.signal ? `it was ended (${e.signal})` : `it exited with code ${e.code}`,
    )
    return { stream: ndJsonStream(Writable.toWeb(child.stdin) as WritableStream<Uint8Array>, Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>), exited, kill: () => child.kill(), ...(child.onGap ? { onGap: child.onGap } : {}) }
  }

  /** Some of what the agent said was lost on its way here (its computer could not be reached for
   *  long, and its helper kept only so much): what the conversations loaded in it show is read
   *  again from the agent. A run under way may have lost its end, or a question for the reviewer,
   *  which would leave it working for ever: the agent is asked to stop it, and it fails, saying
   *  why (Retry sends it again); then its conversation is read again too. */
  function gapped(g: number) {
    for (const c of convs.values()) {
      if (c.attached !== g) continue
      if (!c.running) {
        c.attached = 0
        emit({ type: "resync", session: c.id })
        continue
      }
      const id = c.running.id
      c.stale = true
      for (const pending of [...permissionsPending.values()]) if (pending.session === c.id) pending.resolve({ outcome: { outcome: "cancelled" } })
      for (const pending of [...questionsPending.values()]) if (pending.session === c.id) pending.resolve(undefined)
      const p = proc
      if (p?.gen === g) void (p.agent.notify as (m: string, params: unknown) => Promise<void>)("session/cancel", { sessionId: c.id }).catch((err) => warn("Could not cancel", said(err)))
      finish(c, id, { failed: `some of what ${name} said was lost while ${machine.where} could not be reached, so this run was stopped` })
    }
  }

  /** setTimeout, where only the time the agent's computer can be reached counts: one that is away
   *  does not answer, and is not late (this computer is always reached). Returns its cancel. */
  function upTimer(ms: number, fire: () => void): () => void {
    let left = ms
    let since = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let off: (() => void) | undefined
    const arm = () => {
      since = Date.now()
      timer = setTimeout(() => (off?.(), fire()), left)
      timer.unref?.()
    }
    off = machine.onReach?.((r) => {
      if (r.status === "down" && timer) {
        clearTimeout(timer)
        timer = undefined
        left = Math.max(0, left - (Date.now() - since))
      } else if (r.status === "up" && !timer) arm()
    })
    if (machine.reach().status === "up") arm()
    return () => (clearTimeout(timer), off?.())
  }

  /** The agent's process, started if it is not running. One start at a time. */
  function ensure(): Promise<Proc> {
    if (proc) return Promise.resolve(proc)
    starting ??= start().finally(() => (starting = undefined))
    return starting
  }

  async function start(): Promise<Proc> {
    if (closed) throw new Error(`${name} is not in use any more.`)
    let transport: Transport
    try {
      transport = await (opts.connect ?? spawnAgent)()
    } catch (err) {
      throw new Error(`Can't start ${name}: ${said(err)}`)
    }
    const mine = ++gen
    transport.onGap?.(() => gapped(mine))
    const app = client({ name: "bicycle42" })
      .onNotification("session/update", ({ params }) => onUpdate(mine, params.sessionId, rec(params.update)))
      .onRequest("session/request_permission", ({ params, signal }) => askPermission(rec(params), signal) as never)
      .onRequest("elicitation/create", ({ params, signal }) => askQuestion(rec(params), signal) as never)
    const conn = app.connect(transport.stream)
    // Its output closes as it exits: the exit, with its code, is the better reason, if it comes.
    const ended = Promise.race([transport.exited, conn.closed.then(() => Promise.race([transport.exited, new Promise<string>((r) => setTimeout(() => r("it closed its output"), 500).unref())]))])
    const why = (reason: string) => {
      const last = stderrTail.filter((l) => !/^npm (notice|warn)/i.test(l)).at(-1)
      return `${name} stopped: ${reason}${last ? ` (${clip(last, 200)})` : ""}`
    }
    let init: Raw
    let cancelLate: (() => void) | undefined
    try {
      init = rec(
        await Promise.race([
          conn.agent.request("initialize", {
            protocolVersion: 1,
            clientCapabilities: {
              // The agent reads and writes files itself, and runs its own commands: a terminal
              // offered here would not be the one its shell tool uses (see `running`).
              fs: { readTextFile: false, writeTextFile: false },
              terminal: false,
              elicitation: { form: {} },
            },
            clientInfo: { name: "bicycle42", title: "Bicycle42", version: opts.version ?? "0.0.0" },
          }),
          ended.then((r) => Promise.reject(new Error(why(r)))),
          new Promise((_, reject) => (cancelLate = upTimer(timing.start, () => reject(new Error(`${name} did not answer in ${timing.start / 1000} s`))))),
        ]),
      )
    } catch (err) {
      transport.kill()
      conn.close()
      throw new Error(`Can't start ${name}: ${err instanceof Error ? err.message.replace(`${name} stopped: `, "") : said(err)}`)
    } finally {
      cancelLate?.()
    }
    if (closed) {
      transport.kill()
      conn.close()
      throw new Error(`${name} is not in use any more.`)
    }
    const before = JSON.stringify(can())
    caps = rec(init.agentCapabilities)
    promptCaps = rec(caps.promptCapabilities)
    steering = rec(rec(init._meta).steering).supported === true
    const p: Proc = { gen: mine, agent: conn.agent, init, transport, started: Date.now(), ended }
    proc = p
    void ended.then((reason) => died(p, p.ending ?? why(reason)))
    if (JSON.stringify(can()) !== before) emit({ type: "agent" })
    return p
  }

  /** The process ended by itself (or the app ended it). Nothing in flight will finish: the
   *  message under way fails and what waits is cancelled, each with Retry on its note. */
  function died(p: Proc, why: string) {
    if (proc !== p) return
    proc = undefined
    p.why = why
    p.transport.kill()
    for (const [id, pending] of permissionsPending) if (pending.gen === p.gen) (permissionsPending.delete(id), emit({ type: "permission-done", session: pending.session, id }))
    for (const [id, pending] of questionsPending) if (pending.gen === p.gen) (questionsPending.delete(id), emit({ type: "question-done", session: pending.session, id }))
    for (const conv of convs.values()) {
      if (conv.attached !== p.gen && conv.running?.gen !== p.gen) continue
      if (conv.attached === p.gen) conv.attached = 0
      if (conv.running?.gen === p.gen) finish(conv, conv.running.id, { failed: why })
      if (conv.queue.length && !p.keepQueue) {
        for (const q of conv.queue.splice(0)) {
          emit({ type: "inbox", session: conv.id, id: q.id, status: "cancelled" })
          drop(conv, q.id)
        }
        queuedNow(conv)
      }
      if (conv.busy) setBusy(conv, false)
    }
    if (closed) return
    log("warn", why)
    // Ended by the app (a turn that would not stop) or after a good while: not a crash at start.
    if (p.ending || Date.now() - p.started > timing.healthy) {
      crashes = 0
      retryDelay = timing.retryMin
    } else crashes++
    if (crashes >= timing.crashes) {
      log("warn", `${why}. It stopped ${crashes} times in a row just after it started, so it is not started again by itself.`)
      // No `retry`: the window says so, with the reason and its Retry.
      return emit({ type: "connection", state: { status: "offline", url: url(), error: `${name} keeps stopping at start: ${why.replace(`${name} stopped: `, "")}.`, ...signedOut(why) } })
    }
    emit({ type: "connection", state: { status: "offline", url: url(), error: why, ...(listener ? { retry: true as const } : {}), ...signedOut(why) } })
    if (listener) restartLater()
  }

  let closed = false
  /** The pause before the next start: doubled by each start that fails or dies young. */
  let retryDelay = timing.retryMin
  /** Deaths in a row of a process that had only just started. */
  let crashes = 0
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  function restartLater() {
    clearTimeout(retryTimer)
    const wait = retryDelay
    retryDelay = Math.min(retryDelay * 2, timing.retryMax)
    retryTimer = setTimeout(async () => {
      if (!listener || closed) return
      try {
        await ensure()
        emit({ type: "connection", state: { status: "online", url: url(), version: version() } })
        // What was on screen was read from the process that ended.
        emit({ type: "resync" })
      } catch (err) {
        emit({ type: "connection", state: { status: "offline", url: url(), error: err instanceof Error ? err.message : said(err), retry: true, ...signedOut(err) } })
        restartLater()
      }
    }, wait)
  }

  const url = () => `acp://${opts.id}`
  /** The offline state's `signIn` when what stopped the agent is a sign-in it wants: in a field,
   *  so the window need not read the agent's own words ("Please run /login"). */
  const signedOut = (err: unknown) => (needsSignIn(err) ? { signIn: opts.signIn ? { command: opts.signIn } : {} } : {})
  const version = () => str(rec(proc?.init.agentInfo).version) ?? "?"
  const sessionCaps = () => rec(caps.sessionCapabilities)
  const has = (cap: string) => sessionCaps()[cap] !== undefined && sessionCaps()[cap] !== null

  /** A request to the agent, read through rec(): a wrong field is skipped, not believed. Rejects
   *  with the agent's own message. */
  async function call(method: string, params: unknown, ms: number | undefined = timing.request): Promise<Raw> {
    const p = await ensure()
    const req = (p.agent.request as (m: string, params: unknown) => Promise<unknown>)(method, params)
    // Only the time its computer can be reached counts: a request in flight when the connection
    // drops is answered once it is back.
    let cancel: (() => void) | undefined
    try {
      return rec(ms ? await Promise.race([req, new Promise((_, reject) => (cancel = upTimer(ms, () => reject(new Error(`${name} did not answer in ${ms / 1000} s`)))))]) : await req)
    } catch (err) {
      const refused = needsSignIn(err) ? providerRefused(method, params, err) : undefined
      if (refused) {
        log("warn", `${refused.provider} refused ${name}'s key`, said(err))
        throw Object.assign(new Error(refusedLine(refused)), { code: code(err), refused })
      }
      if (needsSignIn(err))
        throw Object.assign(new Error(`${name} needs you to sign in first: run it once in a terminal and log in. (${said(err)})`), { code: code(err) })
      if (PROMPTS.has(method) && NO_PICTURES.test(said(err))) {
        const c = convs.get(str(rec(params).sessionId) ?? "")
        const model = modelName(currentModel(c), c) ?? "This model"
        throw Object.assign(new Error(`${model} can't take pictures, and ${name} would not send the message with them. Choose a model that sees pictures, or send it without. (${said(err)})`), { code: code(err) })
      }
      throw Object.assign(new Error(said(err)), { code: code(err) })
    } finally {
      cancel?.()
    }
  }

  /** A sign-in error is the model's provider refusing the agent's key, not the agent wanting a
   *  sign-in of its own, when it comes once the agent took the conversation (a prompt, a change
   *  of model) and either names a provider or comes from an agent whose models are several
   *  providers' (OpenCode: "provider authentication required", with OpenCode signed in). At
   *  start (initialize, a new or loaded conversation) it is the agent's own sign-in. */
  function providerRefused(method: string, params: unknown, err: unknown): Refused | undefined {
    if (STARTS.has(method)) return undefined
    if (!/\bprovider\b/i.test(said(err)) && !(PROMPTS.has(method) && providers() > 1)) return undefined
    const c = convs.get(str(rec(params).sessionId) ?? "")
    const value = method === "session/set_config_option" ? str(rec(params).value) : currentModel(c)
    return defined({
      model: modelName(value, c, true) ?? "this model",
      provider: value ? modelRef(value).providerID : "its provider",
      agent: name,
      fix: proc ? addKeyCommand(proc.init, opts.command) : undefined,
    })
  }
  const refusedLine = (r: Refused) =>
    `${r.provider} refused the key ${name} has for it, so ${r.model} could not answer. ${name} itself is signed in. Choose another model${r.fix ? `, or add a key in a terminal: ${r.fix}` : ""}.`

  // ── conversations ───────────────────────────────────────────────────────────────────────────

  const convs = new Map<string, Conv>()
  const blank = (id: string): Conv => ({ id, items: [], attached: 0, busy: false, queue: [], parked: false, tools: new Map(), options: [], commands: [], used: Date.now() })
  function conv(id: string): Conv {
    let c = convs.get(id)
    if (!c) convs.set(id, (c = blank(id)))
    return c
  }

  /** The options the agent offers this conversation, else the last ones seen anywhere. */
  const optionsOf = (c?: Conv): Raw[] => (c?.options.length ? c.options : list(ledger.options).map(rec))
  const optionOf = (c: Conv | undefined, category: string) => optionsOf(c).find((o) => o.category === category && o.type === "select")
  const choices = (o: Raw | undefined) => list(o?.options).flatMap((raw) => {
    // A select's options may come in groups.
    const r = rec(raw)
    return Array.isArray(r.options) ? list(r.options).map(rec) : [r]
  })

  /** ModelRef of an option's value: what is before a "/" (OpenCode's "provider/model") is the
   *  provider the window groups by; without one, the agent is. */
  function modelRef(value: string, variant?: string): ModelRef {
    const cut = value.indexOf("/")
    return defined({ providerID: cut > 0 ? value.slice(0, cut) : name, id: value, variant: variant && variant !== "default" ? variant : undefined })
  }

  /** The agent's models as the window lists them: each by its name without its provider (and
   *  without "Free" when its label says so), whether it sees pictures, its labels. */
  function modelList(c?: Conv): ModelInfo[] {
    const effort = optionOf(c, "thought_level")
    const variants = choices(effort).flatMap((o) => (str(o.value) && o.value !== "default" ? [str(o.value)!] : []))
    const all = choices(optionOf(c, "model"))
    /** An option's name without the provider before it ("fake/Alpha" under "fake"). */
    const shown = (o: Raw) => {
      const value = str(o.value) ?? ""
      const label = str(o.name) ?? value
      const provider = modelRef(value).providerID
      return label.startsWith(`${provider}/`) ? label.slice(provider.length + 1) : label
    }
    const names = new Map(all.flatMap((o) => (str(o.name) ? [[str(o.name)!, shown(o)] as const] : [])))
    return all.flatMap((o): ModelInfo[] => {
      const value = str(o.value)
      if (!value) return []
      let label = shown(o)
      // The agent's default says which model it is in its description (Claude Code's adapter:
      // "Default (recommended)", "Opus 5.5"): the reviewer sees the model that works.
      const isName = str(o.description)?.trim() ?? ""
      const is = names.get(isName)
      const isDefault = value === "default" || /^default\b/i.test(label)
      if (is && isDefault) label = `Default · ${is}`
      // What is known of it is known of the model a default stands for, too.
      const same = isDefault && is ? all.find((x) => str(x.name) === isName) : undefined
      const fact = facts?.get(value) ?? (same ? facts?.get(str(same.value) ?? "") : undefined)
      const tags = modelTags(label, value, fact?.tags)
      return [
        defined({
          providerID: modelRef(value).providerID,
          id: value,
          name: plainName(label, tags),
          // An agent that takes no pictures sends none; one that does may still have models that
          // see none (OpenCode says which).
          images: promptCaps.image === true && fact?.images !== false,
          variants,
          tags: tags.length ? tags : undefined,
        }),
      ]
    })
  }

  /** How many providers the agent's models are of, where it names them ("moonshotai/Kimi K3"). */
  function providers(): number {
    const seen = new Set<string>()
    for (const o of choices(optionOf(undefined, "model"))) {
      const value = str(o.value) ?? ""
      const p = modelRef(value).providerID
      if (value.includes("/") && str(o.name)?.startsWith(`${p}/`)) seen.add(p)
    }
    return seen.size
  }

  /** The conversation's model, as its option value: what the agent last said it is. */
  const currentModel = (c?: Conv) => (c?.options.length ? str(optionOf(c, "model")?.currentValue) : undefined)

  /** A model as the window names it, from its option value or from an id the agent reported for
   *  a turn ("claude-opus-5-5" is the list's "Opus 5.5"): its name, with its provider when
   *  another provider has a model of that name. The id's last part when the list lacks it. */
  function modelName(value: string | undefined, c?: Conv, plain = false): string | undefined {
    if (!value) return undefined
    const all = modelList(c)
    const words = modelWords(value)
    const hit = all.find((m) => m.id === value) ?? all.find((m) => !/^default\b/i.test(m.name) && modelWords(m.name) === words) ?? all.find((m) => !/^default\b/i.test(m.name) && modelWords(m.id) === words)
    if (!hit) return value.split("/").pop() || value
    const l = modelLabel(hit, all)
    return l.provider && !plain ? `${l.name} · ${l.provider}` : l.name
  }

  // What the agent says of its models beyond their names: asked once per list it offers.
  let facts: ModelFacts | undefined
  let factsFor = ""
  let factsLoading: Promise<void> = Promise.resolve()
  function loadFacts(): Promise<void> {
    const p = proc
    if (!p || !(opts.modelFacts || isOpenCode(p.init, opts.command))) return Promise.resolve()
    const key = offer()
    if (factsFor === key) return factsLoading
    factsFor = key
    const ask = opts.modelFacts ?? (() => openCodeFacts(machine, opts.command[0]!))
    factsLoading = ask().then(
      (got) => {
        if (!got || factsFor !== key) return
        const before = JSON.stringify([...(facts ?? [])])
        facts = got
        if (JSON.stringify([...got]) !== before) emit({ type: "agent" })
      },
      (err) => warn(`Could not read what ${name} says of its models`, said(err)),
    )
    return factsLoading
  }

  function modeOf(c: Conv): string | undefined {
    return str(optionOf(c, "mode")?.currentValue) ?? str(rec(c.modes).currentModeId)
  }

  function summary(c: Conv): SessionSummary {
    const k = ledger.sessions[c.id]
    const model = str(optionOf(c, "model")?.currentValue)
    return defined({
      id: c.id,
      directory: k?.cwd ?? "",
      parent: k?.parent,
      title: k?.title ?? "",
      updated: k?.updated ?? 0,
      busy: c.busy,
      model: model && c.options.length ? modelRef(model, str(optionOf(c, "thought_level")?.currentValue)) : undefined,
      agent: c.options.length || c.modes ? modeOf(c) : undefined,
      archived: k?.archived,
    })
  }
  const told = (c: Conv) => emit({ type: "session", session: summary(c) })

  function setBusy(c: Conv, busy: boolean) {
    if (c.busy === busy) return
    c.busy = busy
    told(c)
  }

  // Items. Each change goes into the model and, live, out as the ChatEvent that says it.

  const copy = <T>(v: T): T => structuredClone(v)
  function upsert(c: Conv, item: ChatItem, live: boolean) {
    const at = c.items.findIndex((i) => i.id === item.id)
    c.items[at < 0 ? c.items.length : at] = item
    if (live) chat({ type: "item", session: c.id, item: copy(item) })
  }
  function drop(c: Conv, id: string) {
    const at = c.items.findIndex((i) => i.id === id)
    if (at < 0) return
    c.items.splice(at, 1)
    chat({ type: "remove", session: c.id, item: id })
  }

  /** The assistant item of the turn under way, made when the agent first says something. */
  function assistant(c: Conv, live: boolean): ChatAssistant {
    c.turn ??= { user: "", assistant: `a_${c.id}_${c.replay ? c.replay.count : c.items.length}`, time: Date.now(), ordinal: { text: 0, reasoning: 0 } }
    const found = c.items.find((i) => i.id === c.turn!.assistant)
    if (found?.kind === "assistant") return found
    const item: ChatAssistant = { kind: "assistant", id: c.turn.assistant, time: c.turn.time, parts: [], done: !live }
    upsert(c, item, live)
    return item
  }

  function text(c: Conv, kind: "text" | "reasoning", content: unknown, message: string | undefined, live: boolean) {
    const block = rec(content)
    const t = block.type === "text" ? (str(block.text) ?? "") : block.type === "resource_link" ? `[${str(block.name) ?? "link"}](${str(block.uri) ?? ""})` : ""
    if (!t) return
    const tail = c.tail
    if (tail) {
      const above = tail.message === message && tail.kind === kind ? c.items.find((i) => i.id === tail.item) : undefined
      const at = above?.kind === "assistant" ? above.parts.findIndex((p) => p.key === tail.key) : -1
      const part = above?.kind === "assistant" ? above.parts[at] : undefined
      if (above?.kind === "assistant" && part && part.kind === kind) {
        above.parts[at] = { kind, key: part.key, text: part.text + t }
        if (live) chat({ type: "delta", session: c.id, item: above.id, key: part.key, text: t })
        return
      }
      c.tail = undefined
    }
    const item = assistant(c, live)
    const turn = c.turn!
    const last = item.parts.at(-1)
    if (last && last.kind === kind && turn.open?.key === last.key && (message === undefined || turn.open.message === undefined || turn.open.message === message)) {
      // A new object: the one before was handed out.
      item.parts[item.parts.length - 1] = { kind, key: last.key, text: last.text + t }
      turn.open.message ??= message
      if (live) chat({ type: "delta", session: c.id, item: item.id, key: last.key, text: t })
      return
    }
    const part: ChatPart = { kind, key: `${kind}:${turn.ordinal[kind]++}`, text: t }
    item.parts.push(part)
    turn.open = { key: part.key, message }
    if (live) chat({ type: "part", session: c.id, item: item.id, part: { ...part } })
  }

  function putPart(c: Conv, itemId: string, part: ChatPart, live: boolean) {
    const item = c.items.find((i) => i.id === itemId)
    if (item?.kind !== "assistant") return
    const at = item.parts.findIndex((p) => p.key === part.key)
    item.parts[at < 0 ? item.parts.length : at] = part
    if (live) chat({ type: "part", session: c.id, item: itemId, part: { ...part } })
  }

  function tool(c: Conv, update: Raw, live: boolean) {
    const id = str(update.toolCallId)
    if (!id) return
    let known = c.tools.get(id)
    if (!known) {
      const item = assistant(c, live)
      c.turn!.open = undefined
      c.tools.set(id, (known = { item: item.id, raw: {} }))
    }
    // An update replaces the fields it has; the rest stay as they were.
    for (const [k, v] of Object.entries(update)) if (v !== undefined && v !== null && k !== "sessionUpdate") known.raw[k] = v
    putPart(c, known.item, toolPart(id, known.raw, ledger.sessions[c.id]?.cwd), live)
  }

  function plan(c: Conv, update: Raw, live: boolean) {
    const entries = list(update.entries).map(rec)
    const item = assistant(c, live)
    c.turn!.open = undefined
    const mark: Record<string, string> = { completed: "[x]", in_progress: "[~]" }
    putPart(
      c,
      item.id,
      defined({
        kind: "tool",
        key: "plan",
        name: "todo",
        status: entries.every((e) => e.status === "completed") ? "done" : "running",
        title: `plan: ${entries.length} step${entries.length === 1 ? "" : "s"}`,
        detail: entries.map((e) => `${mark[str(e.status) ?? ""] ?? "[ ]"} ${str(e.content) ?? ""}`).join("\n") || undefined,
      }) as ChatPart,
      live,
    )
  }

  /** A replayed user message is read to its end (the agent says something else, or the replay
   *  ends) before it becomes an item: its id is found by its whole text. */
  function endGroup(c: Conv) {
    const r = c.replay
    const g = r?.group
    if (!r || !g) return
    r.group = undefined
    const k = ledger.sessions[c.id]
    const key = textKey(g.text)
    let sent: Sent | undefined
    const sents = k?.sent ?? []
    for (let i = r.cursor; i < sents.length; i++)
      if (sents[i]!.key === key) {
        sent = sents[i]
        r.cursor = i + 1
        break
      }
    // Claude Code writes this into the conversation as the user's when a turn is stopped; the
    // chat has its own "Stopped" line for that, from the ledger.
    if (!sent && /^\[Request interrupted by user[^\]\n]*\]$/.test(g.text.trim())) return
    endTurn(c)
    const before = c.items.at(-1)?.time ?? 0
    // A message the app did not send (typed into the agent elsewhere) gets an id of its own place.
    const id = sent?.id ?? `u_${c.id}_${g.message ?? r.count}`
    const time = sent?.time ?? before
    r.count++
    const item = user(c.id, id, time, g.text, g.images, false)
    upsert(c, sent?.unseen && item.images.length ? { ...item, unseen: { ...sent.unseen } } : item, false)
    c.turn = defined({ user: id, assistant: `a_${id}`, time, ordinal: { text: 0, reasoning: 0 }, sent })
  }

  /** A replayed turn has been read to its end: what the agent does not keep goes in as it was
   *  live, when it ended and the line its run ended with. */
  function endTurn(c: Conv) {
    const t = c.turn
    if (!t?.sent) return
    const item = c.items.find((i) => i.id === t.assistant)
    if (item?.kind === "assistant" && t.sent.ended) item.ended = t.sent.ended
    const answered = t.reported ?? t.sent.model
    if (item?.kind === "assistant" && answered) item.model = modelName(answered, c)
    noticeUnread(c, t, false)
    endLine(c, t.user, t.sent, false)
    t.sent = undefined
  }

  function user(session: string, id: string, time: number, t: string, images: { mime: string; data: string }[], pending: boolean): ChatUser {
    const named = opts.pictures && ((file: number, mime: string, data?: string) => opts.pictures!({ session, message: id, file }, mime, data))
    return userItem(id, time, { text: t, files: images.map((im, i) => ({ mime: im.mime, data: im.data, name: `image-${i + 1}` })) }, pending, named)
  }

  /** One session/update, live or replayed. */
  function apply(c: Conv, u: Raw, live: boolean) {
    const kind = str(u.sessionUpdate)
    if (kind !== "user_message_chunk") endGroup(c)
    switch (kind) {
      case "user_message_chunk": {
        // Live, the app made the item when it sent the message; only a replay reads them.
        const r = c.replay
        if (!r) return
        const content = rec(u.content)
        const message = str(u.messageId)
        if (r.group && message && r.group.message && message !== r.group.message) endGroup(c)
        r.group ??= { message, text: "", images: [] }
        if (content.type === "text") r.group.text += str(content.text) ?? ""
        else if (content.type === "image" && str(content.data) && str(content.mimeType)) r.group.images.push({ mime: str(content.mimeType)!, data: str(content.data)! })
        return
      }
      case "agent_message_chunk":
        return text(c, "text", u.content, str(u.messageId), live)
      case "agent_thought_chunk":
        return text(c, "reasoning", u.content, str(u.messageId), live)
      case "tool_call":
      case "tool_call_update":
        return tool(c, u, live)
      case "plan":
        return plan(c, u, live)
      case "available_commands_update": {
        const before = JSON.stringify(c.commands)
        c.commands = list(u.availableCommands).flatMap((raw) => {
          const cmd = rec(raw)
          const n = str(cmd.name)?.replace(/^\//, "")
          return n ? [defined({ name: n, description: str(cmd.description) && clip(str(cmd.description)!, 160) })] : []
        })
        if (JSON.stringify(c.commands) !== before) emit({ type: "agent" })
        return
      }
      case "current_mode_update": {
        const mode = str(u.currentModeId)
        if (!mode) return
        if (c.modes) c.modes = { ...c.modes, currentModeId: mode }
        const opt = optionOf(c, "mode")
        if (opt) opt.currentValue = mode
        return told(c)
      }
      case "config_option_update": {
        const was = currentModel(c)
        c.options = list(u.configOptions).map(rec)
        ledger.options = c.options
        save()
        told(c)
        const now = currentModel(c)
        // The agent changed the model by itself (not because the app asked): the chip follows
        // what it says, and the chat says it happened.
        if (live && was && now && was !== now && c.asking !== now)
          upsert(c, { kind: "marker", id: `m_${c.id}_${Date.now()}`, time: Date.now(), tone: "info", text: `${name} changed the model to ${modelName(now, c)}` }, true)
        return emit({ type: "agent" })
      }
      case "session_info_update": {
        const k = ledger.sessions[c.id]
        if (!k) return
        const title = str(u.title)
        if (title && !k.named) k.title = title
        const at = Date.parse(str(u.updatedAt) ?? "")
        if (Number.isFinite(at)) k.updated = Math.max(k.updated, at)
        save()
        return told(c)
      }
      case "usage_update": {
        // Claude Code's adapter says which model the count is of: the one that answered.
        const reported = str(rec(u._meta)["_claude/model"])
        if (reported && c.turn) c.turn.reported = reported
        const used = num(u.used)
        if (!used) return
        c.context = defined({ used, limit: num(u.size) || undefined })
        if (live) emit({ type: "context", session: c.id, context: c.context })
        return
      }
      case "notice": {
        const title = str(u.title)
        if (!title || !live) return
        const description = str(u.description)
        return upsert(c, { kind: "marker", id: `n_${c.id}_${Date.now()}`, time: Date.now(), text: clip(description ? `${title}: ${description}` : title, 300), tone: u.severity === "error" ? "error" : "info" }, live)
      }
      default:
        // Plans by id, subagents, compaction, suggestions: not shown (the app does not ask for them).
        return warn(`Skipped an update of kind "${String(kind)}"`)
    }
  }

  function onUpdate(fromGen: number, session: string, u: Raw) {
    // From a process that has ended since: what it said is gone with it.
    if (fromGen !== gen) return
    const c = convs.get(session)
    // A conversation not opened here (another client's, or a subagent's): nothing shows it.
    if (!c) return
    c.used = Date.now()
    if (c.replay) c.replay.at = c.used
    else if (ownsCommand(u)) c.keeps = fromGen
    apply(c, u, !c.replay)
    // Claude Code speaks unasked too (a background command it started has stopped): no prompt of
    // ours is under way, so no `finish` ever comes, and the turn would show as live for good
    // (caret, spinner and clock running).
    if (!c.replay && !c.running && c.turn) settleUnasked(c)
  }

  /** A command the agent started that may run on after its turn: Claude Code says so
   *  (`run_in_background`); of another agent any command is taken to. */
  const marksBackground = /claude/i.test(`${opts.id} ${opts.command.join(" ")}`)
  function ownsCommand(u: Raw): boolean {
    const kind = str(u.sessionUpdate)
    if (kind !== "tool_call" && kind !== "tool_call_update") return false
    const input = rec(u.rawInput)
    if (input.run_in_background === true) return true
    // …or put in the background by the shell itself ("npm run dev &", nohup).
    if (/\b(nohup|setsid|disown)\b|(?<!&)&(?!&)\s*(?:$|[\n;)])/m.test(commandOf(input) ?? "")) return true
    return !marksBackground && str(u.kind) === "execute"
  }

  /** Conversations loaded in the agent and idle for long are let go there: Claude Code's adapter
   *  runs a program per loaded conversation (a quarter of a gigabyte each), for as long as it is
   *  loaded. What the app has of one stays as it is, and it is taken up again (`attach`, without
   *  its history read again) when it is next read or sent to. Never the one used last, the one
   *  read last (the one on screen, though a background note may have finished in another since),
   *  one with anything under way or waiting, or one whose program runs a command. */
  function letGoIdle() {
    const p = proc
    if (!p || !has("close") || !has("resume")) return
    const loaded = [...convs.values()].filter((c) => c.attached === p.gen)
    const last = loaded.reduce<Conv | undefined>((a, c) => (a && a.used >= c.used ? a : c), undefined)
    const now = Date.now()
    for (const c of loaded) {
      if (c === last || c.id === shown || now - c.used < timing.idle) continue
      if (c.busy || c.running || c.queue.length || c.loading || c.turn || c.unasked || c.stale || c.keeps === p.gen) continue
      if ([...permissionsPending.values(), ...questionsPending.values()].some((x) => x.session === c.id)) continue
      c.attached = 0
      c.letGo = true
      // A use of it meanwhile waits for this, then loads it again.
      const closing: Promise<void> = call("session/close", { sessionId: c.id }).then(
        () => undefined,
        (err) => warn("Could not let an idle conversation go", said(err)),
      ).finally(() => void (c.loading === closing && (c.loading = undefined)))
      c.loading = closing
    }
  }
  let idleTimer: ReturnType<typeof setInterval> | undefined
  /** The conversation last read whole (`transcript`): the one the window shows. */
  let shown: string | undefined

  /** The agent said something with no message of ours under way: end that turn as `finish`
   *  would, once it is over. */
  function settleUnasked(c: Conv) {
    // Over once the agent has been quiet a while: words in several chunks stay one item.
    clearTimeout(c.unasked)
    c.unasked = setTimeout(() => endUnasked(c), timing.unasked).unref()
  }
  /** Ends the unasked turn now: its quiet ran out, or a message of ours is about to take its place. */
  function endUnasked(c: Conv) {
    clearTimeout(c.unasked)
    c.unasked = undefined
    if (c.running || !c.turn) return
    const item = c.items.find((i) => i.id === c.turn!.assistant)
    if (item?.kind === "assistant") upsert(c, { ...item, done: true, ended: Date.now() }, true)
    c.turn = undefined
  }

  /** Makes sure the conversation is loaded in the agent's process, its history read into the
   *  model. A conversation the app made in this process is loaded already. */
  async function attach(c: Conv): Promise<Proc> {
    const p = await ensure()
    if (c.attached === p.gen) return p
    if (c.loading) {
      await c.loading
      return attach(c)
    }
    const k = ledger.sessions[c.id]
    if (!k) throw gone(c.id)
    c.loading = (async () => {
      // Let go while idle: what is here of it is whole. Taken up as it is; read again only if
      // the agent can't.
      let resumed = false
      let res: Raw = {}
      if (c.letGo && c.items.length && has("resume")) {
        try {
          res = await call("session/resume", { sessionId: c.id, cwd: k.cwd, mcpServers: await mcpServers(k.cwd), ...meta }, timing.start)
          configured(c, res)
          resumed = true
        } catch (err) {
          warn("Could not take a conversation up again without reading it", said(err))
          // Read like any other from here on: if that fails too, the window is told why.
          c.letGo = undefined
          queueMicrotask(() => emit({ type: "resync", session: c.id }))
        }
      }
      if (resumed) {
      } else if (caps.loadSession === true) {
        // What this process showed of it, put back if the load fails: it stays readable.
        const shown = { items: c.items, tools: new Map(c.tools) }
        let failed = false
        c.replay = { cursor: 0, count: 0 }
        c.items = []
        c.turn = undefined
        c.tools.clear()
        try {
          res = await call("session/load", { sessionId: c.id, cwd: k.cwd, mcpServers: await mcpServers(k.cwd), ...meta }, timing.start)
          configured(c, res)
        } catch (err) {
          failed = true
          // Claude Code's adapter answers "not found" (-32002) also when the program it starts to
          // resume the conversation quits before answering, whatever ended it: a guess that
          // would drop the conversation for good, and open a new one in its place. It is let go
          // only when the agent's own list has no such conversation either.
          if (notFound(err) && (await notListed(c.id, k.cwd))) throw gone(c.id)
          throw err
        } finally {
          endGroup(c)
          endTurn(c)
          c.replay = undefined
          c.turn = undefined
          if (failed) (c.items = shown.items), (c.tools = shown.tools)
        }
        for (const item of c.items) if (item.kind === "assistant") item.done = true
      } else if (has("resume")) {
        res = await call("session/resume", { sessionId: c.id, cwd: k.cwd, mcpServers: await mcpServers(k.cwd), ...meta }, timing.start)
        configured(c, res)
        c.items = [{ kind: "marker", id: `resumed_${c.id}`, time: Date.now(), tone: "info", text: `${name} does not show what was said before it was started again.` }]
      } else throw gone(c.id)
      await putInMode(c, res)
      // The process ended while the conversation was read: it is loaded in none.
      if (proc !== p) throw new Error(p.why ?? `${name} stopped while the conversation was read.`)
      // What waits in the queue is still part of the conversation, at its end.
      for (const q of c.queue) upsert(c, user(c.id, q.id, q.time, q.text, pictures(q.files), true), false)
      c.attached = p.gen
      c.letGo = undefined
      c.used = Date.now()
    })()
    try {
      await c.loading
    } finally {
      c.loading = undefined
    }
    return p
  }

  /** While a conversation is being loaded: true once its history has come (something of it, and
   *  nothing more for a moment); false when the load ended first. */
  function replayed(c: Conv): Promise<boolean> {
    return new Promise((resolve) => {
      const t = setInterval(() => {
        const at = c.replay?.at
        const done = !c.loading
        if (!done && !(at && c.items.length && Date.now() - at >= timing.replayQuiet)) return
        clearInterval(t)
        resolve(!done)
      }, 50)
      t.unref()
    })
  }

  /** The agent says it has no such conversation (or resource). */
  const notFound = (err: unknown) => code(err) === -32002 || /\b(session|conversation|resource)\b[^.]*\bnot found\b/i.test(said(err))

  /** True only when the agent's own list of `cwd`'s conversations, read to its end, lacks `id`;
   *  false when it has it or can't say (no list, a list that fails or goes on too long). */
  async function notListed(id: string, cwd: string): Promise<boolean> {
    if (!has("list")) return false
    try {
      for (const archived of has("archive") ? ["exclude", "only"] : [undefined]) {
        let cursor: string | undefined
        for (let page = 0; ; page++) {
          if (page === 20) return false
          const res = await call("session/list", defined({ cwd, cursor, archived }))
          if (list(res.sessions).some((raw) => str(rec(raw).sessionId) === id)) return false
          cursor = str(res.nextCursor)
          if (!cursor) break
        }
      }
      return true
    } catch (err) {
      warn("Could not list the agent's conversations", said(err))
      return false
    }
  }

  function gone(id: string): Error {
    delete ledger.sessions[id]
    save()
    convs.delete(id)
    emit({ type: "session-gone", session: id })
    return new Error("The conversation no longer exists.")
  }

  /** What models, efforts and modes there are to choose from (not which is chosen): when it
   *  changes, the controller reads them again. */
  const offer = () => JSON.stringify(["model", "thought_level", "mode"].map((k) => choices(optionOf(undefined, k)).map((o) => o.value)).concat([list(rec(ledger.modes).availableModes).map((m) => rec(m).id)]))

  /** What session/new, load, resume and fork answer with: the options and modes. */
  function configured(c: Conv, res: Raw) {
    const before = offer()
    const options = list(res.configOptions).map(rec)
    // Agents from before config options say their models apart.
    const models = rec(res.models)
    if (!options.some((o) => o.category === "model") && Array.isArray(models.availableModels))
      options.push({ id: "model", category: "model", type: "select", currentValue: str(models.currentModelId), options: list(models.availableModels).map((m) => ({ value: str(rec(m).modelId), name: str(rec(m).name) })), legacy: true })
    if (options.length) ((c.options = options), (ledger.options = options))
    if (res.modes) c.modes = rec(res.modes)
    if (c.modes) ledger.modes = c.modes
    save()
    // The first conversation of an agent that says its models only per conversation.
    if (offer() !== before) emit({ type: "agent" })
  }

  const meta = opts.sessionMeta ? { _meta: opts.sessionMeta } : {}

  /** Puts a conversation just opened in the app's mode for this agent. Asked at every open, and
   *  of what that open answered (`res`), not of what is remembered: Antigravity is back in its
   *  first mode after each load and resume, and Mistral Vibe's resume does not say its mode. */
  async function putInMode(c: Conv, res: Raw) {
    const mode = opts.mode
    if (!mode) return
    const told = list(res.configOptions).map(rec).find((o) => o.category === "mode")
    if ((str(told?.currentValue) ?? str(rec(res.modes).currentModeId)) === mode) return
    const option = c.options.find((o) => o.category === "mode")
    const offered = option ? choices(option).map((o) => str(o.value)) : list(rec(c.modes).availableModes).map((m) => str(rec(m).id))
    if (!offered.includes(mode)) return
    try {
      if (option) {
        const now = await call("session/set_config_option", { sessionId: c.id, configId: str(option.id), value: mode })
        if (Array.isArray(now.configOptions)) c.options = list(now.configOptions).map(rec)
        else option.currentValue = mode
      } else {
        await call("session/set_mode", { sessionId: c.id, modeId: mode })
        c.modes = { ...c.modes, currentModeId: mode }
      }
    } catch (err) {
      // The conversation goes on in the agent's own mode, which asks more.
      warn(`Could not switch to ${mode}`, said(err))
    }
  }

  function pictures(files: PromptFile[]) {
    return files.flatMap((f) => dataUri(f.uri) ?? [])
  }

  // ── the queue ───────────────────────────────────────────────────────────────────────────────

  /** The blocks of a prompt: its words, its pictures (when the agent takes pictures), and each
   *  `@`-named file or folder as a link. */
  function blocks(q: Queued): unknown[] {
    const out: unknown[] = [{ type: "text", text: q.text }]
    if (promptCaps.image === true) for (const im of pictures(q.files)) out.push({ type: "image", mimeType: im.mime, data: im.data })
    for (const m of q.mentions) {
      if (m.kind !== "file" && m.kind !== "folder") continue
      if (!m.id.startsWith("/")) throw new Error(`Can't attach "${m.id}": its full path is unknown.`)
      const p = m.id.replace(/(.)\/+$/, "$1")
      out.push({ type: "resource_link", uri: fileUri(p), name: path.posix.basename(p) || p })
    }
    return out
  }

  /** Sends the next waiting message when the conversation is free. */
  async function pump(c: Conv) {
    if (c.running || c.parked || !c.queue.length || pumping.has(c.id)) return
    pumping.add(c.id)
    let p: Proc
    const loaded = !!proc && c.attached === proc.gen
    try {
      p = await attach(c)
      // Its history was read just now: what the screen shows of it was not.
      if (!loaded) emit({ type: "resync", session: c.id })
    } catch (err) {
      pumping.delete(c.id)
      const why = err instanceof Error ? err.message : said(err)
      // It could not be loaded: what waits fails, as a message the agent never got.
      for (const q of c.queue.splice(0)) {
        emit({ type: "inbox", session: c.id, id: q.id, status: "cancelled" })
        drop(c, q.id)
      }
      queuedNow(c)
      if (convs.has(c.id)) upsert(c, { kind: "marker", id: `e_${c.id}_${Date.now()}`, time: Date.now(), tone: "error", text: `Failed: ${why}`, failed: true }, true)
      // The run the controller counted on (a typed message makes the conversation busy) ends.
      emit({ type: "run", session: c.id, status: "failed", error: why })
      return
    }
    pumping.delete(c.id)
    // The process ended after the conversation was loaded in it: loaded again in the next one.
    if (proc !== p || c.attached !== p.gen) return void pump(c)
    if (c.running) return
    const q = c.queue.shift()
    if (!q) return
    queuedNow(c)
    take(c, p, q)
  }
  const pumping = new Set<string>()

  function take(c: Conv, p: Proc, q: Queued): void {
    const k = kept(c.id)!
    const now = Date.now()
    // What the agent said unasked ends before ours starts: `c.turn` is replaced below.
    if (c.unasked) endUnasked(c)
    c.running = { id: q.id, gen: p.gen }
    k.sent.push({ id: q.id, key: textKey(q.text), time: now })
    if (k.sent.length > SENT_KEPT) k.sent.splice(0, k.sent.length - SENT_KEPT)
    k.updated = now
    save()
    if (!c.busy) {
      emit({ type: "run", session: c.id, status: "started" })
      setBusy(c, true)
    }
    emit({ type: "inbox", session: c.id, id: q.id, status: "working" })
    // It moves to the end, where the agent's answer follows it.
    const at = c.items.findIndex((i) => i.id === q.id)
    const was = at >= 0 ? c.items.splice(at, 1)[0] : undefined
    const item: ChatUser = { ...(was?.kind === "user" ? was : user(c.id, q.id, now, q.text, pictures(q.files), false)), time: now }
    delete item.pending
    c.items.push(item)
    chat({ type: "delivered", session: c.id, item: q.id, time: now })
    const model = currentModel(c)
    const pics = pictures(q.files).length > 0
    c.turn = defined({ user: q.id, assistant: `a_${q.id}`, time: now, ordinal: { text: 0, reasoning: 0 }, model })
    const sent = k.sent.at(-1)
    if (sent && model) sent.model = model
    // Pictures this model will not see: the agent takes none, or says this model takes text only.
    // The message goes all the same; its line says so.
    if (pics && (promptCaps.image !== true || (model && facts?.get(model)?.images === false))) unseen(c, q.id, model)
    let prompt: unknown[]
    try {
      prompt = blocks(q)
    } catch (err) {
      return finish(c, q.id, { failed: said(err) })
    }
    const go = (untrusted = false) => {
      if (c.running?.id !== q.id) return
      // Stopped, or the process ended, while the snapshot was taken: the message never went.
      if (c.running.cancelled) return finish(c, q.id, { interrupted: true })
      if (proc !== p) return finish(c, q.id, { failed: p.why ?? `${name} stopped` })
      if (untrusted) opts.turnUntrusted?.(c.id)
      send()
    }
    const ready = opts.beforeTurn?.(c.id)
    if (!ready) return go()
    // It is sent anyway when the snapshot is late or fails (the reviewer is not held up), and the
    // controller is told the turn's "before" may have the agent's first changes in it.
    const late = new Promise<boolean>((r) => setTimeout(() => r(true), timing.beforeTurn).unref())
    void Promise.race([Promise.resolve(ready).then(() => false), late])
      .catch((err) => {
        warn("The folder could not be snapshot before a message", said(err))
        return true
      })
      .then((untrusted) => go(untrusted))

    function send() {
      call("session/prompt", { sessionId: c.id, prompt }, 0).then(
        (res) => {
          const reason = str(res.stopReason)
          if (reason === "cancelled") finish(c, q.id, { interrupted: true })
          else if (reason && STOPPED_BY[reason]) finish(c, q.id, { failed: STOPPED_BY[reason]! })
          else finish(c, q.id, {})
        },
        (err) => {
          if (c.running?.cancelled) return finish(c, q.id, { interrupted: true })
          // The connection closing rejects the prompt before the process is seen to have ended:
          // then the reason is the process's (`died`), not "connection closed".
          const refused = rec(err).refused as Refused | undefined
          void Promise.race([p.ended, new Promise((r) => setTimeout(r, 1000).unref())]).then(() => proc === p && finish(c, q.id, defined({ failed: said(err), refused })))
        },
      )
    }
  }

  /** A turn ended: the next waiting message goes, or the run ends. `id` is the message it was
   *  asked with; what it says goes with the turn's last message (one steered into it, if any),
   *  where a replay puts it. */
  function finish(c: Conv, id: string, how: { failed?: string; interrupted?: true; refused?: Refused }): void {
    if (c.running?.id !== id) return
    c.running = undefined
    if (c.stale) {
      delete c.stale
      c.attached = 0
      queueMicrotask(() => emit({ type: "resync", session: c.id }))
    }
    const now = Date.now()
    // The end of a run is the conversation's last activity too (a run that ends hours after its
    // message, overnight, is today's work).
    if (ledger.sessions[c.id]) ledger.sessions[c.id]!.updated = now
    const t = c.turn
    const item = t && c.items.find((i) => i.id === t.assistant)
    const answered = t?.reported ?? t?.model
    if (item?.kind === "assistant") upsert(c, defined({ ...item, done: true, ended: now, model: modelName(answered, c) }), true)
    if (t) noticeUnread(c, t, true)
    const last = t?.user || id
    c.turn = undefined
    const sent = ledger.sessions[c.id]?.sent.find((s) => s.id === last)
    if (sent) {
      sent.ended = now
      if (answered) sent.model = answered
    }
    if (how.failed || how.interrupted) {
      if (sent) Object.assign(sent, defined({ end: how.failed ? ("failed" as const) : ("interrupted" as const), error: how.failed, refused: how.refused }))
      save()
      // What waits stays waiting, until something is sent again.
      c.parked = true
      setBusy(c, false)
      emit(defined({ type: "run", session: c.id, status: how.failed ? "failed" : "interrupted", error: how.failed }) as BackendEvent)
      if (sent) endLine(c, last, sent, true)
      return
    }
    save()
    if (c.queue.length && !c.parked && c.attached) {
      const p = proc
      const q = c.queue.shift()!
      if (p && c.attached === p.gen) return (queuedNow(c), take(c, p, q))
      c.queue.unshift(q)
    }
    setBusy(c, false)
    emit({ type: "run", session: c.id, status: "succeeded" })
    void pump(c)
  }

  function endLine(c: Conv, id: string, sent: Sent, live: boolean) {
    const marker = endMarker(`end_${id}`, sent.ended ?? sent.time, sent.end, { message: sent.error }, sent.refused)
    if (marker) upsert(c, marker, live)
  }

  /** The message's pictures were not seen by the model it went to: its line says so, live and in
   *  a re-read (the ledger keeps it). */
  function unseen(c: Conv, id: string, model: string | undefined, live = true) {
    const by = modelName(model, c)
    const sent = ledger.sessions[c.id]?.sent.find((s) => s.id === id)
    if (sent && !sent.unseen) ((sent.unseen = defined({ by })), save())
    const item = c.items.find((i) => i.id === id)
    if (item?.kind === "user" && item.images.length && !item.unseen) upsert(c, { ...item, unseen: defined({ by }) }, live)
  }

  /** A turn whose message had pictures, where the model says it could not read them (OpenCode
   *  puts that in their place for a model that takes text only): the message is marked. */
  function noticeUnread(c: Conv, t: Turn, live: boolean) {
    const item = c.items.find((i) => i.id === t.assistant)
    const user = c.items.find((i) => i.id === t.user)
    if (item?.kind !== "assistant" || user?.kind !== "user" || !user.images.length || user.unseen) return
    if (item.parts.some((p) => p.kind !== "tool" && PICTURE_UNREAD.test(p.text))) unseen(c, t.user, t.reported ?? t.model ?? t.sent?.model, live)
  }

  // ── permissions and questions ───────────────────────────────────────────────────────────────

  let asked = 0
  const permissionsPending = new Map<string, Pending<unknown> & { gen: number; ask: PermissionAsk; options: Raw[] }>()
  const questionsPending = new Map<string, Pending<unknown> & { gen: number; question: Question }>()

  function askPermission(params: Raw, signal: AbortSignal): Promise<unknown> {
    const session = str(params.sessionId) ?? ""
    const call = rec(params.toolCall)
    const cwd = ledger.sessions[session]?.cwd
    const known = convs.get(session)?.tools.get(str(call.toolCallId) ?? "")?.raw ?? {}
    const whole = { ...known, ...Object.fromEntries(Object.entries(call).filter(([, v]) => v !== undefined && v !== null)) }
    const input = rec(whole.rawInput)
    const kind = str(whole.kind)
    const resources = [
      ...list(whole.locations).flatMap((l) => str(rec(l).path) ?? []),
      ...(kind === "execute" ? [commandOf(input) ?? ""].filter(Boolean) : []),
      ...(kind === "fetch" ? [str(input.url) ?? ""].filter(Boolean) : []),
    ]
    const id = `perm_${++asked}`
    const ask: PermissionAsk = defined({
      id,
      session,
      action: TOOL_NAME[kind ?? ""] ?? str(whole.name) ?? kind ?? "tool",
      resources: [...new Set(resources)],
      changes: diffs(whole.content, cwd),
      message: str(whole.title),
    })
    return new Promise((resolve) => {
      const done = (value: unknown) => {
        if (!permissionsPending.delete(id)) return
        emit({ type: "permission-done", session, id })
        resolve(value)
      }
      permissionsPending.set(id, { session, resolve: done, gen: gen, ask, options: list(params.options).map(rec) })
      signal.addEventListener("abort", () => done({ outcome: { outcome: "cancelled" } }))
      emit({ type: "permission", ask })
    })
  }

  function askQuestion(params: Raw, signal: AbortSignal): Promise<unknown> {
    // A question about no conversation is about the one at work, when there is one.
    const busy = [...convs.values()].filter((c) => c.running)
    const session = str(params.sessionId) ?? (busy.length === 1 ? busy[0]!.id : undefined)
    if (params.mode !== "form" || !session) return Promise.resolve({ action: "decline" })
    const schema = rec(params.requestedSchema)
    const required = new Set(list(schema.required).filter((r): r is string => typeof r === "string"))
    const fields: QuestionField[] = []
    for (const [key, raw] of Object.entries(rec(schema.properties))) {
      const p = rec(raw)
      const base = { key, title: str(p.title) ?? key, description: str(p.description), required: required.has(key) || undefined }
      const options = [...list(p.enum).flatMap((v) => (typeof v === "string" ? [{ value: v, label: v }] : [])), ...list(p.oneOf).flatMap((o) => (str(rec(o).const) ? [defined({ value: str(rec(o).const)!, label: str(rec(o).title) ?? str(rec(o).const)!, description: str(rec(o).description) })] : []))]
      const items = rec(p.items)
      const many = [...list(items.enum).flatMap((v) => (typeof v === "string" ? [{ value: v, label: v }] : [])), ...list(items.anyOf).flatMap((o) => (str(rec(o).const) ? [defined({ value: str(rec(o).const)!, label: str(rec(o).title) ?? str(rec(o).const)!, description: str(rec(o).description) })] : []))]
      if (p.type === "boolean") fields.push(defined({ ...base, type: "boolean" as const }))
      else if (p.type === "number" || p.type === "integer") fields.push(defined({ ...base, type: "number" as const }))
      else if (p.type === "array") fields.push(defined({ ...base, type: "multiselect" as const, options: many.length ? many : undefined }))
      else if (p.type === "string") fields.push(defined({ ...base, type: "string" as const, options: options.length ? options : undefined, custom: options.length ? false : undefined }))
    }
    // An "Other" text field right after a choice (Claude Code's adapter asks AskUserQuestion as
    // question_0 and question_0_custom) is that choice's own free text here: one field, with
    // "Something else" under its options. What is typed there goes back under the text field's key.
    const other = new Map<string, string>()
    for (let i = fields.length - 1; i > 0; i--) {
      const f = fields[i]!
      const choice = fields[i - 1]!
      if (f.type !== "string" || f.options || f.key !== `${choice.key}_custom` || !choice.options?.length) continue
      other.set(choice.key, f.key)
      choice.custom = true
      fields.splice(i, 1)
    }
    const id = `q_${++asked}`
    const question: Question = { id, session, title: str(params.message) ?? "", fields }
    /** The answer as the agent's form has it: a choice's own text under its "Other" field. */
    const content = (answer: Answer) => {
      const out: Answer = { ...answer }
      for (const [key, custom] of other) {
        const value = out[key]
        if (value === undefined) continue
        const known = new Set(fields.find((f) => f.key === key)?.options?.map((o) => o.value))
        const all = Array.isArray(value) ? value : [value]
        const typed = all.filter((v) => !known.has(String(v)))
        if (!typed.length) continue
        const picked = all.filter((v) => known.has(String(v)))
        if (Array.isArray(value) && picked.length) out[key] = picked as string[]
        else delete out[key]
        out[custom] = typed.join(", ")
      }
      return out
    }
    return new Promise((resolve) => {
      const done = (value: unknown) => {
        if (!questionsPending.delete(id)) return
        emit({ type: "question-done", session, id })
        resolve(value)
      }
      questionsPending.set(id, { session, gen, question, resolve: (answer) => done(answer === undefined ? { action: "decline" } : { action: "accept", content: content(answer as Answer) }) })
      signal.addEventListener("abort", () => done({ action: "cancel" }))
      emit({ type: "question", question })
    })
  }

  // ── the backend ─────────────────────────────────────────────────────────────────────────────

  const hasCompact = () => [...convs.values()].some((c) => c.commands.some((x) => x.name === "compact"))
  function can(): BackendCan {
    return defined({
      queue: true,
      // The agent's own extension: a message joins the turn under way.
      steer: steering || undefined,
      fork: has("fork") || undefined,
      archive: has("archive") || undefined,
      // ACP has no request for it; an agent that offers /compact is asked that way.
      compact: hasCompact() || undefined,
    })
  }

  const cannot = (what: string) => new Error(`${name} can't ${what} (ACP has no way to ask for it).`)

  async function newSession(directory: string, extra: Raw = {}): Promise<{ c: Conv; res: Raw }> {
    const p = await ensure()
    const res = await call("session/new", { cwd: directory, mcpServers: await mcpServers(directory), ...meta, ...extra })
    const id = str(res.sessionId)
    if (!id) throw new Error(`${name} did not say which conversation it made.`)
    const c = conv(id)
    c.attached = p.gen
    c.items = []
    kept(id, directory)
    configured(c, res)
    await putInMode(c, res)
    return { c, res }
  }

  async function setOption(c: Conv, option: Raw | undefined, value: string) {
    if (!option || str(option.currentValue) === value) return
    if (!choices(option).some((o) => str(o.value) === value)) throw new Error(`${name} does not offer "${value}" here.`)
    await attach(c)
    const before = offer()
    // What the agent answers with is what it now is: the chip shows that, not what was asked.
    let answered = false
    c.asking = value
    try {
      if (option.legacy) await call("session/set_model", { sessionId: c.id, modelId: value })
      else {
        const res = await call("session/set_config_option", { sessionId: c.id, configId: str(option.id), value })
        if (Array.isArray(res.configOptions)) ((c.options = list(res.configOptions).map(rec)), (answered = true))
      }
    } finally {
      c.asking = undefined
    }
    if (!answered) {
      const now = c.options.find((o) => o.id === option.id)
      if (now) now.currentValue = value
    }
    ledger.options = c.options
    // Another model may have other effort levels.
    if (offer() !== before) emit({ type: "agent" })
    save()
    told(c)
  }

  async function sessionsOf(directory: string | undefined, archived: boolean): Promise<void> {
    if (!has("list")) return
    let cursor: string | undefined
    for (let page = 0; page < 4; page++) {
      const res = await call("session/list", defined({ cwd: directory, cursor, archived: has("archive") ? (archived ? "only" : "exclude") : undefined }))
      for (const raw of list(res.sessions)) {
        const s = rec(raw)
        const id = str(s.sessionId)
        const cwd = str(s.cwd)
        if (!id || !cwd) continue
        const k = kept(id, cwd)!
        const title = str(s.title)
        if (title && !k.named && (!k.title || !convs.get(id))) k.title = title
        const at = Date.parse(str(s.updatedAt) ?? "")
        if (Number.isFinite(at)) k.updated = Math.max(k.updated, at)
        if (s.archived === true) k.archived = true
        else if (s.archived === false || (has("archive") && !archived)) delete k.archived
      }
      cursor = str(res.nextCursor)
      if (!cursor) break
    }
    save()
  }

  const backend: Acp = {
    get can() {
      return can()
    },

    async info() {
      const p = await ensure()
      return { version: str(rec(p.init.agentInfo).version) ?? "?", computer: name }
    },

    async projects() {
      await sessionsOf(undefined, false).catch((err) => warn("Could not list the agent's conversations", said(err)))
      const folders = Object.values(ledger.sessions)
        .sort((a, b) => b.updated - a.updated)
        .map((k) => k.cwd)
      return [...new Set(folders)].filter((f) => f && f !== "/")
    },

    listFolders: (dir) => listFolders(machine, dir),

    async models() {
      // What the agent can be asked is known once it has started.
      if (!optionsOf().length) await ensure()
      if (!optionsOf().length && has("options")) {
        const res = await call("session/options", { cwd: machine.home }).catch(() => ({}) as Raw)
        // A conversation of none: what it is told goes into the ledger alone.
        configured(blank(""), res)
      }
      // What the agent says of its models beyond their names, if it comes soon; else the list
      // goes without it, and is read again when it comes.
      await Promise.race([loadFacts(), new Promise((r) => setTimeout(r, timing.facts).unref())])
      return modelList()
    },
    async agents() {
      const mode = optionOf(undefined, "mode")
      const modes = mode ? choices(mode) : list(rec(ledger.modes).availableModes).map((m) => ({ value: str(rec(m).id), name: str(rec(m).name) }))
      return modes.flatMap((m): AgentInfo[] => (str(m.value) ? [{ id: str(m.value)!, name: str(m.name) ?? str(m.value)! }] : []))
    },

    async mentionAgents() {
      return []
    },

    async sessions(directory, archived = false) {
      await sessionsOf(directory, archived)
      return Object.entries(ledger.sessions)
        .filter(([, k]) => k.cwd === directory && !k.parent && !!k.archived === archived)
        .sort((a, b) => b[1].updated - a[1].updated)
        .map(([id]) => summary(conv(id)))
    },

    async session(id) {
      if (!ledger.sessions[id]) return null
      return summary(conv(id))
    },

    async createSession(input) {
      const { c } = await newSession(input.directory)
      const k = kept(c.id)!
      if (input.parent) k.parent = input.parent
      if (input.title) k.title = input.title
      if (input.title && has("title")) await call("session/set_title", { sessionId: c.id, title: input.title }).catch((err) => warn("Could not name the conversation", said(err)))
      if (input.model) {
        const wanted = input.model.id
        await backend.setModel(c.id, input.model).catch((err) => {
          warn("Could not set the conversation's model", said(err))
          // The conversation is on the agent's own choice: the chip says which, and this says why.
          const now = modelName(currentModel(c), c)
          upsert(c, { kind: "marker", id: `model_${c.id}`, time: Date.now(), tone: "error", text: clip(`Could not start on ${modelName(wanted, c)}: ${said(err)} This conversation is on ${now ?? `${name}'s own choice`}.`, 400) }, true)
        })
      }
      save()
      return summary(c)
    },

    async setModel(id, model) {
      const c = conv(id)
      await attach(c)
      await setOption(c, optionOf(c, "model"), model.id)
      const effort = optionOf(c, "thought_level")
      const variant = model.variant ?? (choices(effort).some((o) => o.value === "default") ? "default" : undefined)
      if (effort && variant) await setOption(c, effort, variant)
    },

    async setAgent(id, agent) {
      const c = conv(id)
      await attach(c)
      const mode = optionOf(c, "mode")
      if (mode) return setOption(c, mode, agent)
      await call("session/set_mode", { sessionId: id, modeId: agent })
      if (c.modes) c.modes = { ...c.modes, currentModeId: agent }
      told(c)
    },

    messageId: () => `u_${Date.now().toString(36)}${crypto.randomBytes(6).toString("hex")}`,

    async prompt(id, input) {
      const c = conv(id)
      const k = kept(id)
      if (!k) throw gone(id)
      const mid = input.id ?? backend.messageId()
      if (goingAway) await goingAway
      // Sent before (a retry after a lost reply): it is not queued twice.
      if (c.running?.id === mid || c.queue.some((q) => q.id === mid)) return { id: mid }
      const q: Queued = { id: mid, text: input.text, files: input.files ?? [], mentions: input.mentions ?? [], time: Date.now() }
      blocks(q) // a mention without a full path fails here, before anything is queued
      const before = k.sent.find((s) => s.id === mid)
      if (before && before.ended && !before.end) {
        // It was answered, and the reply saying so was lost: its run is said again, as it went.
        if (!c.busy) {
          emit({ type: "run", session: id, status: "started" })
          emit({ type: "inbox", session: id, id: mid, status: "working" })
          emit({ type: "run", session: id, status: "succeeded" })
        }
        return { id: mid }
      }
      if (before) {
        // It never finished (stopped, failed, or lost when the agent ended): it goes again, and
        // the earlier try keeps its line in a re-read under an id of its own.
        before.id = `${mid}~${k.sent.filter((s) => s.id.startsWith(`${mid}~`)).length + 1}`
        if (k.lost?.includes(mid)) k.lost = k.lost.filter((x) => x !== mid)
        save()
      }
      if (input.delivery === "steer" && steering && c.running && c.attached && (await steer(c, q))) return { id: mid }
      if (input.first) c.queue.unshift(q)
      else c.queue.push(q)
      queuedNow(c)
      // Something sent wakes what waited after a stop or a failure; it goes first.
      c.parked = false
      emit({ type: "inbox", session: id, id: mid, status: "queued" })
      upsert(c, user(id, mid, q.time, q.text, pictures(q.files), true), true)
      void pump(c)
      return { id: mid }
    },

    async commands(directory) {
      const here = [...convs.values()].filter((c) => ledger.sessions[c.id]?.cwd === directory && c.commands.length)
      const from = here[0] ?? [...convs.values()].find((c) => c.commands.length)
      return from ? [...from.commands] : []
    },

    async command(id, input) {
      // ACP's slash commands are prompts that start with their name.
      await backend.prompt(id, { text: `/${input.name}${input.text ? ` ${input.text}` : ""}`, files: input.files, mentions: input.mentions, delivery: input.delivery })
    },

    async skills() {
      return []
    },

    findFiles: (directory, query) => findFiles(machine, directory, query),

    async compact(id) {
      if (!hasCompact()) throw cannot("summarise the conversation")
      await backend.command(id, { name: "compact", text: "" })
    },

    async rename(id, title) {
      const k = kept(id)
      if (!k) throw gone(id)
      if (has("title")) await call("session/set_title", { sessionId: id, title })
      k.title = title
      k.named = true
      save()
      told(conv(id))
    },

    // One call to the helper on another computer, which reads the repo there.
    vcs: (directory, max) => opsOf(machine).vcs(directory, max),

    async archive(id, archived) {
      if (!has("archive")) throw cannot("put a conversation away")
      await call(archived ? "session/archive" : "session/unarchive", { sessionId: id })
      const k = kept(id)
      if (k) archived ? (k.archived = true) : delete k.archived
      save()
    },

    async remove(id) {
      if (!has("delete")) throw cannot("delete a conversation")
      await call("session/delete", { sessionId: id })
      delete ledger.sessions[id]
      convs.delete(id)
      save()
    },

    async fork(id) {
      if (!has("fork")) throw cannot("copy a conversation")
      const k = kept(id)
      if (!k) throw gone(id)
      const p = await ensure()
      const res = await call("session/fork", { sessionId: id, cwd: k.cwd, mcpServers: await mcpServers(k.cwd), ...meta })
      const copied = str(res.sessionId)
      if (!copied) throw new Error(`${name} did not say which conversation it made.`)
      const c = conv(copied)
      kept(copied, k.cwd)!.title = k.title && `${k.title} (copy)`
      configured(c, res)
      // Its history is read from the agent when it is opened.
      c.attached = caps.loadSession === true ? 0 : p.gen
      if (c.attached) await putInMode(c, res)
      save()
      return summary(c)
    },

    async cancelQueued(id, item) {
      const c = convs.get(id)
      const at = c?.queue.findIndex((q) => q.id === item) ?? -1
      if (!c || at < 0) return
      c.queue.splice(at, 1)
      queuedNow(c)
      emit({ type: "inbox", session: id, id: item, status: "cancelled" })
      drop(c, item)
    },

    async waiting(id) {
      return convs.get(id)?.queue.map((q) => q.id) ?? []
    },

    async resume(id) {
      if (goingAway) await goingAway
      const c = convs.get(id)
      if (!c || c.running) return
      c.parked = false
      void pump(c)
    },

    async stop(id, message) {
      const c = convs.get(id)
      if (message && c?.running?.id !== message) {
        // Waiting still: it never goes. (Nothing is awaited between the look and the act, so a
        // message that took its place in the meantime is never the one stopped.)
        if (!c?.queue.some((q) => q.id === message)) return false
        await backend.cancelQueued(id, message)
        return true
      }
      if (!c?.running) return false
      if (message && c.running.cancelled) return true
      // What waits stays waiting (the controller takes it out with cancelQueued); nothing of it
      // starts while the run winds down.
      c.parked = true
      c.running.cancelled = true
      // ACP asks the client to answer what the agent still waits on as cancelled.
      for (const pending of [...permissionsPending.values()]) if (pending.session === id) pending.resolve({ outcome: { outcome: "cancelled" } })
      for (const pending of [...questionsPending.values()]) if (pending.session === id) pending.resolve(undefined)
      const p = proc
      if (!p) return true
      const running = c.running
      // An agent that does not end its turn when asked: after a while the turn is ended here, and
      // so is the agent's process (nothing else stops what it is doing); it is started again.
      // The while counts only once its computer can be reached (the cancel waits there until it
      // is): an agent out of reach is not one that would not stop.
      const giveUp = () => {
        if (c.running !== running || proc !== p) return
        // Stopped to make room for another note, not by the reviewer: the other conversations of
        // the process are not ended for it. It is ended once they are done.
        if (message && (pumping.size || [...convs.values()].some((o) => o !== c && o.running?.gen === p.gen))) return void upTimer(timing.stopGrace, giveUp)
        const why = `${name} did not stop when asked, so it was ended and started again`
        log("warn", why)
        p.ending = why
        if (message) p.keepQueue = true
        const gone = Promise.all([p.ended, p.transport.kill()]).finally(() => goingAway === gone && (goingAway = undefined))
        goingAway = gone
        finish(c, running.id, { interrupted: true })
      }
      upTimer(timing.stopGrace, giveUp)
      await (p.agent.notify as (m: string, params: unknown) => Promise<void>)("session/cancel", { sessionId: id }).catch((err) => warn("Could not cancel", said(err)))
      return true
    },

    async transcript(id) {
      const c = conv(id)
      c.used = Date.now()
      shown = id
      const now = () => ({
        items: copy(c.items),
        permissions: [...permissionsPending.values()].filter((p) => p.session === id).map((p) => p.ask),
        questions: [...questionsPending.values()].filter((q) => q.session === id).map((q) => q.question),
        ...(c.context ? { context: { ...c.context } } : {}),
      })
      // Let go while idle: shown at once as it was, and taken up again behind that.
      if (c.letGo && c.items.length && !c.replay) {
        void attach(c).catch((err) => warn("Could not take a conversation up again", said(err)))
        return now()
      }
      try {
        // Its history comes in the first moments of a load; the rest is the agent's program
        // starting (seconds, with Claude Code). Shown as soon as it has come, and read once more
        // when the load ends (the last turn may be closed only then).
        const whole = attach(c)
        const early = await Promise.race([whole.then(() => false), replayed(c)])
        if (early) {
          const again = () => convs.get(id) === c && emit({ type: "resync", session: id })
          void whole.then(again, again)
          return now()
        }
        await whole
      } catch (err) {
        // Not read again (the agent can't now): what was shown of it stays, with why under it.
        if (!c.items.length || convs.get(id) !== c) throw err
        const why: ChatItem = { kind: "marker", id: `unread_${id}`, time: Date.now(), tone: "error", text: clip(`${name} can't open this conversation again now: ${said(err)}`, 400) }
        return { items: [...copy(c.items), why], permissions: [], questions: [] }
      }
      return {
        items: copy(c.items),
        permissions: [...permissionsPending.values()].filter((p) => p.session === id).map((p) => p.ask),
        questions: [...questionsPending.values()].filter((q) => q.session === id).map((q) => q.question),
        ...(c.context ? { context: { ...c.context } } : {}),
      }
    },

    async replyPermission(_session, id, decision) {
      const pending = permissionsPending.get(id)
      if (!pending) throw new Error("That request is no longer waiting.")
      const by = (...kinds: string[]) => kinds.map((k) => pending.options.find((o) => o.kind === k)).find(Boolean)
      const option = decision === "always" ? by("allow_always", "allow_once") : decision === "once" ? by("allow_once", "allow_always") : by("reject_once", "reject_always")
      pending.resolve(option ? { outcome: { outcome: "selected", optionId: str(option.optionId) } } : { outcome: { outcome: "cancelled" } })
    },

    async answerQuestion(_session, id, answer) {
      const pending = questionsPending.get(id)
      if (!pending) throw new Error("That question is no longer waiting.")
      pending.resolve(answer)
    },

    async dismissQuestion(_session, id) {
      questionsPending.get(id)?.resolve(undefined)
    },

    lost(id) {
      const k = ledger.sessions[id]
      const ids = k?.lost ?? []
      if (k?.lost) {
        delete k.lost
        save()
      }
      return ids
    },

    listen(on) {
      listener = on
      closed = false
      // Another computer that can't be reached: the agent works on there, and nothing of it is
      // lost; the window says so, and notes wait.
      const unreach = machine.onReach?.((r) => {
        if (listener !== on) return
        if (r.status === "down") emit({ type: "connection", state: { status: "offline", url: url(), error: r.error, away: true } })
        else if (proc) emit({ type: "connection", state: { status: "online", url: url(), version: version() } })
      })
      emit({ type: "connection", state: { status: "connecting", url: url() } })
      clearInterval(idleTimer)
      idleTimer = setInterval(letGoIdle, timing.idleSweep)
      idleTimer.unref()
      void ensure().then(
        () => emit({ type: "connection", state: { status: "online", url: url(), version: version() } }),
        (err) => {
          emit({ type: "connection", state: { status: "offline", url: url(), error: err instanceof Error ? err.message : said(err), retry: true, ...signedOut(err) } })
          restartLater()
        },
      )
      return () => {
        if (listener !== on) return
        listener = undefined
        closed = true
        opts.variants?.close()
        unreach?.()
        clearTimeout(retryTimer)
        clearInterval(idleTimer)
        // What was with the agent, or waiting for it, will not finish: said once, next time.
        for (const c of convs.values()) {
          const ids = [...(c.running ? [c.running.id] : []), ...c.queue.map((q) => q.id)]
          const k = ledger.sessions[c.id]
          if (ids.length && k) k.lost = [...new Set([...(k.lost ?? []), ...ids])]
        }
        const p = proc
        proc = undefined
        p?.transport.kill()
        save(true)
      }
    },
  }

  /** What `steer` does: the message joins the turn under way. False when the turn had ended
   *  meanwhile, or the agent would not: it is then queued as any other. */
  async function steer(c: Conv, q: Queued): Promise<boolean> {
    let res: Raw
    try {
      res = await call("_session/steering", { sessionId: c.id, prompt: blocks(q), _meta: { steering: { idleBehavior: "promptRequired" } } })
    } catch (err) {
      warn("The agent would not take a message into the turn under way; it waits instead", said(err))
      return false
    }
    if (res.outcome !== "injected") return false
    const k = kept(c.id)!
    const now = Date.now()
    k.sent.push({ id: q.id, key: textKey(q.text), time: now })
    save()
    // The rest of the turn is the answer to it: it goes below it. Where the agent puts it is its
    // own to say, and a re-read from a new process shows that (OpenCode puts it after the step
    // it was given during, so that step's last words move above it).
    c.items.push(user(c.id, q.id, now, q.text, pictures(q.files), false))
    chat({ type: "item", session: c.id, item: copy(c.items.at(-1)!) })
    const before = c.turn && c.items.find((i) => i.id === c.turn!.assistant)
    if (before?.kind === "assistant") upsert(c, { ...before, done: true, ended: now }, true)
    const was = c.turn && k.sent.find((x) => x.id === c.turn!.user)
    if (was) was.ended = now
    const open = c.turn?.open
    const written = before?.kind === "assistant" ? before.parts.find((p) => p.key === open?.key) : undefined
    c.tail = before && open?.message && (written?.kind === "text" || written?.kind === "reasoning") ? { item: before.id, key: open.key, kind: written.kind, message: open.message } : undefined
    const model = currentModel(c)
    const pics = pictures(q.files).length > 0
    c.turn = defined({ user: q.id, assistant: `a_${q.id}`, time: now, ordinal: { text: 0, reasoning: 0 }, model })
    if (model) k.sent.at(-1)!.model = model
    if (pics && (promptCaps.image !== true || (model && facts?.get(model)?.images === false))) unseen(c, q.id, model)
    return true
  }

  return backend
}

// ── tool calls ──────────────────────────────────────────────────────────────────────────────────

/** A command as an agent's shell tool has it in its input. */
function commandOf(input: Raw): string | undefined {
  const c = input.command ?? input.cmd
  if (typeof c === "string") return c
  if (Array.isArray(c)) return c.filter((x) => typeof x === "string").join(" ")
  return undefined
}

const relative = (p: string, dir: string | undefined) => (dir && p.startsWith(dir + "/") ? p.slice(dir.length + 1) : p)

function diffs(content: unknown, dir: string | undefined): FileChange[] | undefined {
  const out = list(content).flatMap((raw) => {
    const d = rec(raw)
    const p = str(d.path)
    if (d.type !== "diff" || !p || typeof d.newText !== "string") return []
    return [unifiedPatch(relative(p, dir), str(d.oldText) ?? (d.oldText === null ? null : undefined), d.newText)]
  })
  return out.length ? out : undefined
}

/** A tool call as the chat shows it, from everything its updates said so far. */
export function toolPart(key: string, raw: Raw, dir: string | undefined): ChatPart {
  const kind = str(raw.kind) ?? ""
  const input = rec(raw.rawInput)
  const where = str(rec(list(raw.locations)[0]).path) ?? str(input.path) ?? str(input.file_path) ?? str(input.filePath)
  const status = TOOL_STATUS[str(raw.status) ?? ""] ?? "pending"
  let title: string | undefined
  if (kind === "edit" || kind === "delete" || kind === "move") title = where && `edit ${relative(where, dir)}`
  else if (kind === "execute") title = commandOf(input)?.trim().split("\n", 1)[0]?.trim()
  else if (kind === "read") title = where && `read ${relative(where, dir)}`
  title ||= (str(raw.title) ?? "").replaceAll(dir ? dir + "/" : "\u0000", "").trim().split("\n", 1)[0] || str(raw.name) || kind || "tool"
  const texts = list(raw.content).flatMap((c) => {
    const block = rec(rec(c).content)
    return rec(c).type === "content" && block.type === "text" ? (str(block.text) ?? []) : []
  })
  const output = rec(raw.rawOutput)
  let detail = texts.join("\n") || (typeof raw.rawOutput === "string" ? raw.rawOutput : (str(output.output) ?? str(output.stdout) ?? ""))
  // The end of a command's output says how it went; for everything else the start says what it is.
  if (detail.length > DETAIL_MAX) detail = kind === "execute" ? "…" + detail.slice(-DETAIL_MAX) : detail.slice(0, DETAIL_MAX) + "…"
  return defined({
    kind: "tool",
    key,
    name: TOOL_NAME[kind] ?? str(raw.name) ?? (kind || "tool"),
    status,
    title: clip(title, 80),
    detail: status === "error" ? undefined : detail || undefined,
    changes: diffs(raw.content, dir),
    error: status === "error" ? clip(detail || str(output.error) || "failed", 2000) : undefined,
  }) as ChatPart
}

// ── the agent's computer's folders, files and repository ───────────────────────────────────────

async function listFolders(m: Machine, dir: string): Promise<DirEntry[]> {
  let entries: Awaited<ReturnType<Machine["readdir"]>>
  try {
    entries = await m.readdir(dir)
  } catch (err) {
    const e = rec(err)
    // Words the controller knows (folderExists): a folder that is not there.
    if (e.code === "ENOENT" || e.code === "ENOTDIR") throw Object.assign(new Error(`Directory not found: ${dir}`), { status: 404 })
    throw new Error(`Can't read ${dir}: ${str(e.code) ?? said(err)}`)
  }
  const isDir = (p: string) => m.stat(p).then((s) => s.kind === "dir", () => false)
  const kept = await Promise.all(entries.map(async (e) => e.kind === "dir" || (e.kind === "link" && (await isDir(m.path.join(dir, e.name))))))
  const folders = entries.filter((_, i) => kept[i]).map((e) => ({ name: e.name, path: m.path.join(dir, e.name) }))
  const hidden = (e: DirEntry) => e.name.startsWith(".")
  return folders.sort((a, b) => Number(hidden(a)) - Number(hidden(b)) || a.name.localeCompare(b.name))
}

/** A file or folder a mention can name, with what a search looks at worked out once. */
type Findable = { path: string; kind: "file" | "folder"; lower: string; base: string }

/** Per machine: the same path on two computers is two folders. */
const fileLists = new WeakMap<Machine, Map<string, { at: number; files: Promise<Findable[]> }>>()
const SKIPPED = new Set(["node_modules", ".git", "dist", "build", ".next", ".turbo", ".cache", "target", "vendor", ".venv"])

/** The folder's folders, then its files, relative: what git tracks or would (ignored ones left out), else a walk
 *  that skips what is never source. Kept a few seconds: a mention is typed a letter at a time. */
function filesOf(m: Machine, dir: string): Promise<Findable[]> {
  let lists = fileLists.get(m)
  if (!lists) fileLists.set(m, (lists = new Map()))
  const known = lists.get(dir)
  if (known && Date.now() - known.at < FILES_FRESH_MS) return known.files
  // git's 16 MiB at most (some 300,000 names): over ssh its answer is one message, which a line
  // of the helper's wire takes whole (LINE_MAX, shared/wire.ts); more falls back to the walk.
  const files = git(m, dir, ["ls-files", "-co", "--exclude-standard", "-z"])
    .then((out) => out.split("\0").filter(Boolean).slice(0, FILES_MAX))
    .catch(async () => {
      const out: string[] = []
      const walk = async (rel: string) => {
        if (out.length >= FILES_MAX) return
        let entries: Awaited<ReturnType<Machine["readdir"]>>
        try {
          entries = await m.readdir(rel ? m.path.join(dir, rel) : dir)
        } catch {
          return
        }
        for (const e of entries) {
          const p = rel ? `${rel}/${e.name}` : e.name
          if (e.kind === "dir") !SKIPPED.has(e.name) && !e.name.startsWith(".") && (await walk(p))
          else if (e.kind === "file") out.push(p)
          if (out.length >= FILES_MAX) return
        }
      }
      await walk("")
      return out
    })
    .then(findables)
  lists.set(dir, { at: Date.now(), files })
  if (lists.size > 8) lists.delete(lists.keys().next().value!)
  return files
}

function findables(files: string[]): Findable[] {
  const folders = new Set<string>()
  for (const f of files) for (let at = f.indexOf("/"); at > 0; at = f.indexOf("/", at + 1)) folders.add(f.slice(0, at))
  const of = (path: string, kind: Findable["kind"]): Findable => {
    const lower = path.toLowerCase()
    return { path, kind, lower, base: lower.slice(lower.lastIndexOf("/") + 1) }
  }
  return [...Array.from(folders, (p) => of(p, "folder")), ...files.map((p) => of(p, "file"))]
}

async function findFiles(m: Machine, dir: string, query: string): Promise<MentionOption[]> {
  const q = query.trim().toLowerCase()
  const score = (e: Findable) => {
    if (!q) return 3
    if (e.base === q) return 0
    if (e.base.startsWith(q)) return 1
    if (e.base.includes(q)) return 2
    if (e.lower.includes(q)) return 3
    return -1
  }
  // Only the best few are kept, in order, as the list is read: sorting every match to show
  // FIND_LIMIT of them held the main process for 100 ms a letter in a repo of 50,000 files.
  const best: Array<{ e: Findable; s: number }> = []
  for (const e of await filesOf(m, dir)) {
    const s = score(e)
    if (s < 0) continue
    const before = (b: { e: Findable; s: number }) => (s - b.s || e.path.length - b.e.path.length || e.path.localeCompare(b.e.path)) < 0
    if (best.length === FIND_LIMIT && !before(best[FIND_LIMIT - 1]!)) continue
    let at = best.length
    while (at > 0 && before(best[at - 1]!)) at--
    best.splice(at, 0, { e, s })
    if (best.length > FIND_LIMIT) best.pop()
  }
  return best.map(({ e: { path, kind } }) => {
    const cut = path.lastIndexOf("/")
    return defined({ kind, id: path, label: path.slice(cut + 1), detail: cut > 0 ? path.slice(0, cut) : undefined })
  })
}
