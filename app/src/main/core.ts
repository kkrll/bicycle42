// Bicycle42, the controller: the app without a window.
//
// It owns the one piece of state the rest of the app looks at (AppState) and connects four parts
// that know nothing of each other:
//
//   page.ts      the site under review, a native view with the overlay injected
//   review.ts    the notes of a site and their status
//   acp.ts       the agent: one the app runs over ACP (Claude Code, Codex, Antigravity,
//                OpenCode, …), on this computer or on another one over ssh (ssh.ts: its
//                Machine, machine.ts)
//   store.ts     settings and notes on disk
//
// Flow of a note:  overlay → "note" → screenshot → prompt → backend queue → inbox/run events →
// note status → pins on the page and rows in the window.
//
// One site (a page origin in the repo that is open) maps to one folder and has its own notes.
// The open conversation, the "background" one beside it for alt+Enter notes, and the pinned
// ones are the project's (the folder's: `projectOf`), whichever of its addresses the page is at.
// The same origin in another repo is another site (`placeOf`). A note remembers the
// conversation it was sent to, so switching conversations never moves an older note's status.
//
// Nothing here is Electron's. `createCore(host)` is given what the shell around it has (`Host`:
// a folder, a way to tell the window, a dialog, a log) and the page once there is
// one (`attach`), and gives back what the shell passes on (`Core`: the window's commands, its
// state, the conversation's pictures). index.ts is that shell; the tests are another
// (test/stubs/host.ts). All of the controller's state is inside one call of createCore.
import { remoteVariantBridge } from "./remote-mcp"
import { variantBridge } from "./variant-bridge"
import { createVariantTimings } from "./variant-timing"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { notePrompt, noteWords, TEMPLATES } from "../../../overlay/prompt.js"
import { createAcp, needsSignIn, type Acp, type AcpOptions, type Transport } from "./acp"
import { customName, KNOWN_AGENTS, localAgent, localAgents, prepareStart, splitCommand, type StartPrefs } from "./agents"
import { commitPrompt, parseAsk, splitTold, startPrompt, takeBackPrompt, toldLine } from "./asks"
import type {
  AgentInfo,
  AppState,
  Backend,
  BoardPane,
  BoardTakes,
  PageSize,
  BackendEvent,
  CommandResult,
  ChatEvent,
  ChatItem,
  CaptureKind,
  ChatMarker,
  Checkpoint,
  Commands,
  CommandName,
  ConnectionState,
  ContextUse,
  Device,
  FileChange,
  Lane,
  Mention,
  MentionOption,
  ModelInfo,
  ModelRef,
  NoteFocus,
  Pane,
  PanelMessage,
  PermissionAsk,
  PhoneSurround,
  PromptFile,
  Question,
  SendOptions,
  ProjectInfo,
  Harness,
  Rect,
  Repo,
  ServerInfo,
  SessionSummary,
  SlashCommand,
  TakeBackWay,
  UpdateInfo,
} from "../shared/types"
import { BOARD_FRAMES, BOARD_ROWS, CAPTURE_KINDS, COMPARE_WIDTHS, HOSTED_PANES, PHONE, PHONE_WIDEST, ZOOMS, boardShowOf, compareWays, frameSize, pageWays, phoneOf, takePanes, viewportOf, zoomStep } from "../shared/types"
import type { Board } from "./board"
import { noteImages, notePicture, type Frame } from "./images"
import { isPlaceholder, placeholderTitle, titleFrom } from "./naming"
import { parseNote } from "./chat-items"
import type { HeldDownload, Page, PageMessage } from "./page"
import { REVIEW_VERSION, createReview, imageUri, pageNote, type PageNote, type Review } from "./review"
import { createOutbox, type Outgoing } from "./outbox"
import { createShots } from "./shots"
import { createTurnPictures, samePage, settledCapture } from "./turn-pictures"
import { createPictures } from "./pictures"
import { thisMachine, type Machine } from "./machine"
import { siteAt } from "./site-address"
import { checkHost, connectSsh, ownerOf, type RemoteMachine } from "./ssh"
import { opsOf } from "./ops"
import { createSnapshots, EMPTY_TREE, Refused, type Restore, type Reversal, type Snapshots, type Turn } from "./snapshots"
import { createStore, type Project, type SavedServer, type Settings } from "./store"
import { git as repoGit } from "./vcs"
import { findZed, projectFile, sourceLines, type openZed } from "./zed"
import { createTakes, MAX_TAKES, type TakeAgent } from "./takes"
import { createFlows } from "./flow"
import { FLOW_PAGE_WIDTH } from "../shared/flow"

type Level = "info" | "warn" | "error"

/** What goes to the window by itself, by stream: `Bridge`'s onState, onChat and onNoteFocus. */
export type Emitted = { state: AppState; chat: ChatEvent; note: NoteFocus; panel: PanelMessage }

/** What the controller needs of the shell it runs in. */
export type Host = {
  openZed?: typeof openZed
  /** The folder settings, notes, and what unfinished notes send are kept in. */
  dataDir: string
  /** The app's own version (app.getVersion()): told to the agents as the app they speak to. */
  version?: string
  /** To the window. With no window to tell, nothing happens. */
  emit<K extends keyof Emitted>(stream: K, value: Emitted[K]): void
  /** Something the person has to be told before they go on, in a dialog of its own. */
  dialog(box: { type: "warning"; message: string; detail: string }): void
  /** The system's Save dialog, for a file named `name` (in the person's Downloads folder to
   *  begin with): the file they chose, or undefined when they cancelled it. */
  saveDialog(name: string): Promise<string | undefined>
  /** The panes this shell's window draws itself. Without it, HOSTED_PANES (shared/types.ts). */
  docks?: readonly Pane[]
  /** The design tool's extension pressed on the page (extensions.ts): rejects with a sentence
   *  for the person. Without it, the window shows no such buttons. */
  capture?(kind: CaptureKind): Promise<void>
  /** That tool's extension taken out of the page's session (its button switched off). */
  uncapture?(kind: CaptureKind): void
  /** The newer release of the app the shell knows of, if any (update.ts); it says `refresh` when
   *  that changes. */
  update?(): UpdateInfo | undefined
  /** Restarts into it, or opens its release page: rejects with a sentence for the person. */
  installUpdate?(): Promise<void>
  /** For tests: the agent a command names, reached in this process instead of started (an agent
   *  on this computer only). */
  agentTransport?(command: string[]): Transport
  /** Makes the board (board.ts): these panes live, in the page's session. Without it, there is
   *  no board (openBoard says so). */
  board?(panes: BoardPane[], opts: { partition: string; scroll?: number; discover?: boolean; onChange(): void; onKey(key: "close"): void }): Board
  log(level: Level, msg: string, data?: unknown): void
}

/** For tests: the time, for what goes by the day (`sitting`). */
export const clock = { now: () => Date.now() }
/** A conversation is a day's: the day turns at four in the morning, not at midnight, so work
 *  that runs past midnight stays one conversation. The day a time is in, as a number that grows. */
const DAY_TURNS_AT = 4
export function dayOf(time: number): number {
  const d = new Date(time - DAY_TURNS_AT * 3_600_000)
  return d.getFullYear() * 10_000 + d.getMonth() * 100 + d.getDate()
}

/** What the shell has of the controller. */
export type Core = {
  /** What the window may ask for (`Commands` in shared/types.ts). */
  commands: { [K in CommandName]: (...args: Parameters<Commands[K]>) => ReturnType<Commands[K]> | Promise<ReturnType<Commands[K]>> }
  /** One of them by name, as the window's bridge asks: a name that is not a command, or a
   *  command that fails, rejects with one sentence for the person at the screen. */
  invoke(name: string, args: unknown): Promise<unknown>
  snapshot(): AppState
  /** Something of the shell's own that the window is told of changed (Host.update). */
  refresh(): void
  /** The window asks for the open conversation: a "reset" follows on the chat stream. */
  chat(): void
  /** One of the conversation's pictures, by its b42-img: address (pictures.ts). */
  picture(url: string): Promise<Response>
  /** What the page is made with: where its overlay's messages go, and its changes of state. */
  pageEvents: {
    onMessage(msg: PageMessage): void
    onChange(): void
    /** The page started a download and holds it (page.ts): the window asks what becomes of it. */
    onDownload(download: HeldDownload): void
    /** One asked about ended before it was answered. */
    onDownloadGone(download: HeldDownload): void
  }
  /** The page under review, once the shell has made it; `detach` when it is gone. */
  attach(page: Page): void
  detach(): void
  /** The address the page was last at ("" for none): what the shell loads first. */
  lastUrl(): string
  /** The page's session (an Electron partition's name) for the computer of the saved agent:
   *  what the shell makes the page in, so it is in the right one before anything loads. */
  partition(): string
  /** Where the window last put the page, if a rectangle was kept: the shell lays the page out
   *  there while it loads, hidden, before the window can say where it goes. */
  lastPageBounds(): Rect | undefined
  /** The app window's zoom, 1 at 100%: what the window's CSS pixels are in the page view's. */
  zoom(): number
  /** mod+= / mod+- / mod+0: the zoom one step in, out, or back to 100%. Returns the new one; the
   *  shell zooms the window to it (its webContents), the page view is placed by it from here. */
  stepZoom(dir: "in" | "out" | "reset"): number
  /** Once the window and the page are there: starts the saved agent, and says what the person
   *  has to know first. */
  start(): void
  /** Before the app quits: ends the agent and writes what changed. Resolves once
   *  what is written in the background (what notes send, their pictures) is on disk. May be
   *  called again. */
  dispose(): Promise<void>
}

/** The backend in use: an ACP agent, with what the controller asks of it beyond the contract
 *  (its pictures, the messages its process lost). */
type Client = Acp

/** Errors meant for the person at the screen; anything else gets a generic prefix. */
const say = (err: unknown) => (err instanceof Error ? err.message : String(err))
/** An offline state's `signIn` when the agent could not start for want of one (as acp's). */
const signedOut = (err: unknown, command: string | undefined) => (needsSignIn(err) ? { signIn: command ? { command } : {} } : {})

/** A board's frames as the window asked for them, checked: web addresses (http:// added when
 *  there is no scheme), sane widths, BOARD_FRAMES at most. Their rows are the controller's to
 *  say. Throws a sentence for one that is not. */
export function boardPanes(raw: unknown): BoardPane[] {
  if (!Array.isArray(raw)) throw new Error("The board takes a list of panes.")
  return raw.slice(0, BOARD_FRAMES).map((x: unknown, i) => {
    const p = (x ?? {}) as Partial<Record<keyof BoardPane, unknown>>
    let address = typeof p.address === "string" ? p.address.trim() : ""
    // ("localhost:5173" reads as a scheme of its own: only an address with "//", or one of a
    // scheme that is no host's, is taken as it is.)
    if (address && !/^[a-z][a-z0-9+.-]*:\/\//i.test(address) && !/^(javascript|data|file|about|blob|mailto|view-source):/i.test(address)) address = `http://${address}`
    let ok = false
    try {
      ok = /^https?:$/.test(new URL(address).protocol)
    } catch {}
    if (!ok) throw new Error(`Pane ${i + 1} has no web address.`)
    const width = typeof p.width === "number" && Number.isFinite(p.width) ? Math.round(Math.min(3840, Math.max(240, p.width))) : undefined
    const theme = p.theme === "light" || p.theme === "dark" ? p.theme : undefined
    const label = typeof p.label === "string" && p.label.trim() ? p.label.trim().slice(0, 60) : `Pane ${i + 1}`
    return { label, address, ...(width ? { width } : {}), ...(theme ? { theme } : {}) }
  })
}

/** The size `b42.viewport.set` asked for, checked: the width as text, the height left out for a
 *  usual one at that width (frameSize). Exported for the tests. */
export function viewportSize(width: unknown, height: unknown): PageSize {
  const side = (n: unknown, name: string) => {
    if (typeof n !== "number" || !Number.isInteger(n) || n < 240 || n > 3840) throw new Error(`b42.viewport.set: ${name} must be a whole number from 240 to 3840.`)
    return n
  }
  const w = side(typeof width === "string" && /^\d{3,4}$/.test(width) ? Number(width) : undefined, "width")
  return { width: w, height: height === undefined ? frameSize({ width: w }).height : side(height, "height") }
}

/** The board's frames, row by row: what was asked for first (`{ takes: true }`: the ready takes,
 *  as the row of takes; a list: a row of its own), the open page four ways, then the ready takes
 *  (unless they came first). Exported for the tests. */
export function boardRows(asked: BoardPane[] | BoardTakes, four: BoardPane[], ready: BoardPane[]): BoardPane[] {
  const takes = ready.map((p) => ({ ...p, row: BOARD_ROWS.takes }))
  if (!Array.isArray(asked)) return [...takes, ...four]
  return [...asked.map((p) => ({ ...p, row: BOARD_ROWS.chosen })), ...four, ...takes]
}

/** The window asked for the takes' row (`{ takes: true }`), not a list. */
const isBoardTakes = (x: unknown): x is BoardTakes => typeof x === "object" && x !== null && !Array.isArray(x) && (x as { takes?: unknown }).takes === true

export function createCore(host: Host): Core {
  const { log } = host
  const host_ = host
  const store = createStore(host.dataDir, { log })
  retireServers()
  fromPlaces()
  const noteShots = createShots(host.dataDir, log)
  /** What each unfinished note sends, on disk: a note waiting its turn, or one to retry, outlives a restart. */
  const outboxFiles = createOutbox(host.dataDir, log)
  /** How long each /variants note takes, on this computer only. */
  const timings = createVariantTimings({
    dir: host.dataDir,
    log,
    look: async () => page?.variantsSeen?.(),
    note(id) {
      const s = noteSite(id)
      const row = s?.review.rows().find((r) => r.id === id)
      if (!s || !row) return undefined
      const session = s.review.note(id)?.session
      return {
        status: row.status === "done" ? "done" : row.status === "failed" ? (row.stopped ? "stopped" : "failed") : "waiting",
        asking: !!session && heldSessions().has(session),
        online: connection.status === "online",
      }
    },
  })
  /** The computer the agent in use works on: this one, or another reached over ssh. Its folders
   *  are what `localDir` looks at, its files what the app's own history keeps. */
  let machine: Machine = thisMachine()
  /** The app's own file history of each folder (snapshots.ts), one per computer: this one's
   *  under the data folder, another's on it (ssh.ts). */
  const histories = new Map<Machine, Snapshots>()
  const snapshotsOf = (m: Machine): Snapshots => {
    let made = histories.get(m)
    // Another computer's under this install's own id there: two installs of the app (a laptop
    // and a desktop) working in one folder there each keep theirs, and never write over the other's.
    if (!made)
      histories.set(
        m,
        (made = m.local
          ? createSnapshots(host.dataDir, { log })
          : // The git side done by the helper there, one call each (ops.ts).
            // (Swept there too: this install's own shadows, and those from before each install
            // had a folder of its own, which nothing uses any more.)
            createSnapshots(host.dataDir, {
              log,
              shadows: opsOf(m).shadows(m.path.join(m.home, ".bicycle42", "snapshots", (m as RemoteMachine).owner)),
              sweep: { machine: m, roots: [m.path.join(m.home, ".bicycle42", "snapshots", (m as RemoteMachine).owner), m.path.join(m.home, ".bicycle42", "snapshots")] },
            })),
      )
    return made
  }
  let snapshots = snapshotsOf(machine)
  /** Other computers connected to over ssh, by host as typed: one connection (and one helper
   *  there) each, whichever of its agents is in use. */
  const remotes = new Map<string, Promise<RemoteMachine>>()
  function remoteOf(host: string): Promise<RemoteMachine> {
    let m = remotes.get(host)
    if (!m) {
      m = connectSsh({ host, dataDir: host_.dataDir, log, onStep: (text) => ((sshStep = { host, text }), push()) })
      remotes.set(host, m)
      // Not connected: the next try starts over.
      m.catch(() => remotes.delete(host))
      // Connected or not, no step is under way.
      void m.then(
        () => undefined,
        () => undefined,
      ).finally(() => {
        if (sshStep?.host === host) (sshStep = undefined), push()
      })
    }
    return m
  }
  /** The step a connection to another computer is at, while one is made. */
  let sshStep: { host: string; text: string } | undefined
  /** The step a known agent being started is at, when it has one to say (its adapter installed). */
  let agentStep: { agent: string; host?: string; text: string } | undefined
  /** Lets go of another computer no agent in use is on: its connection and forwards end. */
  function letGo(m: Machine) {
    if (m.local || m === machine) return
    for (const [h, p] of remotes) void p.then((r) => r === m && (remotes.delete(h), void r.close()), () => undefined)
  }
  /** The page's session for a computer's sites (an Electron partition, `persist:` so a login on
   *  a site survives a restart). This computer's are in the one every site was in before
   *  computers had their own, so the logins there stay. Each other computer has one of its own,
   *  named by its host as typed and this install's id: its sites are forwarded to this
   *  computer's 127.0.0.1, often at the port another computer's had, and an origin's storage,
   *  cookies and service workers would otherwise be the other computer's site's. */
  function partitionOf(where?: string): string {
    if (!where) return "persist:review"
    return `persist:review-${crypto.createHash("sha256").update(`${where}\0${ownerOf(host.dataDir)}`).digest("hex").slice(0, 16)}`
  }
  /** The page is put in the session of the computer `m`'s sites: when that is another than the
   *  one it is in, the page is made again there, with nothing loaded (page.ts). */
  const sessionFor = (m: Machine) => {
    const moved = page?.setPartition(partitionOf(m.local ? undefined : (m as RemoteMachine).host)) ?? false
    // Nothing of a site of one session is shown in another: the board's panes go with it.
    if (moved && board) (closeBoardNow(), push())
    return moved
  }

  /** The address an agent on another computer said its site is at, opened here: a port on its
   *  loopback is forwarded over the ssh connection to one on this computer's 127.0.0.1 (the same
   *  number when it is free here), which is what the page opens, never `localhost` (a server of
   *  this computer's on [::1] would answer it first). The two ports are kept (settings.forwards).
   *  Any other address is not that computer's (site-address.ts): undefined, and the reviewer is
   *  asked. Throws a sentence when it can't be forwarded: the address as the agent said it would
   *  open this computer's own site, if any. An agent on this computer: the address as it is. */
  async function hereFor(address: string): Promise<string | undefined> {
    const m = machine
    if (m.local || !("forward" in m)) return address
    const r = m as RemoteMachine
    const at = siteAt(address)
    if (at.on !== "computer") return undefined
    const { port, there } = at
    let local: number
    try {
      local = await r.forward(port, there)
    } catch (err) {
      throw new Error(`The site on ${r.host} (port ${port}) can't be opened here: ${say(err)}`)
    }
    store.update((s) => void ((s.forwards ??= {})[r.host] = { ...s.forwards[r.host], [String(local)]: { port, host: there } }))
    const u = new URL(address)
    u.hostname = "127.0.0.1"
    u.port = String(local)
    return u.toString().replace(/\/$/, address.endsWith("/") ? "/" : "")
  }
  /** What a local address opens on the computer of the agent in use: the port there it was
   *  forwarded from, when it is one of its sites (hereFor). */
  function forwardedAt(url: string): { local: number; port: number; host: string } | undefined {
    const m = machine
    if (m.local || !("forward" in m) || !url) return undefined
    try {
      const u = new URL(url)
      if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") return undefined
      const known = store.settings().forwards?.[(m as RemoteMachine).host]?.[u.port]
      return known && { local: Number(u.port), ...known }
    } catch {
      return undefined
    }
  }
  /** A site of the agent's computer that could not be opened here, said where the page would be
   *  (its "Try again" forwards it again). The page itself shows nothing meanwhile. */
  let blocked: { url: string; error: string; again(): Promise<void> } | undefined
  /** An address an agent on another computer said its site is at that is not on that computer:
   *  offered to the reviewer, never opened by itself (hereFor). */
  let elsewhere: { url: string; computer: string } | undefined
  /** A download the page started, held until the reviewer answers (`AppState.page.download`):
   *  one at a time. `at` is the origin of the page it was asked on: once the page is at another
   *  origin (or none), it is not answered; a move within the site (a link, a pushState, another
   *  query) keeps it, since a site often goes on to a "thanks" page as its download starts.
   *  `choosing` while the Save dialog is open for it. */
  let download: { id: string; held: HeldDownload; at: string; choosing?: true } | undefined
  /** The id of a held download that ended by itself while its Save dialog was open (the site
   *  dropped it, or the disk failed): its dialog says that, not that the page did something. */
  let downloadGone: string | undefined
  const pageAt = () => originOf(page?.state().url ?? "") ?? ""
  /** Downloads saved and still coming (`AppState.page.saving`): how much has come, until each
   *  is in place or has failed. `cancelled` once the reviewer stopped it (no dialog then). */
  const saving = new Map<string, { held: HeldDownload; received: number; cancelled?: true }>()
  /** The download waiting is not saved: cancelled, and the line about it gone. */
  function dropDownload(why: string) {
    if (!download) return
    const { held } = download
    download = undefined
    held.cancel()
    log("info", `page: a download was not saved (${why})`, { site: held.site })
    push()
  }
  const hostIn = (address: string) => {
    try {
      return new URL(address).host
    } catch {
      return ""
    }
  }
  /** The last address written as the page's last (lastUrl), and the one it replaced. */
  let lastWrite: { url: string; before: string | undefined } | undefined
  function onDownload(held: HeldDownload) {
    // An address typed that turned out to be a download was written as the page's last as it
    // began to load; the page stayed where it was. Put back, or the next start would load the
    // download again, on an empty page, and ask again.
    const now = page?.state().url ?? ""
    const last = store.settings().lastUrl
    if (last && last !== now && lastWrite?.url === last && (now || hostIn(last) === held.site)) {
      const back = now || lastWrite.before
      store.update((s) => void (back ? (s.lastUrl = back) : delete s.lastUrl))
      lastWrite = undefined
    }
    // A second one while one waits takes its place: one line, never a stack of them.
    if (download) dropDownload("another took its place")
    downloadGone = undefined
    download = { id: crypto.randomUUID(), held, at: pageAt() }
    push()
  }
  /** What the line says of a download: who asked, from where, the file and its size. */
  const asked = (held: HeldDownload) => ({
    site: held.site,
    ...(held.frame ? { frame: true as const } : {}),
    ...(held.from ? { from: held.from } : {}),
    file: held.file,
    ...(held.size !== undefined ? { size: held.size } : {}),
  })
  function onDownloadGone(held: HeldDownload) {
    if (download?.held !== held) return
    downloadGone = download.id
    download = undefined
    push()
  }

  function block(url: string, error: string, again: () => Promise<void>) {
    log("warn", "can't open a site of the agent's computer", error)
    blocked = { url, error, again }
    page?.load("")
    push()
  }

  /** Set by `dispose`: what still waits to run in the background does not start. */
  let disposed = false

  /** Every note there is on disk, of every agent: the review files, read off the main thread and
   *  left as they are (store.ts reads the ones that are opened). Not those of the servers put
   *  aside (`retired`), which nothing reaches, nor of files moved aside. Undefined when that can't
   *  be said for sure: a file that can't be read, or from a newer version. */
  async function savedNotes(): Promise<{ id: string; status?: unknown }[] | undefined> {
    const { prefix, servers, retired } = store.settings()
    const spacePrefix = (x: { space?: unknown }) => (x.space as { prefix?: string } | undefined)?.prefix
    const live = new Set([prefix ?? "", ...(servers ?? []).map(spacePrefix)])
    const aside = new Set((retired ?? []).map(spacePrefix).filter((x) => x !== undefined && !live.has(x)))
    const dir = path.join(host.dataDir, "reviews")
    const out: { id: string; status?: unknown }[] = []
    try {
      for (const f of await fs.promises.readdir(dir).catch((err) => (err.code === "ENOENT" ? [] : Promise.reject(err)))) {
        if (!f.endsWith(".json")) continue
        // The key it was saved under (reviewKey): an agent's prefix, if it has one, and the place.
        if (aside.has(/^(?:srv_|r)[0-9a-z]+~/.exec(decodeURIComponent(f))?.[0] ?? "")) continue
        const text = await fs.promises.readFile(path.join(dir, f), "utf8")
        let data: { version?: unknown; notes?: unknown } | null
        try {
          data = JSON.parse(text)
        } catch {
          // Its notes are lost to the app: opened, it is moved aside.
          continue
        }
        if (typeof data?.version === "number" && data.version > REVIEW_VERSION) {
          log("warn", "a review is from a newer version; only old pictures of notes are cleaned up", { file: f, version: data.version })
          return undefined
        }
        for (const n of Array.isArray(data?.notes) ? data.notes : []) if (typeof n?.id === "string") out.push(n)
      }
      return out
    } catch (err) {
      log("warn", "can't read every saved note; only old pictures of notes are cleaned up", say(err))
      return undefined
    }
  }

  /** Removes the notes' pictures and what they send once they are a week old (SHOT_KEEP_DAYS), and
   *  what is of no note any more. In the background, a file at a time. A note still to be sent, or
   *  with the agent, keeps what it sends: where not every note is known (`savedNotes`), which those
   *  are can't be said, so nothing that is sent goes, and pictures go by age alone. Nothing at all
   *  goes when a newer version's files were met: this run changes nothing on disk. */
  async function sweepFiles() {
    if (store.readOnly) return
    // A note made from here on is not among those collected: its files are newer than this. (A
    // second to spare, for file times that lag the clock.)
    const now = Date.now() - 1000
    const saved = await savedNotes()
    // (A newer version's file may have been opened meanwhile.)
    if (disposed || store.readOnly) return
    const loaded = [...sites.values()].flatMap((s) => s.review.rows())
    const all = [...(saved ?? []), ...loaded]
    const known = saved && new Set([...all.map((n) => n.id), ...outbox.keys()])
    const waiting = new Set([...all.filter((n) => n.status !== "done" && n.status !== "failed").map((n) => n.id), ...outbox.keys()])
    const [shots, sent] = await Promise.all([
      noteShots.sweep({ keepIds: known, now }),
      known ? outboxFiles.sweep({ keepIds: waiting, knownIds: known, now }) : { removed: 0, freedBytes: 0 },
    ])
    if (shots.removedFiles || shots.removedTurns || sent.removed) log("info", "old pictures of notes, and what old notes sent, were removed", { ...shots, removedSent: sent.removed, freedBytes: shots.freedBytes + sent.freedBytes })
  }

  /** The conversation's pictures, served to the window by address (pictures.ts). A note's own
   *  first picture is on disk already; anything else comes from what the agent was sent, or said.
   *  The scheme is the app window's: the page's session does not know it. */
  const chatPictures = createPictures({
    dir: path.join(host.dataDir, "chat-pictures"),
    async local(src) {
      if (src.file !== 0) return undefined
      for (const s of sites.values()) {
        const note = s.review.byMessage(src.session, src.message)
        if (note?.pictures) return noteShots.bytes(note.id, "before")
      }
      return undefined
    },
  })
  /** An OpenCode server saved by an earlier version is no longer connected to: the app runs an
   *  agent instead, here or on another computer over ssh. It leaves the saved list with its
   *  password, before anything is opened. What was its own (its repo, sites and conversations, the
   *  space the settings' own fields hold while it is the one in use) is kept as it was under
   *  `retired`, and its notes files stay on disk; nothing reaches them. The next agent starts
   *  clean, under a prefix of its own. The connect screen says so once (`serversRetired`). */
  function retireServers() {
    // Read as an earlier version wrote it: a server there was { url, password } or { local: true }.
    type Loose = Record<string, unknown> & { id?: string }
    const s = store.settings() as unknown as { server?: Loose; servers?: Loose[]; current?: string }
    const isServer = (x: object) => !("agent" in x)
    const mine = s.servers?.find((v) => v.id === s.current)
    // The settings' own fields belong to the server in use, or to the last one used.
    const owns = mine ? isServer(mine) : !!s.server && isServer(s.server)
    if (!owns && !(s.server && isServer(s.server)) && !(s.servers ?? []).some(isServer)) return
    store.update((x) => {
      const bare = (v: object): Loose => Object.fromEntries(Object.entries(v).filter(([k]) => k !== "password"))
      const out = (x.servers ?? []).filter(isServer).map(bare)
      if (owns) {
        const space = { ...(x.folder ? { folder: x.folder } : {}), ...(x.lastUrl ? { lastUrl: x.lastUrl } : {}), ...(x.defaultModel ? { defaultModel: x.defaultModel } : {}), sites: x.sites, ...(x.projects ? { projects: x.projects } : {}), prefix: x.prefix ?? "" }
        const own = out.find((v) => v.id === x.current)
        if (own) own.space = space
        else out.push({ ...bare(x.server ?? {}), space })
        delete x.current, delete x.folder, delete x.lastUrl, delete x.defaultModel, delete x.projects
        x.sites = {}
        x.prefix = `r${Date.now().toString(36)}~`
      }
      if (x.server && isServer(x.server)) delete x.server
      x.servers = (x.servers ?? []).filter((v) => !isServer(v))
      x.retired = [...(x.retired ?? []), ...out]
      x.serversRetired = true
    })
    log("info", "OpenCode servers are no longer supported: the saved ones were put aside")
  }

  /** Settings from before the conversation was the project's, when each site had its own open
   *  conversation, background one and pins: each project takes the open conversation (and its
   *  background one) of its site seen last that had one, which is the one it would have opened
   *  on, and the pins of all of them. Every agent's, not only the one in use. */
  function fromPlaces() {
    const s = store.settings()
    const spaces = [s, ...(s.servers ?? []).flatMap((x) => (x.space ? [x.space] : []))]
    const old = (sp: { sites: Settings["sites"] }) => Object.values(sp.sites ?? {}).some((e) => e.session || e.bg || e.pinned)
    if (!spaces.some(old)) return
    store.update(() => {
      for (const sp of spaces.filter(old)) {
        const projects = (sp.projects ??= {})
        for (const e of Object.values(sp.sites).sort((a, b) => (b.seen ?? 0) - (a.seen ?? 0))) {
          const p = (projects[e.directory] ??= {})
          if (e.session) p.session ??= e.session
          if (e.session && e.bg) (p.bg ??= {})[e.session] ??= e.bg
          if (e.pinned) p.pinned = [...new Set([...(p.pinned ?? []), ...e.pinned])]
          delete e.session, delete e.bg, delete e.pinned
          if (!Object.keys(p).length) delete projects[e.directory]
        }
      }
    })
  }

  // ── state ───────────────────────────────────────────────────────────────────────────────────────

  /** `origin` is the site's place (placeOf): what its settings, notes and conversations are kept
   *  under. An address is `addressOf` it. */
  type Site = { origin: string; review: Review }

  let page: Page | undefined
  /** Where the window last put the page (CSS px), or null while it has it away. */
  let pageShownAt: Rect | null = null
  /** The board, while it is open (openBoard), and its id (new each time one opens: the window
   *  keys its canvas on it, and what it says of another board's canvas is not this one's). */
  let board: Board | undefined
  let boardId = ""
  let boards = 0
  /** The id of the board an agent opened to compare widths (b42.viewport.compare), if any. */
  let comparing: string | undefined
  /** What the window draws around a phone's screen (setPhoneSurround): the page's overlay paints it
   *  in the screen's bottom corners. Kept for a page made again. */
  let surround: PhoneSurround | undefined
  let backend: Client | undefined
  let unlisten: (() => void) | undefined
  let connection: ConnectionState = { status: "unconfigured" }
  let models: ModelInfo[] = []
  let agents: AgentInfo[] = []

  /** Every site visited since launch stays loaded, so notes still in flight on a site the reviewer
   *  navigated away from keep their status. */
  const sites = new Map<string, Site>()
  /** An agent's name is a label, not a description. */
  const SERVER_NAME_MAX = 60
  const SESSION_TITLE_MAX = 120
  let site: Site | undefined
  /** What the overlay on the page last said about itself: in canvas ("edit") or motion mode, the
   *  brush on. Not saved: the page remembers its own mode across a reload and says it again. */
  let pageMode = { canvas: false, motion: false, brush: false }
  /** Edit's unsent edits, as the page last said: shown in every mode. */
  let pageEdits = 0
  /** A design tool's extension being pressed (commands.capture): its button looks busy. */
  let capturing: CaptureKind | undefined
  /** The design tools whose buttons are on (Commands.setCapture): all but those switched off. */
  const capturesOn = (): CaptureKind[] => {
    const off = store.settings().captureOff
    return CAPTURE_KINDS.filter((k) => !(Array.isArray(off) && off.includes(k)))
  }
  /** Which site's notes an event for a conversation belongs to. Entries are never removed: a
   *  conversation the reviewer switched away from may still be finishing notes. */
  const owners = new Map<string, string>()

  let session: SessionSummary | null = null
  let sessions: SessionSummary[] = []
  const permissions = new Map<string, PermissionAsk>()
  const questions = new Map<string, Question>()

  /** The conversation the window shows. While its transcript loads, live events wait in `held`;
   *  `again` asks for one more read after this one (something was missed meanwhile; `whole`: more
   *  than new messages), and `counted` is the context's count that arrived meanwhile. */
  let chat: { session: string; held: ChatEvent[] | null; again: boolean; whole?: boolean; counted?: { context?: ContextUse } } | undefined

  /** What the context of the conversation on screen held at the agent's last finished step.
   *  Undefined when nothing has measured it. */
  let measured: { session: string; use: ContextUse } | undefined

  /** The open conversation's context for the window: the measurement, beside the window of the
   *  model the conversation is on. The agent sets aside a count made by another provider's
   *  model when it decides whether the context is full, so it is not shown either. */
  function contextShown(): AppState["context"] {
    // A conversation the agent names no model for runs on the default, as the pickers show it.
    const model = session?.model ?? defaultModel()
    if (!measured || !session || measured.session !== session.id) return undefined
    if (model && measured.use.providerID && measured.use.providerID !== model.providerID) return undefined
    const limit = measured.use.limit ?? (model && models.find((m) => m.providerID === model.providerID && m.id === model.id)?.context)
    return { used: measured.use.used, ...(limit ? { limit } : {}) }
  }

  /** What each unfinished note was sent with, so it can be sent again. `id` is the message id the
   *  agent knows it by: sending the same id twice queues it once, which makes a retry after a
   *  lost reply safe. Entries go when their note is done or removed. */
  const outbox = new Map<string, Outgoing>()

  /** What is saved of a place, whatever became of its folder. */
  const placeEntry = (place: string) => store.settings().sites[place]
  /** What is saved of a place that has a folder to work in. One whose folder is not on this
   *  agent (`missingFolder`) has none until a folder is chosen; its entry is kept as it is, and
   *  its project's conversation and what was pinned, since the folder may only be away. */
  const siteSettings = (origin: string) => {
    const entry = placeEntry(origin)
    return entry && entry.directory !== missingFolder ? entry : undefined
  }

  /** The conversations of the project a place works in (store.ts: Project): every address of
   *  the project has the same, so the conversation goes on wherever the page goes in it (another
   *  port, the live site, a sign-in page and back). Each address keeps its own notes. */
  const projectOf = (place: string) => {
    const entry = siteSettings(place)
    return entry ? store.settings().projects?.[entry.directory] : undefined
  }
  /** The project's open conversation, and the background one beside it. */
  const mainOf = (place: string) => projectOf(place)?.session
  const bgOf = (place: string) => {
    const p = projectOf(place)
    return p?.session ? p.bg?.[p.session] : undefined
  }
  /** Changes what is saved of a project, by its folder; what is left empty goes. */
  function setProject(directory: string, change: (p: Project) => void) {
    store.update((x) => {
      const p = ((x.projects ??= {})[directory] ??= {})
      change(p)
      if (p.bg && !Object.keys(p.bg).length) delete p.bg
      if (p.pinned && !p.pinned.length) delete p.pinned
      if (!Object.keys(p).length) delete x.projects[directory]
    })
  }
  /** The project whose open conversation, or whose open conversation's background one, `id` is,
   *  and which of the two: the lane the notes waiting for it are in. */
  function laneOf(id: string): { directory: string; lane: Lane } | undefined {
    for (const [directory, p] of Object.entries(store.settings().projects ?? {})) {
      if (p.session === id) return { directory, lane: "main" }
      if (p.session && p.bg?.[p.session] === id) return { directory, lane: "bg" }
    }
    return undefined
  }

  /** Where the app is before any page is open, once a repo is: a site of its own in every way
   *  but the address, so the agent can be talked to (and asked to start the site) from there.
   *  Each repo has its own, so its conversation is there when the repo is come back to. */
  const HOME = "b42:repo"
  /** The repo open in the app. Saved since it is chosen first; before that, the last site's folder. */
  function repoFolder(): string | undefined {
    const s = store.settings()
    if (s.folder) return s.folder
    const last = s.lastUrl ? originOf(s.lastUrl) : undefined
    return last ? s.sites[last]?.directory : undefined
  }
  /** A place's address: an origin, or none for a repo's own place. What follows the "#" in a
   *  place's name is a mark that tells it from the other projects' places at the address. */
  const addressOf = (place: string) => (place.startsWith(HOME) ? "" : place.split("#")[0]!)
  /** A name for a new place: never one that was used, since the place's notes are in a file of that name. */
  const newPlace = (address: string) => `${address || HOME}#${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
  /** The place `folder` has at an address, if it has been there. */
  function placeIn(folder: string, origin: string): string | undefined {
    return Object.entries(store.settings().sites).find(([place, entry]) => entry.directory === folder && addressOf(place) === origin)?.[0]
  }
  /** The site a page address belongs to: the address in the repo that is open, or the repo's own
   *  place while there is no page. One address is one project's site today and another's tomorrow
   *  (a port is whoever's dev server took it), so each project has a place of its own there, with
   *  its notes and conversation, and one more for when it has no page. A place is found by its
   *  folder and address, never by its name: the names without a mark are those of places made
   *  when an address had one place (and of a page opened before any repo was). */
  function placeOf(url: string): string | undefined {
    const origin = originOf(url)
    const folder = repoFolder()
    if (!folder) return origin
    return placeIn(folder, origin ?? "") ?? newPlace(origin ?? "")
  }
  /** The conversation asked to get the site running. It stays asked while no page works, so an
   *  address given after a question and its answer is opened too; `starting` until it first answers. */
  /** A repo that turned out not to be a folder where this agent works, until another is chosen. */
  let missingFolder: string | undefined
  let siteAsked: string | undefined
  let starting = false

  /** The agent in use, for its mark and name in the window (absent while none is set up). */
  function harness(): Harness | undefined {
    const s = store.settings()
    if (!s.server) return undefined
    // An agent saved before agents were kept apart is in the list only once it has started.
    return describe(s.servers?.find((x) => x.id === s.current) ?? s.server)
  }

  /** The name the agent in use goes by: the reviewer's, else its own. */
  function serverName(): string | undefined {
    const s = store.settings()
    if (!s.server) return undefined
    return s.server.name ?? s.servers?.find((x) => x.id === s.current)?.computer
  }

  /** The panes the window draws: what the overlay is told after every "state" (onPage). */
  const docks = host.docks ?? HOSTED_PANES
  const isPane = (name: unknown): name is Pane => docks.includes(name as Pane)
  const device = (): Device => (store.settings().device === "phone" ? "phone" : store.settings().device === "ds" ? "ds" : "desktop")
  /** How the page itself is laid out: under its design system's view, as a desktop's. */
  const layout = (d: Device): Device => (d === "phone" ? "phone" : "desktop")
  /** The app window's zoom, from disk: a step of ZOOMS, else 1. */
  const zoom = () => {
    const z = store.settings().zoom
    return typeof z === "number" && ZOOMS.some((s) => s === z) ? z : 1
  }
  /** The window says where things are in its CSS pixels; the page view is placed in the window's
   *  own (DIP): zoomed, the one is the other times the zoom. */
  const inWindow = (r: Rect): Rect => {
    const z = zoom()
    return z === 1 ? r : { x: r.x * z, y: r.y * z, width: r.width * z, height: r.height * z }
  }
  /** The ring round a phone's screen, as wide as the window draws it: the overlay draws its
   *  corners in the page view's pixels. */
  const surroundInView = (): PhoneSurround | undefined => surround && { ...surround, ring: surround.ring * zoom() }
  const phone = () => phoneOf(store.settings().phone)

  function snapshot(): AppState {
    const p = page?.state()
    const update = host.update?.()
    const review = site?.review
    const saved = site && siteSettings(site.origin)
    const model = defaultModel()
    const flow = flows.state()
    return {
      connection,
      ...(serverName() ? { serverName: serverName() } : {}),
      ...(store.settings().serversRetired ? { serversRetired: true as const } : {}),
      ...(sshStep ? { sshStep } : {}),
      ...(agentStep ? { agentStep } : {}),
      ...(harness() ? { harness: harness() } : {}),
      home: machine.home,
      ...(zoom() !== 1 ? { zoom: zoom() } : {}),
      page: {
        ...(p ?? { url: "", loading: false, canGoBack: false, canGoForward: false, hmr: false }),
        ...(blocked && !p?.url ? { url: blocked.url, error: blocked.error, loading: false } : {}),
        ...(elsewhere && !blocked && !p?.url ? { elsewhere } : {}),
        ...(download ? { download: { id: download.id, ...asked(download.held) } } : {}),
        ...(saving.size ? { saving: [...saving].map(([id, s]) => ({ id, file: s.held.file, received: s.received, ...(s.held.size !== undefined ? { size: s.held.size } : {}) })) } : {}),
        device: device(),
        phone: phone().id,
      },
      review: {
        enabled: review?.enabled ?? true,
        mode: !(review?.enabled ?? true) ? "preview" : pageMode.canvas ? "edit" : pageMode.motion ? "motion" : "notes",
        brush: (review?.enabled ?? true) && pageMode.brush,
        autoReload: review?.autoReload ?? true,
        notes: review?.rows() ?? [],
        unplaced: review?.unplaced ?? 0,
        edits: site ? pageEdits : 0,
        docks: [...docks],
      },
      site: site ? { origin: addressOf(site.origin), ...(saved ? { directory: saved.directory } : {}) } : null,
      ...(starting && siteAsked === session?.id ? { startingSite: true as const } : {}),
      ...(missingFolder && !saved ? { missingFolder } : {}),
      ...(host.capture ? { capture: { on: capturesOn(), ...(capturing ? { busy: capturing } : {}) } } : {}),
      ...(repo ? { repo } : {}),
      session,
      sessions: listed(),
      models,
      agents,
      ...(model ? { defaultModel: model } : {}),
      ...(modelChoice && model ? { modelChoice: { suggested: model, ...(modelChoice.previous ? { previous: modelChoice.previous } : {}) } } : {}),
      permissions: [...permissions.values()],
      questions: [...questions.values()],
      ...(backend ? { can: { ...backend.can } } : {}),
      ...(contextShown() ? { context: contextShown() } : {}),
      ...(update ? { update } : {}),
      ...(board ? { board: { id: boardId, panes: board.panes(), show: boardShowOf(store.settings().boardShow), ...(boardId === comparing ? { compare: true as const } : {}) } } : {}),
      ...(takes.state() ? { takes: takes.state() } : {}),
      ...(flow ? { flow } : {}),
    }
  }

  // Many things change at once (a note finishing moves a row, a pin and the busy flag); the window
  // gets one snapshot per turn of the event loop, not one per change.
  let pushing = false
  /** The conversations that waited on the reviewer when the page's pins were last drawn
   *  (heldSessions): push() draws them again when that changes, since the asks come and go in
   *  many places, and each of them pushes. */
  let heldDrawn = ""
  /** The takes as the page's overlay was last told them ("takes": their number keys work there
   *  too); "" for a new document, which is told them again. */
  let takesTold = ""
  function push() {
    if (pushing) return
    pushing = true
    setImmediate(() => {
      pushing = false
      const held = [...heldSessions()].sort().join()
      if (held !== heldDrawn) {
        heldDrawn = held
        if (site) page?.send({ type: "pins", pins: pinsOf(site.review) })
      }
      const t = takes.state()
      const told = { type: "takes" as const, count: t?.takes.length ?? 0, shown: t?.shown ?? 0 }
      if (`${told.count}:${told.shown}` !== takesTold && (takesTold || told.count)) {
        takesTold = `${told.count}:${told.shown}`
        page?.send(told)
      }
      const state = snapshot()
      // A phone's page in Preview takes the mouse as a finger; in a mode the overlay needs the
      // mouse's hover to pick with. Every change of the device, the mode or the site comes here.
      page?.setTouch(state.page.device === "phone" && state.review.mode === "preview" && !!site)
      host.emit("state", state)
    })
  }

  function toChat(event: ChatEvent) {
    if (event.type === "item" && event.item.kind === "user") event = { ...event, item: readTold(event.item) }
    else if (event.type === "reset") event = { ...event, items: event.items.map(readTold) }
    host.emit("chat", event)
  }
  /** A message that starts with the line about a note the app took back (`toldLine`) is read by
   *  what follows it: a note is still the note, a request still the request. Whatever backend
   *  read it first did not know the line. */
  function readTold(item: ChatItem): ChatItem {
    if (item.kind !== "user") return item
    const { told, rest } = splitTold(item.text)
    if (!told) return item
    const note = item.note ?? parseNote(rest)
    const ask = note ? undefined : (item.ask ?? parseAsk(item.text))
    const { note: _n, ask: _a, ...plain } = item
    return { ...plain, ...(note ? { note } : {}), ...(ask ? { ask } : {}) }
  }

  /** Sites whose review changed since the last `settleChanges`. */
  const dirty = new Set<Site>()
  let settling = false

  /** A review changed: save it, redraw its pins if it is the one on screen, refresh the window.
   *  A note moves several times in one turn of the event loop (added, held, released, sent); the
   *  work is done once per turn for all of them, like `push`. */
  function changed(s: Site) {
    dirty.add(s)
    if (settling) return
    settling = true
    setImmediate(settleChanges)
  }

  /** Does what `changed` put off. Also called directly where the sites are about to change hands
   *  (another agent), so what was changed before goes to the file it belongs to. */
  function settleChanges() {
    settling = false
    if (!dirty.size) return
    const now = [...dirty]
    dirty.clear()
    for (const id of outbox.keys()) {
      const status = noteSite(id)?.review.note(id)?.status
      if (status === undefined || status === "done") {
        outbox.delete(id)
        void outboxFiles.drop(id)
      }
    }
    carryOn()
    for (const s of now) {
      // A site of an agent that was left meanwhile: its file belongs to that agent, not this one.
      if (sites.get(s.origin) !== s) continue
      // Serialised when it is written, not now: a burst of changes costs one write.
      store.saveReview(reviewKey(s.origin), () => s.review.stored())
      if (s === site) page?.send({ type: "pins", pins: pinsOf(s.review) })
    }
    push()
  }

  /** The loaded site whose list holds this note. */
  function noteSite(id: string) {
    for (const s of sites.values()) if (s.review.note(id)) return s
    return undefined
  }

  // ── models ──────────────────────────────────────────────────────────────────────────────────────

  const sameModel = (a: ModelRef, b: { providerID: string; id: string }) => a.providerID === b.providerID && a.id === b.id

  /** The model new conversations start with: the last one picked, else the first that takes
   *  screenshots. The agent's own default may be text-only, which would blind every note. */
  function defaultModel(): ModelRef | undefined {
    const saved = store.settings().defaultModel
    if (saved && models.some((m) => sameModel(saved, m))) return saved
    const pick = models.find((m) => m.images) ?? models[0]
    return pick ? { providerID: pick.providerID, id: pick.id } : undefined
  }

  /** Set while the person is being asked which model to start conversations with (see
   *  `AppState.modelChoice`). `previous` is a saved choice this agent no longer lists. */
  let modelChoice: { previous?: ModelRef } | undefined

  /** Run when an agent's model list has arrived. Asks once: not when a saved choice is still on
   *  the list, not when there is nothing to choose between (one model is simply saved), and not
   *  when the list is empty or could not be read. */
  function settleDefaultModel() {
    const saved = store.settings().defaultModel
    modelChoice = undefined
    if (!models.length || (saved && models.some((m) => sameModel(saved, m)))) return
    if (models.length === 1) {
      const only = models[0]!
      return store.update((s) => void (s.defaultModel = { providerID: only.providerID, id: only.id }))
    }
    modelChoice = saved ? { previous: saved } : {}
  }

  // ── connection ──────────────────────────────────────────────────────────────────────────────────

  function drop() {
    flows.agentGone()
    forgetBusy()
    cut.clear()
    undelivered()
    clearTimeout(retryTimer)
    unlisten?.()
    unlisten = undefined
    backend = undefined
    models = []
    agents = []
    modelChoice = undefined
    session = null
    sessions = []
    permissions.clear()
    questions.clear()
    chat = undefined
  }

  // ── the agents started before ───────────────────────────────────────────────────────────────────

  /** A site's notes are kept per agent: the same address (localhost:3000) on two machines is two sites. */
  const reviewKey = (origin: string) => (store.settings().prefix ?? "") + origin

  /** The saved entry for an agent, made the first time it is started; its command is kept up to date. */
  function remember(agent: { agent: string; command: string[]; host?: string }, computer?: string): SavedServer {
    const all = store.settings().servers ?? []
    let found = all.find((x) => x.agent === agent.agent && x.host === agent.host)
    store.update((s) => {
      s.servers ??= []
      if (!found) {
        const id = `srv_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
        // An agent saved before agents were kept apart: the name it had then stays with it.
        const name = !s.current && s.server?.name ? { name: s.server.name } : {}
        found = { id, ...agent, ...name }
        s.servers.push(found)
      } else found.command = agent.command
      if (computer) found.computer = computer
    })
    return found!
  }

  /** Makes `id` the agent in use: what belongs to the one before (its repo, pages, conversations,
   *  model) is put away with it, and this one's is brought out, with the page it was on. */
  function enter(id: string) {
    const s = store.settings()
    if (s.current === id) return
    // What changed on this agent's sites is saved under its own prefix, before that changes.
    settleChanges()
    // The first agent ever, or the one saved before agents were kept apart: what is here is its own.
    if (!s.current) return store.update((x) => void ((x.current = id), (x.prefix ??= "")))
    store.update((x) => {
      const out = x.servers?.find((v) => v.id === x.current)
      if (out) out.space = { ...(x.folder ? { folder: x.folder } : {}), ...(x.lastUrl ? { lastUrl: x.lastUrl } : {}), ...(x.defaultModel ? { defaultModel: x.defaultModel } : {}), sites: x.sites, ...(x.projects ? { projects: x.projects } : {}), prefix: x.prefix ?? "" }
      const into = x.servers?.find((v) => v.id === id)
      const space = into?.space ?? { sites: {}, prefix: `${id}~` }
      delete into?.space
      delete x.folder, delete x.lastUrl, delete x.defaultModel, delete x.projects
      if (space.folder) x.folder = space.folder
      if (space.lastUrl) x.lastUrl = space.lastUrl
      if (space.defaultModel) x.defaultModel = space.defaultModel
      if (space.projects) x.projects = space.projects
      x.sites = space.sites
      x.prefix = space.prefix
      x.current = id
    })
    // Nothing loaded belongs here: notes still in flight on the other agent are read again when it is gone back to.
    sites.clear()
    saidOnDisk.clear()
    owners.clear()
    outbox.clear()
    site = undefined
    siteAsked = undefined
    starting = false
    missingFolder = undefined
    modelChoice = undefined
    toChat({ type: "reset", session: "", items: [] })
    chatPictures.clear()
    blocked = undefined
    elsewhere = undefined
    dropDownload("another agent")
    // A site of another computer's opens once it is forwarded again (use): before, its address
    // could open whatever this computer has at that port.
    const last = store.settings().lastUrl ?? ""
    page?.load(forwardedAt(last) ? "" : last)
  }

  /** An agent being started. `retry`: the app's own go at the saved one, not a choice. `over`:
   *  another agent, or Disconnect, took its place meanwhile: it lets go instead of taking over. */
  type Start = { where?: string; retry: boolean; over?: true }
  /** Those under way, the oldest first. */
  const starts = new Set<Start>()
  const startingOn = (where: string) => [...starts].some((s) => s.where === where)

  /** `won` is in use from now on (none: Disconnect). The others are over, save a choice made after
   *  it; a retry never wins over a choice. */
  function overtake(won?: Start) {
    let after = false
    for (const s of starts) {
      if (s === won) after = true
      else if (!won || s.retry || (!won.retry && !after)) s.over = true
    }
  }

  /** Runs an ACP agent on this computer (a known one by its id, or any `command`) and uses it as
   *  the agent. Rejects, leaving things as they were, when it can't be started. */
  async function connectAgent(id: string, command?: string[], where?: string, retry = false) {
    const start: Start = { where, retry }
    starts.add(start)
    try {
      await startAgent(id, command, where, start)
    } catch (err) {
      // (What became of one no longer wanted is no news.)
      if (!start.over) throw err
    } finally {
      starts.delete(start)
      // Its computer was kept for it (leaveSsh).
      if (start.over && where && !startingOn(where)) void remotes.get(where)?.then(letGo, () => undefined)
    }
  }
  async function startAgent(id: string, command: string[] | undefined, where: string | undefined, start: Start) {
    const known = KNOWN_AGENTS.find((a) => a.id === id)
    // On another computer: its connection first (made once, kept while one of its agents is in use).
    const m: Machine = where ? await remoteOf(where) : thisMachine()
    if (start.over) return
    // A known agent is started as it is now, never by the line saved when it last was: a pin
    // moved on, "Always the newest" turned on or off, an adapter installed meanwhile. Its pinned
    // adapter is installed there from the app's lockfile first, when it is not yet.
    let line: string[] | undefined
    if (known) {
      const step = { agent: id, ...(where ? { host: where } : {}) }
      try {
        line = await prepareStart(id, m, startPrefs(), { log, onStep: (text) => ((agentStep = { ...step, text }), push()) })
      } finally {
        if (agentStep?.agent === id && agentStep.host === where) (agentStep = undefined), push()
      }
    } else line = command?.length ? command : undefined
    if (start.over) return
    if (!line) throw new Error(known ? `${known.name} is not installed on ${m.where}. ${known.install}.` : "Type the command that starts the agent.")
    // A custom command is told apart by the command itself: two are two agents.
    const agent = known ? id : `custom-${crypto.createHash("sha1").update(line.join("\0")).digest("hex").slice(0, 8)}`
    const name = known?.name ?? customName(line)
    const url = acpUrl(agent, where)
    // The same agent again (Retry, or its command changed): the one in use lets go of the agent's
    // ledger first, saying what it loses, so the new one reads that and is its only writer.
    const saved = store.settings().server
    const same = !!backend && !!saved && "agent" in saved && saved.agent === agent && saved.host === where
    if (same) drop()
    const runCommand: Parameters<typeof variantBridge>[0] = async (directory, command) => {
      // The project's map, whatever page is open.
      if (command.op.startsWith("flow.") && backend === next) return flows.command({ ...(where ? { host: where } : {}), directory }, command)
      if (backend !== next || !page?.variantCommand || !site || siteSettings(site.origin)?.directory !== directory)
        throw new Error("Open this project's page in Bicycle42 first.")
      if (!command.op.startsWith("viewport.")) {
        const origin = site.origin
        const result = await page.variantCommand(command)
        timings.command(origin, command.op, result)
        return result
      }
      const at = page
      const from = site
      return viewportCommand(at, command, () => backend === next && page === at && site === from && siteSettings(from.origin)?.directory === directory)
    }
    const options: AcpOptions = {
      // One ledger per agent and computer.
      id: where ? `${agent}@${where}` : agent,
      name,
      version: host.version,
      ...(known?.login ? { signIn: known.login } : {}),
      mode: known?.mode,
      sessionMeta: known?.sessionMeta,
      command: line,
      machine: m,
      stateDir: path.join(host.dataDir, "agents"),
      log,
      ...(host.agentTransport && !where ? { connect: () => host.agentTransport!(line) } : {}),
      pictures: chatPictures.name,
      variants: where ? remoteVariantBridge(m as RemoteMachine, runCommand) : variantBridge(runCommand),
      // The app sends each message itself here: its turn's "before" is taken before it goes.
      beforeTurn: (id) => turnsOpen.get(id)?.before?.tree,
      // …unless that took too long, and it went without: the turn's "before" may hold its changes.
      turnUntrusted: (id) => {
        const open = turnsOpen.get(id)?.before
        if (open) open.late = true
      },
    }
    const next = createAcp(options)
    waitsForBefore.add(next)
    let info: Awaited<ReturnType<typeof next.info>>
    try {
      info = await next.info()
    } catch (err) {
      if (same && !backend && !start.over) (connection = { status: "offline", url, error: say(err), ...signedOut(err, known?.login) }), push()
      throw err
    }
    // (Held open by `listen`: letting go of it at once ends its process.)
    if (start.over) return next.listen(() => undefined)()
    overtake(start)
    await use(
      next,
      url,
      info.version,
      () => {
        const kept = remember({ agent, command: line, ...(where ? { host: where } : {}) }, info.computer)
        store.update((s) => void (s.server = { agent, command: line, ...(where ? { host: where } : {}), ...(kept.name ? { name: kept.name } : {}) }))
        return kept
      },
      m,
    )
  }

  /** An agent's address: acp://claude, or acp://claude@dev-box for one on another computer. */
  const acpUrl = (agent: string, where?: string) => (where ? `acp://${agent}@${encodeURIComponent(where)}` : `acp://${agent}`)

  /** Makes `next` the backend: what belonged to the one before goes, the agent is remembered
   *  (`save`) and its own repo, pages and conversations come back. */
  async function use(next: Client, url: string, version: string, save: () => SavedServer, on: Machine = thisMachine()) {
    drop()
    const was = machine
    machine = on
    // Before anything of this computer's loads: its sites are in a session of their own.
    const moved = sessionFor(on)
    snapshots = snapshotsOf(on)
    letGo(was)
    backend = next
    connection = { status: "online", url, version }
    const kept = save()
    enter(kept.id)
    // The same agent as before (enter loaded nothing) in another session: the page it was on.
    if (moved && !page?.state().url) {
      const last = store.settings().lastUrl ?? ""
      page?.load(forwardedAt(last) ? "" : last)
    }
    unlisten = next.listen(onBackend)
    push()
    const [m, a] = await Promise.all([next.models(), next.agents()]).catch((err) => {
      log("warn", "can't list models", say(err))
      return [[], []] as [ModelInfo[], AgentInfo[]]
    })
    if (backend !== next) return
    models = m
    agents = a
    settleDefaultModel()
    push()
    // An agent on another computer: the sites it serves on its localhost are forwarded here
    // before one opens (after a restart the forwards are gone), and a page that failed for want
    // of one loads again.
    if (!on.local) {
      const last = store.settings().lastUrl ?? ""
      const addresses = [last, ...Object.keys(store.settings().sites).map(addressOf)].filter(Boolean)
      const again = async (url: string) => {
        const f = forwardedAt(url)
        if (f) await (on as RemoteMachine).forward(f.port, f.host, f.local)
      }
      const failed = new Map<string, string>()
      await Promise.all(
        [...new Set(addresses.map((a) => originOf(a)).filter(Boolean))].slice(0, 10).map((o) =>
          again(o!).catch((err) => {
            log("warn", "can't forward a site's port again", say(err))
            failed.set(o!, say(err))
          }),
        ),
      )
      if (backend !== next) return
      const p = page?.state()
      const lastFailed = failed.get(originOf(last) ?? "")
      // The page was kept from loading it until now (lastUrl, enter): it opens, or says why not.
      if (forwardedAt(last) && !p?.url) {
        const open = async () => {
          await again(last)
          blocked = undefined
          page?.load(last)
        }
        const tryOpen = (): Promise<void> => open().catch((err) => void (backend === next && block(last, `The site on ${(on as RemoteMachine).host} can't be opened here: ${say(err)}`, tryOpen)))
        if (lastFailed) block(last, `The site on ${(on as RemoteMachine).host} can't be opened here: ${lastFailed}`, tryOpen)
        else page?.load(last)
      } else if (p?.error && p.url && !failed.has(originOf(p.url) ?? "")) page?.reload()
    }
    await openSite()
  }

  /** The saved agent, started again (at launch, or Retry). */
  async function reconnectSaved() {
    const saved = store.settings().server
    if (!saved) return
    clearTimeout(retryTimer)
    return reconnectAgent(saved)
  }
  /** The saved agent, started again; tried again later while it cannot start (its computer may
   *  not be up yet). */
  async function reconnectAgent(saved: { agent: string; command: string[]; host?: string }) {
    const url = acpUrl(saved.agent, saved.host)
    if (connection.status !== "offline") connection = { status: "connecting", url }
    push()
    try {
      await connectAgent(saved.agent, saved.command, saved.host, true)
      retryDelay = RETRY_FIRST_MS
    } catch (err) {
      if (backend || !store.settings().server) return
      connection = { status: "offline", url, error: say(err), retry: true, ...signedOut(err, KNOWN_AGENTS.find((a) => a.id === saved.agent)?.login) }
      push()
      retryTimer = setTimeout(() => void reconnectSaved(), retryDelay)
      retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS)
    }
  }
  const RETRY_FIRST_MS = 3_000
  const RETRY_MAX_MS = 30_000
  let retryDelay = RETRY_FIRST_MS
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  // ── sites and conversations ─────────────────────────────────────────────────────────────────────

  function originOf(url: string) {
    try {
      const u = new URL(url)
      return u.protocol === "http:" || u.protocol === "https:" ? u.origin : undefined
    } catch {
      return undefined
    }
  }

  /** The page moved to another site (or the first one): bring up that site's notes. */
  function switchSite(origin: string | undefined, again = false) {
    if (origin === site?.origin && !again) return
    const from = site
    let same = false
    if (!origin) {
      site = undefined
    } else {
      let s = sites.get(origin)
      if (!s) sites.set(origin, (s = { origin, review: createReview(store.loadReview(reviewKey(origin))) }))
      site = s
      adopt(origin)
      const main = mainOf(origin)
      same = !!from && from !== s && !!session && main === session.id
      if (main) owners.set(main, origin)
      if (bgOf(origin)) owners.set(bgOf(origin)!, origin)
      for (const id of s.review.sessions()) owners.set(id, origin)
    }
    flows.pageChanged()
    // The page is at another address of the same project: its conversation goes on as it is,
    // on screen too. Only the notes are the new address's.
    if (same && site) {
      push()
      return void settle(site)
    }
    session = null
    sessions = []
    chat = undefined
    toChat({ type: "reset", session: "", items: [] })
    push()
    void openSite()
  }

  /** A place seen for the first time works in the repo that is open. Its conversation is the
   *  repo's, so the first site opened goes on in the one held before any page was (where the
   *  agent may just have been asked to start it). */
  function adopt(origin: string) {
    const folder = repoFolder()
    if (!folder) return
    if (placeEntry(origin)) return
    store.update((x) => void (x.sites[origin] = { directory: folder }))
  }

  /** The sites a conversation's notes are at, the one on screen first: a conversation goes on
   *  from one address of its project to another, so it has notes at each. */
  function sitesOf(id: string): Site[] {
    const owner = sites.get(owners.get(id) ?? "")
    const all = [...sites.values()].filter((s) => s === owner || s.review.sessions().includes(id))
    return all.sort((a, b) => Number(b === site) - Number(a === site) || Number(b === owner) - Number(a === owner))
  }

  /** Opens the current site's conversation, creating one the first time. Needs a connection and a
   *  folder; without either it waits for whichever command supplies it. Opens run one after
   *  another: a second caller arriving mid-open finds the conversation the first one made, instead
   *  of making its own. `known`: the conversation as the agent just said it is, not asked again. */
  /** How long another conversation's coming on screen waits for what was said in it (openSiteNow).
   *  Claude Code's history is there about half a second after it is asked for. */
  const SWAP_WAIT_MS = 800

  function openSite(known?: SessionSummary): Promise<void> {
    const run = opening.then(() => openSiteNow(known))
    opening = run.catch(() => undefined)
    return run
  }
  let opening: Promise<void> = Promise.resolve()

  async function openSiteNow(known?: SessionSummary) {
    const b = backend
    const s = site
    const saved = s && placeEntry(s.origin)
    if (!b || !s || !saved) return
    // A folder of another computer (kept from before servers had their own, or typed by hand), or
    // one that was moved, would open conversations that cannot work: the repo is asked for
    // instead (siteSettings), now and each time the place is opened, until one is chosen or the
    // folder is back. Nothing saved is taken away for it.
    const there = await folderExists(b, saved.directory)
    if (backend !== b || site !== s) return
    if (!there) {
      missingFolder = saved.directory
      session = null
      return push()
    }
    if (missingFolder === saved.directory) missingFolder = undefined
    try {
      const main = mainOf(s.origin)
      let current = main ? (known?.id === main ? known : await b.session(main)) : null
      // An earlier day's (`earlier`): left in the list, and the day begins with a new one.
      if (current && !known && !modelChoice && (await earlier(b, current))) {
        setProject(saved.directory, (p) => void delete p.session)
        current = null
      }
      // A new conversation starts on the model the person chose: while that is being asked,
      // none is made. setDefaultModel comes back here.
      if (!current && modelChoice) return
      if (!current) {
        current = await b.createSession({
          directory: saved.directory,
          title: placeholderTitle(),
          ...(defaultModel() ? { model: defaultModel() } : {}),
        })
        // The project's at once: the page at another address of it meanwhile opens this one too.
        // Its background one is made on demand (each conversation has its own).
        setProject(saved.directory, (p) => void (p.session = current!.id))
      }
      // The app has one mode, Build. A conversation left in another one (by an older version, or by
      // OpenCode itself) is put back, or notes would be planned and never made.
      if (current.agent && current.agent !== "build" && agents.some((x) => x.id === "build")) {
        await b.setAgent(current.id, "build").then(() => void (current = { ...current!, agent: "build" }), (err) => log("warn", "can't switch to build", say(err)))
      }
      if (backend !== b || site !== s) return
      if (current.id !== chosen) chosen = undefined
      owners.set(current.id, s.origin)
      // Another conversation comes on screen once what was said in it has come (or a moment has
      // passed): the window swaps the one for the other once, with no empty one in between. It
      // keeps a reset that comes before the conversation's id, until the id comes.
      if (session?.id !== current.id) {
        await Promise.race([openChat(current.id), sleep(SWAP_WAIT_MS)])
        if (backend !== b || site !== s) return
        // Named meanwhile, by what was first said in it (autoName).
        const now = sessions.find((x) => x.id === current!.id)
        if (now) current = { ...current, title: now.title }
      } else void openChat(current.id)
      session = current
      void warm(saved.directory)
      push()
      void refreshRepo()
      void refreshSessions()
      void settle(s)
    } catch (err) {
      log("warn", "can't open the conversation", say(err))
      if (backend !== b || site !== s) return // the failure belongs to a site no longer on screen
      toChat({
        type: "reset",
        session: "",
        items: [{ kind: "marker", id: "open-error", time: Date.now(), tone: "error", text: `Can't open a conversation: ${say(err)}` }],
      })
    }
  }

  /** Whether `directory` is a folder where the agent works. Only a clear no counts: when the agent
   *  can't be asked, the folder is taken to be there, as before. */
  const folders = new WeakMap<Client, Set<string>>()
  async function folderExists(b: Client, directory: string): Promise<boolean> {
    const seen = folders.get(b) ?? folders.set(b, new Set()).get(b)!
    if (seen.has(directory) || directory === "/") return true
    try {
      await b.listFolders(directory)
      seen.add(directory)
      return true
    } catch (err) {
      // acp.ts's word for it: 404, "Directory not found".
      return !((err as { status?: number }).status === 404 && /FileNotFound|Directory not found/i.test(say(err)))
    }
  }

  /** How the known agents are started beyond what is installed: which adapters at their newest. */
  const startPrefs = (): StartPrefs => ({ latest: (id) => !!store.settings().agentLatest?.includes(id) })

  // ── takes (takes.ts) ────────────────────────────────────────────────────────────────────────────

  /** The page's address before it showed a take: where it goes back to. */
  let takesFrom: string | undefined
  function backFromTakes() {
    const to = takesFrom
    takesFrom = undefined
    if (to !== undefined && page && takes.which(page.state().url) !== undefined) page.load(to)
  }
  /** The agent a take is made by: the one in use, or another known one on this computer, started
   *  for the takes alone (its own ledger), its process ended with them. */
  async function takeAgent(id?: string): Promise<TakeAgent> {
    const saved = store.settings().server
    const current = saved && "agent" in saved ? saved.agent : undefined
    if (!id || id === current) {
      if (!backend) throw new Error("No agent is connected.")
      return { id: current ?? "agent", name: serverName() ?? "Agent", backend, shared: true }
    }
    const known = KNOWN_AGENTS.find((a) => a.id === id)
    if (!known) throw new Error(`No agent is called ${id}.`)
    const line = await prepareStart(id, thisMachine(), startPrefs(), { log })
    if (!line) throw new Error(`${known.name} is not installed on this computer. ${known.install}.`)
    const b = createAcp({
      id: `${id}-takes`,
      name: known.name,
      version: host.version,
      mode: known.mode,
      sessionMeta: known.sessionMeta,
      command: line,
      stateDir: path.join(host.dataDir, "agents"),
      log,
      ...(host.agentTransport ? { connect: () => host.agentTransport!(line) } : {}),
    })
    await b.info()
    return { id, name: known.name, backend: b, shared: false }
  }
  const takes = createTakes({ dataDir: host.dataDir, agent: takeAgent, log, onChange: () => push() })

  // ── the flow (flow.ts) ──────────────────────────────────────────────────────────────────────────

  const flows = createFlows({
    dataDir: host.dataDir,
    project() {
      const directory = site && siteSettings(site.origin)?.directory
      return directory ? { ...(machine.local ? {} : { host: (machine as RemoteMachine).host }), directory } : undefined
    },
    origin: () => (site ? addressOf(site.origin) : ""),
    page: () => page,
    boardOpen: () => !!board,
    preview: () => void (site?.review.enabled && commands.setMode("preview")),
    frame: (p, ask) => pageFrame(p, ask),
    serial: (job) => oneAtATime(job),
    async open() {
      const b = need()
      await today()
      return { session: needSession().id, message: b.messageId() }
    },
    async send({ session: id, message }, text, name, wanted) {
      const b = need()
      await startsRun(id, () =>
        telling(
          id,
          text,
          async (said) => {
            if (!wanted()) throw new Error("It is not wanted any more.")
            return b.prompt(id, { id: message, text: said })
          },
          message,
        ),
      )
      void autoName(id, name)
    },
    async waits({ session: id, message }) {
      const b = need()
      // (In this order: it goes from waiting to at work, and is never neither in between.)
      return (await b.waiting(id)).includes(message) || !!(await b.session(id))?.busy
    },
    cancel: ({ session: id, message }) => need().cancelQueued(id, message),
    halt: ({ session: id, message }) => need().stop(id, message),
    carryOn({ session: id }) {
      // (The chat's own Stop takes all that waits out: nothing of it goes meanwhile.)
      if (stopping.has(id)) return
      void backend?.resume(id).catch((err) => log("warn", "can't go on after a stopped message about the map", say(err)))
      for (const s of sites.values()) pumpSite(s)
    },
    resume: ({ session: id }) => need().resume(id),
    onChange: () => (roomForFlow(), push()),
    log,
  })
  /** Beside the map the page has about half the window: too narrow for the desktop layout whose
   *  steps the map names, so it is drawn smaller instead. */
  const roomForFlow = () => page?.setRoom(flows.state()?.open ? FLOW_PAGE_WIDTH : 0)

  /** Which agent a saved one is, what it is called and where it runs: by the reviewer's name for
   *  it, else its own ("Claude Code"; a custom command's program), never by its id. */
  function describe(x: NonNullable<Settings["server"]> & { computer?: string }): Harness {
    const known = KNOWN_AGENTS.find((a) => a.id === x.agent)
    return { kind: known ? (known.id as Harness["kind"]) : "custom", name: x.name ?? known?.name ?? x.computer ?? customName(x.command), here: !x.host, ...(x.host ? { host: x.host } : {}) }
  }

  /** What a saved agent is called: the reviewer's name, else its own. */
  const serverCalled = (x: SavedServer) => describe(x).name

  /** Every saved address of a project, by its folder, opened in this run or not. */
  const placesOf = (directory: string) => Object.keys(store.settings().sites).filter((place) => placeEntry(place)?.directory === directory)

  /** The project's conversations as the list shows them: the ones not put away, the pinned
   *  first, each with the count and the words of the notes it was sent at any of the project's
   *  addresses (a background conversation's with the conversation it runs beside). */
  function listed(): SessionSummary[] {
    const saved = site && siteSettings(site.origin)
    const project = saved ? store.settings().projects?.[saved.directory] : undefined
    const pinned = new Set(project?.pinned ?? [])
    const beside = new Map(Object.entries(project?.bg ?? {}).map(([main, bg]) => [bg, main]))
    const said = new Map<string, string[]>()
    const places = saved ? placesOf(saved.directory) : []
    for (const n of places.flatMap(saidAt)) {
      const id = beside.get(n.session) ?? n.session
      said.set(id, [...(said.get(id) ?? []), n.text])
    }
    const all = sessions
      .filter((x) => !x.archived)
      .map((x) => {
        const words = said.get(x.id)
        return {
          ...x,
          ...(pinned.has(x.id) ? { pinned: true as const } : {}),
          ...(words ? { notes: words.length, said: words.join("\n").toLowerCase().slice(0, 2000) } : {}),
        }
      })
    return [...all.filter((x) => x.pinned), ...all.filter((x) => !x.pinned)]
  }

  /** What was said in a place's notes: from memory when the place is open this run, else from its
   *  notes on disk, read once (a place not opened is not changed). */
  const saidOnDisk = new Map<string, Array<{ session: string; text: string }>>()
  function saidAt(place: string) {
    const open = sites.get(place)
    if (open) return open.review.said()
    const key = reviewKey(place)
    let said = saidOnDisk.get(key)
    if (!said) saidOnDisk.set(key, (said = createReview(store.loadReview(key)).said()))
    return said
  }

  /** A conversation has a new name: here at once, without waiting for the agent to say so. */
  function retitle(id: string, title: string) {
    if (session?.id === id) session = { ...session, title }
    sessions = sessions.map((x) => (x.id === id ? { ...x, title } : x))
    push()
  }

  /** Names a conversation after what was just said in it, while it still has its placeholder.
   *  A name a person gave is left alone. */
  const naming = new Set<string>()
  async function autoName(id: string, text: string) {
    const b = backend
    const known = session?.id === id ? session : sessions.find((x) => x.id === id)
    const title = known && isPlaceholder(known.title) ? titleFrom(text) : undefined
    if (!b || !title || naming.has(id)) return
    naming.add(id)
    try {
      await b.rename(id, title)
      retitle(id, title)
    } catch (err) {
      log("warn", "can't name the conversation", say(err))
    } finally {
      naming.delete(id)
    }
  }

  /** The conversation on screen is going (put away, or deleted): the site moves to the most
   *  recent other one, or gets a new one. */
  async function leave(id: string) {
    const s = site
    if (!s) return
    const next = sessions.find((x) => x.id !== id && !x.archived)
    const directory = siteSettings(s.origin)?.directory
    if (directory)
      setProject(directory, (p) => {
        if (p.session !== id) return
        if (next) p.session = next.id
        else delete p.session
      })
    // The one before is gone back to whatever its day: not to a new one in its place.
    chosen = next?.id
    session = null
    await openSite()
  }

  function unpin(id: string) {
    for (const [directory, p] of Object.entries(store.settings().projects ?? {}))
      if (p.pinned?.includes(id)) setProject(directory, (p) => void (p.pinned = p.pinned!.filter((x) => x !== id)))
  }

  async function refreshSessions() {
    const b = backend
    const s = site
    const directory = s && siteSettings(s.origin)?.directory
    if (!b || !s || !directory) return
    try {
      const list = await b.sessions(directory)
      if (backend === b && site === s) (sessions = list), push()
    } catch (err) {
      log("warn", "can't list conversations", say(err))
    }
  }

  /** Reads the conversation and puts it on screen. `gap`: only new messages were missed. */
  async function openChat(id: string, gap = false) {
    const b = backend
    if (!b) return
    // A read of this conversation is already under way: one more after it is enough, however
    // many times that is asked. (A transcript with screenshots is megabytes.)
    if (chat?.session === id && chat.held) return void ((chat.again = true), gap || (chat.whole = true))
    const mine: NonNullable<typeof chat> = (chat = { session: id, held: [], again: false })
    try {
      const t = await b.transcript(id, { gap })
      if (chat !== mine) return
      for (const [k, p] of permissions) if (p.session === id) permissions.delete(k)
      for (const [k, q] of questions) if (q.session === id) questions.delete(k)
      for (const p of t.permissions) permissions.set(p.id, p)
      for (const q of t.questions) questions.set(q.id, q)
      measured = t.context && { session: id, use: t.context }
      toChat({ type: "reset", session: id, items: withCheckpoints(id, t.items) })
      // A conversation from before conversations were named, or named nowhere else: by what was
      // first said in it. (Asking for the site to be started is the app's words, not a subject.)
      const first = t.items.find((i) => i.kind === "user" && !i.ask)
      if (first?.kind === "user") void autoName(id, first.note?.text || first.text)
      // Events that arrived during the read. Upserts repeat harmlessly; a text delta already in the
      // transcript shows twice until its block ends, which replaces the text.
      for (const e of mine.held ?? []) toChat(e)
      // …and what was counted during it, which is newer than what the read saw.
      if (mine.counted) measured = mine.counted.context && { session: id, use: mine.counted.context }
    } catch (err) {
      if (chat !== mine) return
      toChat({
        type: "reset",
        session: id,
        items: [{ kind: "marker", id: "load-error", time: Date.now(), tone: "error", text: `Can't load the conversation: ${say(err)}` }],
      })
    } finally {
      mine.held = null
      push()
    }
    if (chat === mine && mine.again) void openChat(id, !mine.whole)
  }

  /** After a restart or a dropped connection, notes may show "queued" or "working" for work that
   *  ended while nobody listened. For each conversation that still owes notes: if it is gone they
   *  fail; if it is idle, everything it accepted is finished except what still waits in its queue. */
  async function settle(s: Site) {
    const b = backend
    if (!b) return
    let touched = false
    for (const id of s.review.sessions()) {
      try {
        const info = await b.session(id)
        if (info === null) touched = s.review.gone(id) || touched
        else if (!info.busy) {
          // What an agent's process lost when it ended (an ACP agent the app ran): stopped, with Retry.
          for (const message of b.lost?.(id) ?? []) (undelivered(id, message), (touched = s.review.inbox(id, message, "cancelled") || touched))
          touched = s.review.settled(id, await b.waiting(id)) || touched
        }
      } catch (err) {
        // Unreachable right now: leave the notes as they are; the next reconnect asks again.
        log("warn", "can't check a conversation's notes", say(err))
      }
    }
    if (touched) changed(s)
    pumpSite(s)
  }

  /** A conversation was deleted on the agent. Its notes fail (with a way forward), and if it was
   *  the one on screen, the site gets a fresh one so the next note has somewhere to go. */
  function sessionGone(id: string) {
    // Its notes fail at every address they were made at.
    for (const s of sitesOf(id)) if (s.review.gone(id)) changed(s)
    let open = false
    for (const [directory, p] of Object.entries(store.settings().projects ?? {})) {
      if (p.session !== id && !p.bg?.[id] && !Object.values(p.bg ?? {}).includes(id)) continue
      open ||= p.session === id && !!site && siteSettings(site.origin)?.directory === directory
      setProject(directory, (p) => {
        if (p.session === id) delete p.session
        if (p.bg) p.bg = Object.fromEntries(Object.entries(p.bg).filter(([main, bg]) => main !== id && bg !== id))
      })
    }
    if (!open) return
    session = null
    push()
    void openSite()
  }

  // ── backend events ──────────────────────────────────────────────────────────────────────────────

  function onBackend(e: BackendEvent) {
    // A take's conversation is the takes' own (takes.ts), not the reviewer's.
    if (takes.event(e)) return
    flows.event(e)
    switch (e.type) {
      case "connection": {
        // The agent's computer out of reach, or back, with the agent at work there all along:
        // nothing was missed (what it said meanwhile comes now), so nothing is forgotten, and
        // the notes that waited go.
        const away = (e.state.status === "offline" && !!e.state.away) || (e.state.status === "online" && connection.status === "offline" && !!connection.away)
        connection = e.state
        if (away) {
          if (connection.status === "online") for (const s of sites.values()) pumpSite(s)
          if (site) page?.send({ type: "pins", pins: pinsOf(site.review) })
          return push()
        }
        // The first "online" came from connect(); later ones follow a dropped stream, which may
        // have missed runs starting and ending.
        forgetBusy()
        forgetTurns()
        // Whether what was on its way got there may have been missed: it is said again next time.
        undelivered()
        // Pins follow the connection too: working ones read as paused while it is down.
        if (site) page?.send({ type: "pins", pins: pinsOf(site.review) })
        return push()
      }
      case "resync":
        forgetBusy(e.session)
        forgetTurns(e.session)
        undelivered(e.session)
        // One conversation has a gap: only the one on screen is worth re-reading.
        if (e.session) return void (chat?.session === e.session && openChat(e.session, e.gap))
        if (session) void openChat(session.id)
        void refreshSessions()
        for (const s of sites.values()) void settle(s)
        return
      case "session-gone":
        forgetBusy(e.session)
        undelivered(e.session)
        return sessionGone(e.session)
      case "inbox":
      case "run": {
        if (e.type === "run") busy.set(e.session, e.status === "started")
        // (Once the notes below have been told of it.)
        if (e.type === "run" && e.status !== "started" && cut.has(e.session)) queueMicrotask(carryOn)
        if (e.type === "inbox" && e.status === "working") delivered(e.id)
        if (e.type === "inbox" && e.status === "cancelled") undelivered(e.session, e.id)
        if (e.type === "run" && session?.id === e.session) (session = { ...session, busy: e.status === "started" }), push()
        if (e.type === "run" && siteAsked === e.session) {
          if (e.status === "started") (starting = true), push()
          else void started(e.session, e.status === "succeeded")
        }
        // Every address the conversation has notes at (it is the project's, at each address), the
        // one on screen first: the turn's pictures and files are shown there.
        const at = sitesOf(e.session)
        const s = at[0]
        /** Where a turn of the agent's begins or ends, for the app's file history. */
        const edge = e.type === "run" ? (e.status === "started" ? "start" : "end") : e.status === "working" ? "next" : undefined
        if (!s) return void (edge && turnEdge(e.session, edge, []))
        const marks = at.map((x) => ({ s: x, done: doneCount(x.review), was: new Set(doneIds(x.review)), touched: false }))
        for (const m of marks) m.touched = e.type === "inbox" ? m.s.review.inbox(e.session, e.id, e.status) : m.s.review.run(e.session, e.status, e.error)
        const fresh = (m: (typeof marks)[number]) => doneIds(m.s.review).filter((id) => !m.was.has(id))
        // The notes that finished here ran in the turn this ends.
        if (edge) turnEdge(e.session, edge, marks.flatMap((m) => fresh(m).flatMap((id) => m.s.review.note(id)?.message ?? [])))
        if (edge) turnPictures.edge(s, e.session, edge, fresh(marks[0]!))
        if (e.type === "run" && e.status !== "started" && s === site) void refreshRepo()
        if (e.type === "run" && e.status !== "started" && reversing.delete(e.session)) showFiles(s)
        // The conversation is free: the next waiting note goes. Not after an error, which leaves
        // the rest waiting until something is sent again, as the agent's own queue does. (Stop
        // from the app takes the rest out of both queues first; see `commands.stop`.)
        if ((e.type === "run" && e.status === "succeeded") || (e.type === "inbox" && e.status === "cancelled")) for (const x of at) pumpSite(x)
        for (const m of marks) {
          if (!m.touched) continue
          changed(m.s)
          // Show the agent's change: a page without hot reload still has the old pixels.
          if (m.s === site && m.s.review.autoReload && doneCount(m.s.review) > m.done) page?.reloadWhenIdle()
          // …and keep a picture of it, beside the one from when the note was made.
          for (const id of fresh(m)) {
            void oneAtATime(() => afterPicture(m.s, id))
            // (After a restart it is not in memory, so `changed` did not see it.)
            void outboxFiles.drop(id)
          }
        }
        return
      }
      case "session": {
        if (session?.id === e.session.id) session = e.session
        const i = sessions.findIndex((x) => x.id === e.session.id)
        if (i >= 0) sessions = sessions.with(i, e.session)
        // Events arrive for every folder on the agent; only a new top-level conversation in this
        // site's folder belongs in the switcher.
        else if (!e.session.parent && site && e.session.directory === siteSettings(site.origin)?.directory)
          sessions = [e.session, ...sessions]
        else if (session?.id !== e.session.id) return
        return push()
      }
      case "context":
        if (!chat || e.session !== chat.session) return
        // During a read of the conversation the count waits, like the chat's events: the read
        // may have seen less.
        if (chat.held) return void (chat.counted = { context: e.context })
        measured = e.context && { session: e.session, use: e.context }
        return push()
      case "chat":
        if (!chat || e.event.session !== chat.session) return
        if (chat.held) chat.held.push(e.event)
        else toChat(e.event)
        return
      case "permission":
        if (!owners.has(e.ask.session)) return
        permissions.set(e.ask.id, e.ask)
        return push()
      case "permission-done":
        if (permissions.delete(e.id)) push()
        return
      case "question":
        if (!owners.has(e.question.session)) return
        questions.set(e.question.id, e.question)
        return push()
      case "question-done":
        if (questions.delete(e.id)) push()
        return
      case "agent":
        return void offered()
    }
  }

  /** What the agent offers changed (an ACP agent says its models, modes and commands per
   *  conversation): read again, and the "/" list asked anew. The model is asked for once, when
   *  the first list arrives after connecting. */
  async function offered() {
    const b = backend
    if (!b) return
    lookups.delete(b)
    try {
      const [m, a] = await Promise.all([b.models(), b.agents()])
      if (backend !== b) return
      const first = !models.length && m.length > 0
      models = m
      agents = a
      if (first) settleDefaultModel()
    } catch (err) {
      log("warn", "can't list models", say(err))
    }
    push()
  }

  // ── starting the site ───────────────────────────────────────────────────────────────────────────

  /** The line the agent ends its answer to `startPrompt` (asks.ts) with: the site's address. */
  const SITE_LINE = /^\s*`?SITE:\s*<?(https?:\/\/[^\s<>`"']{1,2000})>?`?\s*$/gim

  /** The agent has answered the request to start the site: the address it ended with is opened,
   *  unless the reviewer has opened a page that works meanwhile. */
  async function started(id: string, ok: boolean) {
    starting = false
    push()
    const works = () => !!page?.state().url && !page.state().error
    if (works()) siteAsked = undefined
    const b = backend
    if (!ok || !b || siteAsked !== id) return
    try {
      const items = (await b.transcript(id)).items
      const last = items.findLast((i) => i.kind === "assistant" && i.parts.some((p) => p.kind === "text" && p.text.trim()))
      const said = last?.kind === "assistant" ? last.parts.map((p) => (p.kind === "text" ? p.text : "")).join("\n") : ""
      const url = [...said.matchAll(SITE_LINE)].pop()?.[1]
      if (!url || !originOf(url) || backend !== b || siteAsked !== id || works()) return
      // An agent on another computer: its localhost is forwarded here first. When it can't be,
      // that is said where the page would be: the address as said would open this computer's.
      const open = async () => {
        const here = await hereFor(url)
        if (backend !== b || works()) return
        siteAsked = undefined
        blocked = undefined
        if (here !== undefined) return page?.load(here)
        // Not on the agent's computer: it would load on this one, so the reviewer says.
        log("warn", "the agent's site is not on its computer, so it is not opened by itself", { url: url.slice(0, 200) })
        elsewhere = { url, computer: (machine as RemoteMachine).host }
        page?.load("")
        push()
      }
      const tryOpen = (): Promise<void> => open().catch((err) => void (backend === b && !works() && block(url, say(err), tryOpen)))
      await tryOpen()
    } catch (err) {
      log("warn", "can't read where the agent started the site", say(err))
    }
  }

  const doneCount = (r: Review) => r.rows().reduce((n, row) => n + (row.status === "done" ? 1 : 0), 0)
  const doneIds = (r: Review) => r.rows().flatMap((row) => (row.status === "done" ? [row.id] : []))
  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

  /** The site's files changed with no note finished (something was taken back, or brought back):
   *  a page without hot reload still has the old pixels, like after a note. */
  const showFiles = (s: Site | null | undefined) => {
    if (s && s === site && s.review.autoReload) page?.reloadWhenIdle()
  }
  /** Conversations whose agent was asked to take a note back: its files change when that run ends. */
  const reversing = new Set<string>()

  // ── a note's picture once the agent is done ─────────────────────────────────────────────────────
  // The note was sent with a picture of its area. When the agent has finished it, the same area is
  // pictured again: the page is put where it was scrolled then, the layer is hidden for the two
  // frames it takes, and the page goes back to where the reviewer has it. Only on the page the
  // note was made on, at the width it was made at, and never while a note is being written.
  // The overlay does the hiding and the scrolling, asked with "frame": main writes nothing into
  // the page.

  /** One at a time: each scrolls the page (the turns' pictures wait here too). */
  let afterPictures: Promise<void> = Promise.resolve()
  const oneAtATime = <T,>(job: () => Promise<T>): Promise<T> => {
    const run = afterPictures.then(job)
    afterPictures = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  /** The conversations deleted in this run: a picture still being taken for a note of theirs is
   *  not kept (deleteSession has removed the ones there were). */
  const deletedSessions = new Set<string>()

  async function afterPicture(s: Site, id: string) {
    const p = page
    const shot = s.review.note(id)?.shot
    if (!p || !shot) return
    /** The note was removed, or its conversation deleted: it has no pictures any more. */
    const gone = () => {
      const note = s.review.note(id)
      return !note || (!!note.session && deletedSessions.has(note.session))
    }
    // A note taken back meanwhile has nothing to show: the area is as it was before it.
    const stillHere = () => !gone() && page === p && site === s && s.review.note(id)?.status === "done" && !s.review.note(id)?.takenBack && samePage(p.state().url, shot.url)
    try {
      const v = shot.viewport
      const frame = await settledCapture(p, pageFrame, { scroll: [Number(v.scrollX), Number(v.scrollY)], width: v.w, stillHere })
      if (!frame) return
      // The page has its scroll back while the picture is cut: only the area is kept.
      const file = await notePicture(frame, { bounds: shot.bounds, viewport: v }, s.review.note(id)?.n ?? 0)
      if (gone()) return
      const saved = await noteShots.save(id, "after", file.uri)
      // Gone while it was written: it goes again, and the note is not said to have it.
      if (gone()) return void noteShots.drop(id)
      if (saved && s.review.mark(id, { pictures: "both" })) changed(s)
    } catch (err) {
      log("warn", "no picture of the note's area after the agent was done", say(err))
    }
  }

  // ── the page before and after a turn (turn-pictures.ts) ─────────────────────────────────────────
  const turnPictures = createTurnPictures({
    page: () => page,
    site: () => site,
    boardOpen: () => !!board,
    shots: noteShots,
    frame: (p, ask) => pageFrame(p, ask),
    serial: oneAtATime,
    deleted: (id) => deletedSessions.has(id),
    changed: (s) => changed(s),
    log,
  })

  // ── the board (board.ts) ────────────────────────────────────────────────────────────────────────

  function closeBoardNow() {
    const b = board
    board = undefined
    b?.dispose()
  }
  const isRect = (r: unknown): r is Rect =>
    !!r && typeof r === "object" && (["x", "y", "width", "height"] as const).every((k) => typeof (r as Rect)[k] === "number" && Number.isFinite((r as Rect)[k])) && (r as Rect).width >= 1 && (r as Rect).height >= 1
  /** The open page four ways: a phone's and a desktop's, light and dark (light first), in the
   *  board's row of the open page. */
  /** The open page as the board shows it: the sizes and themes chosen (BoardShow; a phone and a
   *  desktop, light and dark, until something is). */
  function fourWays(): BoardPane[] {
    const url = page?.state().url
    if (!url || !/^https?:/i.test(url)) return []
    return pageWays(url, { name: phone().name, ...viewportOf(phone()) }, boardShowOf(store.settings().boardShow))
  }

  /** `b42.viewport` (Code Mode), for the project whose page is open, checked by the caller;
   *  `still` says whether it is yet, after a wait. Nothing here is written to the settings. */
  async function viewportCommand(p: Page, command: { op: string; key?: string; value?: unknown }, still: () => boolean): Promise<unknown> {
    // Keep an open note anchored to the layout it was written against. Reset and
    // closing the comparison must still work when the reviewer starts a note.
    if (command.op === "viewport.set" || (command.op === "viewport.compare" && command.value === true)) {
      const url = p.state().url
      if (await p.busy("resize")) throw new Error("Wait for the reviewer to finish the open note or edit before resizing.")
      if (!still() || p.state().url !== url) throw new Error("The page changed before the size check.")
    }
    switch (command.op) {
      case "viewport.current":
        return p.viewport()
      case "viewport.reset":
        return p.setViewport(null)
      case "viewport.set":
        return p.setViewport(viewportSize(command.key, command.value))
      case "viewport.compare": {
        if (typeof command.value !== "boolean") throw new Error("b42.viewport.compare: value must be true or false.")
        const mine = !!board && boardId === comparing
        // (The reviewer's own board is theirs: neither closed nor replaced.)
        if (!command.value) {
          if (mine) (closeBoardNow(), push())
          return { open: false }
        }
        if (board && !mine) throw new Error("The reviewer has the board open. Ask them to close it first.")
        const url = p.state().url
        if (!mine || board!.panes()[0]?.address !== url) {
          if (!/^https?:/i.test(url) || p.state().error) throw new Error("No page is ready.")
          await showBoard(compareWays(url), false, () => still() && p.state().url === url && !board)
          comparing = boardId
        }
        return { open: true, widths: [...COMPARE_WIDTHS] }
      }
    }
    throw new Error("There is no such command.")
  }

  /** The board made, or made again, of these frames; `discover`: look for the site's other pages.
   *  `still`: whether it is to be opened yet, once the page has said where it is scrolled. */
  function showBoard(list: BoardPane[], discover: boolean, still?: () => boolean) {
      if (!host.board) throw new Error("This window can't show the board.")
      if (!list.length) throw new Error("Open a page first: the board shows it side by side.")
      const at = page
      closeBoardNow()
      const open = (scroll?: number) => {
        if (still && !still()) throw new Error("The page changed before the comparison opened. Try again.")
        // (Asked twice meanwhile: the later one stands.)
        closeBoardNow()
        boardId = `b${++boards}`
        board = host.board!(list, {
          // The page's own session: a site's login is the same in every pane.
          partition: partitionOf(machine.local ? undefined : (machine as RemoteMachine).host),
          ...(scroll !== undefined ? { scroll } : {}),
          discover,
          onChange: push,
          onKey: () => void commands.closeBoard(),
        })
        // (Nothing is loaded until the window, keyed on the new id, says where frames go.)
        push()
      }
      // The panes start where the page is scrolled.
      return (at ? at.scrolled() : Promise.resolve(undefined)).then((where) => open(where?.fraction), () => open())
    }

  // ── the repo: its branch, and what is not committed ─────────────────────────────────────────────

  let repo: Repo | undefined
  const REPO_CHANGES_MAX = 200

  async function refreshRepo() {
    const b = backend
    const s = site
    const directory = s && siteSettings(s.origin)?.directory
    if (!b || !s || !directory) return void ((repo = undefined), push())
    try {
      // Cut where it is read: only the changes shown are counted.
      const found = await b.vcs(directory, REPO_CHANGES_MAX)
      if (backend !== b || site !== s) return
      repo = found
    } catch (err) {
      // A folder that can't be read, or no git there: no line about the repo.
      if (backend !== b || site !== s) return
      repo = undefined
      log("warn", "can't read the repo's state", say(err))
    }
    push()
  }

  // ── the app's own file history ──────────────────────────────────────────────────────────────────
  // On the computer the agent works on, the app snapshots a conversation's folder at each turn
  // boundary (snapshots.ts): when a run starts, when the agent is handed the next message
  // ("working"), when the run ends. The notes that finished at a boundary ran in the turn it ends,
  // and its two trees are what they changed: a note is taken back by reversing them, later turns
  // kept, and without any help from the backend. What the reviewer changes by hand between turns
  // is in the next turn's "before", so it is never reversed. A turn during which another
  // conversation ran in the same folder (the background one, or another project's) is
  // `shared`: its diff may hold the other's changes, so it is not reversed by itself.

  /** A snapshot at a turn boundary. `late`: it may hold changes of the turn it begins (it was
   *  taken after the agent had the message: slowly, where the backend does not wait for it, or
   *  the backend said it stopped waiting), so the turns on either side of it are not trusted. */
  type Shot = { tree: Promise<string | undefined>; late?: true }
  /** A turn under way, by conversation. `before` is undefined where nothing is snapshot (a folder
   *  on another computer, a conversation of no site's). */
  type OpenTurn = { span: Span; start: number; before?: Shot }
  /** When a conversation ran in a folder, in ticks: what tells two turns overlapped. */
  type Span = { session: string; dir: Promise<string | undefined>; from: number; to?: number }
  const turnsOpen = new Map<string, OpenTurn>()
  /** Turns that ended and are being written down: a take-back asked for meanwhile waits for them. */
  const finishing = new Set<Promise<void>>()
  let spans: Span[] = []
  let tick = 0
  /** Folders of conversations that are no site's, as the agent said. */
  const foreignDirs = new Map<string, string>()
  /** Backends that hold a message until its turn's "before" is taken (`beforeTurn`). */
  const waitsForBefore = new WeakSet<Client>()
  /** Where the backend does not wait, a boundary snapshot slower than this may have caught the
   *  agent's first changes of the turn it begins. */
  const LATE_SNAPSHOT_MS = 1000
  /** Folders snapshot once already in this run: their shadow index is warm, so the snapshots at
   *  turn boundaries read only what changed. */
  const warmed = new Set<string>()
  async function warm(directory: string | undefined) {
    const on = here()
    const dir = historyDir(directory)
    if (!dir || warmed.has(`${on.m.where}\0${dir}`)) return
    warmed.add(`${on.m.where}\0${dir}`)
    void on.sn.snapshot(dir)
  }

  /** A real path, or the path as it is when it can't be read. */
  const real = (m: Machine, p: string) => m.realpath(p).catch(() => m.path.resolve(p))
  /** Two folders share files: one is the other, or inside it. */
  async function overlap(a: string, b: string) {
    const m = machine
    const sep = m.path.sep
    const [x, y] = await Promise.all([real(m, a), real(m, b)])
    return x === y || x.startsWith(y.endsWith(sep) ? y : y + sep) || y.startsWith(x.endsWith(sep) ? x : x + sep)
  }

  /** The folder a conversation works in, as far as known without asking: a site's, or one the
   *  agent said. */
  function knownDir(id: string): string | undefined {
    const origin = owners.get(id)
    const own = origin !== undefined ? placeEntry(origin)?.directory : undefined
    return own && own !== missingFolder ? own : foreignDirs.get(id)
  }
  /** The folder a conversation works in, when known: a site's, or asked of the agent once. */
  function dirOf(id: string): Promise<string | undefined> {
    const known = knownDir(id)
    if (known) return Promise.resolve(known)
    const b = backend
    if (!b) return Promise.resolve(undefined)
    return b.session(id).then(
      (x) => (x && foreignDirs.set(id, x.directory), x?.directory),
      () => undefined,
    )
  }
  /** The folder, when its files are where the app can keep a history of them (this computer, or
   *  the one the agent runs on over ssh) and it is there. */
  /** The computer an action works on, and the app's file history of it: taken once, when the
   *  action begins, so an agent switched to another computer meanwhile does not have it read the
   *  history of one and write to the other's. */
  type On = { m: Machine; sn: Snapshots }
  const here = (): On => ({ m: machine, sn: snapshots })

  /** The folder, when the agent in use works where the app keeps a history; whether it is there
   *  is the snapshot's to find (with no call of its own to another computer). */
  const historyDir = (dir: string | undefined) => (dir && store.settings().server ? dir : undefined)

  async function localDir(dir: string | undefined, on: On = here()): Promise<string | undefined> {
    // The agent in use works in this computer's folders, or in its own computer's over ssh (`on.m`).
    if (!dir || !store.settings().server) return undefined
    try {
      return (await on.m.stat(dir)).kind === "dir" ? dir : undefined
    } catch {
      return undefined
    }
  }

  /** A turn boundary in a conversation. "start": a run began (a turn under way stays). "next":
   *  the agent was handed the next message, which ends one turn and begins another. "end": the
   *  run ended. `messages`: the notes that finished here, which ran in the turn that ends. */
  function turnEdge(session: string, kind: "start" | "next" | "end", messages: string[]) {
    const was = turnsOpen.get(session)
    if (kind === "start" && was) return
    const dir = was?.span.dir ?? dirOf(session)
    // Only a site's conversations are snapshot; any other is followed for what overlaps.
    const asked = Date.now()
    const on = here()
    // A folder that is not there has no snapshot: the snapshot says so, in its one call.
    const shot: Shot | undefined = owners.has(session) ? { tree: dir.then(async (d) => (historyDir(d) ? on.sn.snapshot(d!) : undefined)) } : undefined
    // The backend gave the agent the message without waiting for this: a slow one may hold the
    // agent's first changes. (Known before the turn that ends here is written down.)
    if (shot && kind !== "end" && !(backend && waitsForBefore.has(backend)))
      void shot.tree.then(() => {
        if (Date.now() - asked > LATE_SNAPSHOT_MS) shot.late = true
      })
    if (was) {
      turnsOpen.delete(session)
      was.span.to = ++tick
      // Another conversation's time in a folder overlaps this turn when it had not ended by the
      // time this began: all of those are known now. (Which folder they are in, maybe not yet.)
      const others = spans.filter((o) => o !== was.span && o.session !== session && (o.to ?? Infinity) > was.span.from)
      const done = finishTurn(session, was, shot, messages, others)
      finishing.add(done)
      void done.finally(() => finishing.delete(done))
      // What no turn under way can overlap any more is let go.
      const first = Math.min(...[...turnsOpen.values()].map((o) => o.span.from))
      spans = spans.filter((o) => o.to === undefined || o.to > first)
    }
    if (kind === "end") return
    const span: Span = { session, dir, from: ++tick }
    spans.push(span)
    turnsOpen.set(session, { span, start: Date.now(), ...(shot ? { before: shot } : {}) })
  }

  /** A turn has ended: its two trees go into the folder's log, with whether another conversation
   *  was at work in the folder meanwhile. */
  async function finishTurn(session: string, t: OpenTurn, after: Shot | undefined, messages: string[], others: Span[]) {
    // The history of the computer the turn ran on, should another agent be in use by the time it is written.
    const sn = snapshots
    try {
      const [dir, before, done] = await Promise.all([t.span.dir, t.before?.tree, after?.tree])
      if (!dir || !before || !done || (before === done && !messages.length)) return
      // An empty "before" of a folder that has files is a snapshot that went wrong: kept, it
      // would read as every file added.
      if (before === EMPTY_TREE && done !== EMPTY_TREE) return log("warn", "a turn began with an empty snapshot of a folder with files; not kept", dir)
      const shared = (await Promise.all((await Promise.all(others.map((o) => o.dir))).map((d) => !!d && overlap(d, dir)))).some(Boolean)
      const untrusted = !!(t.before?.late || after?.late)
      await sn.addTurn(dir, {
        session,
        start: t.start,
        before,
        after: done,
        messages,
        ...(shared ? { shared: true as const } : {}),
        ...(untrusted ? { untrusted: true as const } : {}),
      })
    } catch (err) {
      log("warn", "can't keep what a turn changed", say(err))
    }
  }

  /** Events were missed: where a turn began or ended is not known any more, so the turns under
   *  way are dropped (their notes are taken back the old way). */
  function forgetTurns(session?: string) {
    for (const [id, t] of turnsOpen) {
      if (session && id !== session) continue
      turnsOpen.delete(id)
      t.span.to = ++tick
    }
  }

  /** Whether a conversation is at work in the folder now, as far as the app knows. */
  async function folderBusy(dir: string) {
    for (const t of turnsOpen.values()) {
      const d = await t.span.dir
      if (d && (await overlap(d, dir))) return true
    }
    return false
  }

  /** The note's turn in the app's history, when it can be taken back from there: on this
   *  computer, not shared with another conversation, not taken back already. */
  async function noteTurn(s: Site, note: { session: string; message: string }, on: On = here()) {
    const dir = await localDir(siteSettings(s.origin)?.directory, on)
    if (!dir) return undefined
    await Promise.all(finishing)
    const h = await on.sn.history(dir)
    const turn = h.turns.findLast((t) => t.session === note.session && t.messages.includes(note.message))
    if (!turn) return undefined
    const reversed = h.restores.some((r) => r.turns.includes(turn.id))
    return { dir, turn, reversed, on }
  }

  /** The finished notes on the list that ran in these turns and are not taken back. */
  function notesOf(turns: Turn[]) {
    const out: Array<{ s: Site; id: string; n: number; text: string }> = []
    for (const s of sites.values())
      for (const row of s.review.rows()) {
        const note = s.review.note(row.id)
        if (!note?.message || row.status !== "done" || row.takenBack) continue
        if (turns.some((t) => t.session === note.session && t.messages.includes(note.message!))) out.push({ s, id: row.id, n: row.n, text: row.text })
      }
    return out
  }

  /** Takes turns back from the history: the files are reversed (or nothing is), the notes they
   *  hold say "restored", and the restore is kept for /redo and for telling the agent. Throws a
   *  sentence for the reviewer when it does not apply. `was`: what a dry run of the same turns
   *  found just before, taken as it is when the files have not changed since. */
  async function restore(dir: string, session: string, turns: Turn[], on: On = here(), was?: Reversal) {
    const notes = notesOf(turns)
    // The files and the restore's record are one step where the files are: a link that drops
    // meanwhile leaves both made, or neither.
    const done = await on.sn.takeBack(dir, turns, { session, time: Date.now(), turns: turns.map((t) => t.id), notes: notes.map((x) => x.id) }, was).catch((err) => {
      if (err instanceof Refused) throw err
      log("warn", "can't take back from the file history", say(err))
      if (cutOff(on.m, err)) throw new Error(`The connection to ${on.m.where} ended while the app was taking this back there, so it may have been done. Look at the note again once ${on.m.where} is back.`)
      throw new Error("The app could not read its own history of these files, so it can't take this back by itself. Ask the agent to reverse it instead.")
    })
    if (!done) throw new Error("Its files were changed since in the same places, so the app can't take it back by itself. Ask the agent to reverse it instead.")
    // Nothing changed: there is nothing to tell the agent, nor to bring back.
    if (!done.files.length) throw new Error("The app saw no file change of the agent's there, so it has nothing to put back. Ask the agent to reverse it instead.")
    for (const x of notes) if (x.s.review.mark(x.id, { takenBack: "restored" })) changed(x.s)
    showFiles(site)
    return notes
  }

  /** Whether a call to another computer failed because its link went, not by what it found. */
  const cutOff = (m: Machine, err: unknown) => !m.local && (m.reach().status !== "up" || /connection ended|Can't reach|was closed/.test(String((err as Error)?.message ?? err)))

  /** The newest restore of a conversation that can still be brought back: the agent has not
   *  been told of it yet. */
  async function lastRestore(dir: string, session: string, on: On = here()): Promise<Restore | undefined> {
    return (await on.sn.history(dir)).restores.findLast((r) => r.session === session && !r.told)
  }
  /** Whether a message on its way already says the restore was made. */
  const onItsWay = (r: Restore) => [...carrying.values()].some((c) => c.restores.includes(r.id))

  /** Brings a restore back: the files go forward again, its notes are no longer taken back. */
  async function unrestore(dir: string, r: Restore, on: On = here()) {
    // The files and forgetting the restore are one step where the files are.
    const applied = await on.sn.bringBack(dir, r).catch((err) => {
      if (err instanceof Refused) throw err
      log("warn", "can't bring back from the file history", say(err))
      if (cutOff(on.m, err)) throw new Error(`The connection to ${on.m.where} ended while the app was bringing this back there, so it may have been done. Look again once ${on.m.where} is back.`)
      return false
    })
    if (!applied)
      throw new Error("Those files were changed since in the same places, so the app can't bring it back by itself.")
    for (const s of sites.values()) {
      let touched = false
      for (const id of r.notes) if (s.review.note(id)?.takenBack === "restored") touched = s.review.mark(id, { takenBack: undefined }) || touched
      if (touched) changed(s)
    }
    showFiles(site)
  }

  /** Messages on their way that carry the line about take-backs, by message id: the take-backs
   *  are final (`told`) once the agent has the message ("working"), and stay as they are when it
   *  never gets it (cancelled, a Stop, the agent's process or the app ending first). */
  const carrying = new Map<string, { session: string; dir: string; restores: string[]; sn: Snapshots }>()
  /** The agent has the message `id`: what it carries is told. */
  function delivered(id: string) {
    const c = carrying.get(id)
    if (!c) return
    carrying.delete(id)
    for (const r of c.restores) void c.sn.updateRestore(c.dir, r, { told: true })
  }
  /** The conversation will not get what is on its way to it (its queue ran dry without it, it was
   *  stopped, the backend went): the take-backs stay untold, for the next message to say. */
  function undelivered(session?: string, id?: string) {
    for (const [m, c] of carrying) if ((session === undefined || c.session === session) && (id === undefined || m === id)) carrying.delete(m)
  }

  /** Sends a message to a conversation, with the line about what the app took back by itself in
   *  front when there is such a line to say (with no text: the line alone). They are final once
   *  the agent has the message, by its id, which `send` must send it with. */
  async function telling<T extends { id: string } | void>(session: string, text: string, send: (text: string, id?: string) => Promise<T>, id?: string): Promise<T> {
    // Where the app keeps no history, the message goes as it is, at once. The log is read once and
    // kept: a message asks nothing of another computer before it goes (a folder that is not there
    // has no log, so nothing to say).
    const on = here()
    const dir = historyDir(knownDir(session))
    if (!dir) return send(text, id)
    // A log that can't be read now (the link is down) says nothing this time; what it holds is
    // kept there, and the next message says it.
    const h = await on.sn.history(dir).catch((err) => void log("warn", "can't read the file history before a message", say(err)))
    if (!h) return send(text, id)
    const untold = h.restores.filter((r) => r.session === session && !r.told)
    if (!untold.length) return send(text, id)
    const mid = id ?? need().messageId()
    const ids = new Set(untold.flatMap((r) => r.notes))
    const named = [...sites.values()].flatMap((s) => s.review.rows().filter((r) => ids.has(r.id)).map((r) => ({ n: r.n, text: r.text })))
    const turns = h.turns.filter((t) => untold.some((r) => r.turns.includes(t.id)))
    const others = turns.filter((t) => !t.messages.length).length
    const line = toldLine(named, others)
    const entry = { session, dir, restores: untold.map((r) => r.id), sn: on.sn }
    carrying.set(mid, entry)
    try {
      const result = await send(text ? `${line}\n\n${text}` : line, mid)
      // A backend that named the message otherwise: its events say that id.
      if (result && result.id !== mid && carrying.get(mid) === entry) carrying.set(result.id, entry)
      return result
    } catch (err) {
      undelivered(session, mid)
      throw err
    }
  }

  /** Before something that is not a message (a summary, an agent's own command): the line goes
   *  first, alone, when there is one to say, so the agent is not left believing what was taken
   *  back is still there, and a summary does not lose what was. */
  async function tellFirst(session: string) {
    const on = here()
    const dir = historyDir(knownDir(session))
    if (!dir || !(await on.sn.history(dir).catch(() => undefined))?.restores.some((r) => r.session === session && !r.told)) return
    const b = need()
    await startsRun(session, () => telling(session, "", (text, id) => b.prompt(session, { ...(id ? { id } : {}), text })))
  }

  // ── checkpoints ─────────────────────────────────────────────────────────────────────────────────
  // A named point in a conversation. It is a line in the transcript, kept by the app; going back
  // to it puts back the files the agent changed since, from the app's own history.

  const CHECKPOINT_NAME_MAX = 60
  const checkpointsOf = (id: string): Checkpoint[] =>
    Object.values(store.settings().sites)
      .flatMap((entry) => entry.checkpoints ?? [])
      .filter((c) => c.session === id)
  const checkpointMarker = (c: Checkpoint): ChatMarker => ({ kind: "marker", id: `checkpoint:${c.id}`, time: c.time, tone: "info", text: c.name, checkpoint: c.id })

  /** The transcript with the conversation's checkpoints in it, each before the first thing that
   *  happened after it. */
  function withCheckpoints(id: string, items: ChatItem[]): ChatItem[] {
    const out = [...items]
    for (const c of checkpointsOf(id).sort((a, b) => a.time - b.time)) {
      const at = out.findIndex((i) => i.time > c.time)
      out.splice(at < 0 ? out.length : at, 0, checkpointMarker(c))
    }
    return out
  }

  // ── the page ────────────────────────────────────────────────────────────────────────────────────

  /** The pins the page draws. While the agent can't be reached nothing is being worked on,
   *  whatever the last word from it was: those pins show as paused, like their rows. */
  function pinsOf(review: Review) {
    const held = heldSessions()
    const pins = review.pins((session) => held.has(session))
    // (An agent on another computer out of reach works on there: its notes stay working.)
    return connection.status === "offline" && !connection.away ? pins.map((p) => (p.status === "working" || p.status === "asking" ? { ...p, status: "paused" as const } : p)) : pins
  }
  /** The conversations that wait on the reviewer's answer: a permission or a question of theirs. */
  function heldSessions() {
    return new Set([...permissions.values(), ...questions.values()].map((a) => a.session))
  }


  /** What the note card offers after "/": names and one-line hints. The prompts stay in main. */
  const NOTE_TEMPLATES = (TEMPLATES as Array<{ name: string; hint: string }>).map(({ name, hint }) => ({ name, hint }))

  /** Tells the overlay its note was not taken, so it does not show "Sent" for something that went
   *  nowhere: the card (or the canvas batch) comes back with the reason. */
  function refuseNote(raw: unknown, why: string) {
    const id = typeof raw === "object" && raw !== null ? (raw as { id?: unknown }).id : undefined
    if (typeof id === "string" && id.length <= 64) page?.send({ type: "captured", id, ok: false, why })
  }

  /** The page's state changed: it loads, it is somewhere else. */
  function onPageChange() {
    const url = page?.state().url ?? ""
    flows.pageChanged()
    roomForFlow()
    // A take's site is shown in the place of the reviewer's: it is not a site of its own, nor the
    // address to come back to.
    if (url && takes.which(url) !== undefined) return push()
    if (url) (blocked = undefined), (elsewhere = undefined)
    // The page went somewhere else (another address, or nothing): what it asked for there is not answered.
    if (download && pageAt() !== download.at) dropDownload("the page went elsewhere")
    if (url && url !== store.settings().lastUrl) {
      lastWrite = { url, before: store.settings().lastUrl }
      store.update((s) => void (s.lastUrl = url))
    }
    const before = site?.origin
    switchSite(placeOf(url))
    // No document to place pins on (the load failed, the page crashed or is empty): no pin is
    // unplaced. A new one says again ("ready").
    if (!url || page?.state().error) site?.review.setUnplaced([])
    // Where a project's site was last open, and when, for coming back to it (openProject): said
    // when the page comes to the site too, at the address it had before or not.
    const at = originOf(url) ? site?.origin : undefined
    if (at && siteSettings(at) && (siteSettings(at)!.url !== url || at !== before)) store.update((s) => void (s.sites[at] && Object.assign(s.sites[at], { url, seen: Date.now() })))
    push()
  }

  function onPage(msg: PageMessage) {
    const s = site
    if (!s) return void (msg.type === "note" && refuseNote(msg.note, "no site is open"))
    const review = s.review
    switch (msg.type) {
      case "ready":
        // A new document starts in notes mode with the brush off; if it comes back in edit mode
        // (a reload while editing), the overlay says so right after this.
        pageMode = { canvas: false, motion: false, brush: false }
        pageEdits = 0
        // Nor has it placed any pin yet: what the document before said is not this one's.
        review.setUnplaced([])
        takesTold = "" // (told by the push below)
        timings.document(s.origin, page?.state().url ?? "")
        flows.document()
        page?.send({ type: "state", enabled: review.enabled, draft: review.draft, pins: pinsOf(review), templates: NOTE_TEMPLATES })
        // The docks the window draws: none of the overlay's own for those, from the first frame.
        if (docks.length) page?.send({ type: "docks", hosted: [...docks] })
        return push()
      case "mode":
        // The overlay's own keys change it too (mod+U/P/O/I, Esc, a note sent): the top bar follows.
        pageMode = { canvas: msg.mode === "canvas", motion: msg.mode === "motion", brush: msg.brush === true }
        pageEdits = typeof msg.edits === "number" && msg.edits > 0 && msg.edits < 1000 ? Math.floor(msg.edits) : 0
        return push()
      case "toggle":
        review.enabled = typeof msg.enabled === "boolean" ? msg.enabled : !review.enabled
        page?.send({ type: "enabled", enabled: review.enabled })
        return changed(s)
      case "draft":
        review.draft = msg.draft ?? null
        store.saveReview(reviewKey(s.origin), () => review.stored())
        return
      case "pin":
        // A pin was clicked on the page: the window shows that note. Only an id we know goes on.
        if (typeof msg.id === "string" && review.note(msg.id)) host.emit("note", { id: msg.id })
        return
      case "take": {
        // A take's number key with the keyboard in the page (input.js): as in the window.
        const n = (msg as { n?: unknown }).n
        if (takes.state() && typeof n === "number" && Number.isInteger(n) && n >= 0) void commands.showTake(n)
        return
      }
      case "panel":
        // A hosted pane's view, or a ping's answer: the window's to read, carried as it came.
        // (What is in it is the page's: the window draws it as text.)
        if (isPane(msg.panel)) host.emit("panel", msg as PanelMessage)
        return
      case "pins-placement":
        review.setUnplaced(Array.isArray(msg.unplaced) ? (msg.unplaced as string[]) : [])
        return push()
      case "edits-shown": {
        // The overlay switched a canvas note's edits off or on, as asked (see beforePicture).
        const key = `${String(msg.id)}:${msg.show === true}`
        editsShown.get(key)?.()
        editsShown.delete(key)
        return
      }
      case "frame-shown": {
        // The overlay did what a "frame" asked and drew it (see pageFrame). Its width is the page's to say.
        const id = String(msg.id)
        const w = (msg.viewport as { w?: unknown } | undefined)?.w
        framesShown.get(id)?.(typeof w === "number" && Number.isFinite(w) ? w : undefined)
        framesShown.delete(id)
        return
      }
      case "note": {
        // The page can call the binding with anything; only a well-formed note goes further.
        const note = pageNote(msg.note)
        if (note) void onNote(s, note)
        else {
          log("warn", "the page sent a malformed note; ignored")
          refuseNote(msg.note, "the app could not read the note")
        }
        return
      }
    }
  }

  async function onNote(s: Site, pn: PageNote) {
    // Where the note was made is for main to say, not the page: the URL goes into the prompt.
    const url = page?.state().url
    if (url) pn = { ...pn, url }
    // A template with no words is still a note ("/grade"), and so are canvas edits or new CSS
    // rules with no words; words with none of those need words.
    if (!noteWords(pn).trim()) {
      log("warn", "the page sent an empty note; ignored", pn.id)
      return refuseNote(pn, "there is nothing in it the app can send")
    }
    const note = s.review.add({ ...pn, text: noteWords(pn) })
    // (No answer to the second: it has the id of the first, whose own answer is on its way.)
    if (!note) return log("warn", "the page sent a note twice; the second is ignored", pn.id)
    // At once, before its pictures: the agent stops writing now, and not after another round.
    const source = pn.supersedesVariant ? s.review.supersede(note.id, pn.supersedesVariant) : undefined
    if (source) void stopSuperseded(s, source.id)
    if (pn.template === "variants")
      timings.submitted(note.id, { site: s.origin, url: pn.url, agent: machine.local ? "local" : "ssh", lane: note.lane, hmr: page?.state().hmr ?? false })
    changed(s)
    let files: PromptFile[] = []
    let before: Frame | undefined
    const pasted = pn.images ?? []
    // The page draws while its pictures are taken, in a hidden window too (the overlay's answers come a frame or two later).
    const frames = page?.holdFrames()
    try {
      // The overlay hid its note card and pins two frames ago; outlines and strokes stay drawn.
      const shot = page ? await page.capture() : undefined
      // A canvas note's picture shows the page after the edits; take one from before them too.
      if (shot && (pn.edits || pn.css)) before = await beforePicture(pn.id)
      // The pictures are taken: the overlay may take the next selection while the JPEGs are made.
      page?.send({ type: "captured", id: pn.id })
      if (shot) files = await noteImages(shot, pn, note.n, before)
      // The first picture is the area as it is now (for a canvas note, as it was before the
      // reviewer's edits): what the agent's result will be looked at beside.
      if (files[0] && (await noteShots.save(note.id, "before", files[0].uri))) s.review.mark(note.id, { pictures: "before" })
    } catch (err) {
      before = undefined
      page?.send({ type: "captured", id: pn.id })
      log("warn", "screenshot failed; the note goes without one", say(err))
    }
    frames?.()
    const shots =(before ? files.length - 1 : files.length) as 0 | 1 | 2
    const text = notePrompt(pn, note.n, { images: shots, references: pasted.length, before: !!before })
    const payload = { text, files: [...files, ...pasted] }
    outbox.set(note.id, payload)
    // On disk in the background: a note held behind another must outlive a restart, and a quit
    // waits for the write. Not awaited here, or two notes made together could be queued out of
    // order. (deliver writes it again, with its message id, and waits for that before it sends.)
    void outboxFiles.save(note.id, payload)
    s.review.sending(note.id)
    await enqueue(s, note.id, note.lane)
  }

  /** How long the overlay gets to switch a canvas note's edits off or on. It answers two frames
   *  after it did; a page that is reloading, or an overlay that doesn't know the message, never does. */
  const EDITS_SHOWN_MS = 1000
  /** Who waits for which "edits-shown", by `${note id}:${show}`. */
  const editsShown = new Map<string, () => void>()

  /** Asks the overlay to show or hide a canvas note's edits. Resolves true once it says it has,
   *  false when it did not answer in time. */
  function showEdits(id: string, show: boolean): Promise<boolean> {
    const key = `${id}:${show}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        editsShown.delete(key)
        resolve(false)
      }, EDITS_SHOWN_MS)
      editsShown.set(key, () => {
        clearTimeout(timer)
        resolve(true)
      })
      page?.send({ type: "edits", id, show })
    })
  }

  /** The page as it was before a canvas note's edits: they are switched off for one picture, then
   *  on again, whatever happens in between. Undefined when the overlay did not answer or the
   *  capture failed: the note then goes with the picture from after the edits only. */
  async function beforePicture(id: string): Promise<Frame | undefined> {
    const from = page
    if (!from) return
    let shot: Frame | undefined
    const hidden = await showEdits(id, false)
    try {
      if (hidden) shot = await from.capture()
      else log("warn", "the page did not hide the canvas edits in time; the note goes without a before picture", id)
    } catch (err) {
      log("warn", "the before picture failed; the note goes with the after picture only", say(err))
    }
    // Back on, always: after a timeout too, since the overlay may have hidden them and only its
    // answer was lost. An overlay that answered is waited for, so the reviewer gets the page back
    // as they left it; one that did not is only told.
    if (hidden) await showEdits(id, true)
    else from.send({ type: "edits", id, show: true })
    return shot
  }

  /** How long the overlay gets to answer a "frame". It does two frames after it did what was
   *  asked; a page that is reloading, or one without the overlay, never does. */
  const FRAME_SHOWN_MS = 1000
  /** Who waits for which "frame-shown", by the id it was asked with. */
  const framesShown = new Map<string, (width: number | undefined) => void>()
  let frameAsked = 0

  /** Asks the overlay on `p` for a frame (`HostMessage` "frame": the layer and the scroll held
   *  for a picture, given back, or left alone). Resolves with the page's width in CSS px once the
   *  overlay has drawn it, undefined when it did not answer in time. */
  function pageFrame(p: Page, ask: { hold?: boolean; scroll?: [number, number] } = {}): Promise<number | undefined> {
    const id = `f${++frameAsked}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        framesShown.delete(id)
        resolve(undefined)
      }, FRAME_SHOWN_MS)
      framesShown.set(id, (width) => {
        clearTimeout(timer)
        resolve(width)
      })
      p.send({ type: "frame", id, ...ask })
    })
  }

  /** The conversations the reviewer's Stop is emptying. */
  const stopping = new Set<string>()
  async function stopAll(b: Client, id: string) {
    // Stop is for what is queued too, not only the run under way. Left in a queue, the rest went
    // on by itself later: the app's own queue (the notes waiting for their turn) is pumped again
    // on every reconnect and restart, and any prompt wakes the agent's.
    // The app's first: the end of the run, or a cancel below, pumps the lane again.
    // At every address of the project: a note waiting at another one would go by itself when
    // the page is back there.
    const of = laneOf(id)
    cut.delete(id) // (this Stop is the reviewer's: nothing goes on after it)
    for (const s of sites.values()) if (of && placeEntry(s.origin)?.directory === of.directory && s.review.cancelHeld(of.lane)) changed(s)
    // Then the run: interrupting first leaves the agent's queue parked, so nothing in it is
    // delivered while it is emptied.
    const stopped = await b.stop(id)
    const queued = await b.waiting(id)
    // A cancelled note stays on the list as stopped, with Retry (its inbox event moves it).
    await Promise.all(queued.map((item) => b.cancelQueued(id, item)))
    if (stopped) return
    // Nothing was running: the busy shown was out of date. What the agent says now is.
    forgetBusy(id)
    const now = await b.session(id)
    if (now && session?.id === id) (session = { ...session, busy: now.busy }), push()
  }

  /** The conversations where a note was stopped to make room for another, by the source note: what
   *  waits there goes on afterwards, as it does not after the reviewer's own Stop. */
  const cut = new Map<string, { s: Site; id: string; lane: Lane }>()

  /** Stops a note another one took the place of, and nothing else: the agent is asked by the
   *  message, so a run that began meanwhile goes on. What it wrote so far stays. The other note is
   *  sent once the agent says the run ended (`carryOn`), never before. */
  async function stopSuperseded(s: Site, id: string) {
    const note = s.review.note(id)
    const b = backend
    // Not sent (it was cancelled), or being sent: `deliver` comes back here once it is.
    if (!b || !note?.session || !note.message || (note.status !== "queued" && note.status !== "working")) return
    const session = note.session
    cut.set(session, { s, id, lane: note.lane })
    try {
      if (await b.stop(session, note.message)) return
      // It is not with the agent any more: its end is on its way here, or was missed.
      forgetBusy(session)
      await settle(s)
    } catch (err) {
      // The other note waits for the run's own end then, like any note.
      log("warn", "can't stop the round of variants another note takes the place of", say(err))
    }
    carryOn()
  }

  /** The runs stopped for another note that are over: that note goes, and what waited behind it. */
  function carryOn() {
    for (const [session, { s, id, lane }] of cut) {
      const status = s.review.note(id)?.status
      if (busy.get(session) || status === "queued" || status === "working") continue
      void pump(s, lane)
      // Its message wakes the agent's own queue. Without one (cancelled, taken off the list, sent
      // to a newer conversation) that queue is told to go on.
      if (s.review.urgent(lane)) continue
      cut.delete(session)
      void backend?.resume(session).catch((err) => log("warn", "can't go on with what waited", say(err)))
    }
  }

  /** A note that is ready to go waits its turn, and goes at once when its lane is free. */
  async function enqueue(s: Site, id: string, lane: Lane) {
    s.review.hold(id)
    changed(s)
    await pump(s, lane)
  }

  /** Whether each conversation is running, as the event stream last said (its runs starting and
   *  ending). Absent is not known: nothing said since the stream connected, reconnected or had a
   *  gap there. `busyEpoch` counts the times it was all forgotten, so an answer to a question asked
   *  before that is not taken for knowledge. */
  const busy = new Map<string, boolean>()
  let busyEpoch = 0
  function forgetBusy(id?: string) {
    if (id) return void busy.delete(id)
    busy.clear()
    busyEpoch++
  }

  /** Sends a prompt, typed or the app's own (take back, commit, start the site), which starts a run: the conversation counts as busy from now, so a
   *  note made before the stream says so waits for it. Not known again when it was refused. */
  async function startsRun<T>(id: string, send: () => Promise<T>): Promise<T> {
    busy.set(id, true)
    try {
      return await send()
    } catch (err) {
      forgetBusy(id)
      throw err
    }
  }

  /** Sends something that may start a run or may not (a summary that finds nothing to summarise):
   *  busy while it is sent, so no note goes beside it, then unknown, so the next note asks the
   *  server, and the notes waiting are looked at again. A prompt always starts one: startsRun. */
  async function mayStartRun<T>(id: string, send: () => Promise<T>): Promise<T> {
    busy.set(id, true)
    try {
      return await send()
    } finally {
      forgetBusy(id)
      for (const s of sites.values()) pumpSite(s)
    }
  }

  /** Whether a conversation is running: what the stream said, or the agent when it said nothing. */
  async function isBusy(b: Client, id: string): Promise<boolean> {
    const known = busy.get(id)
    if (known !== undefined) return known
    const epoch = busyEpoch
    const running = !!(await b.session(id))?.busy
    // A run that started or ended while this was asked is newer than the answer.
    if (epoch === busyEpoch && !busy.has(id)) busy.set(id, running)
    return running
  }

  const pumping = new Set<string>()
  /** Sends the next waiting note of a lane, when the lane has none with the agent and its
   *  conversation is not busy with something else (a message typed in the chat). One note is one
   *  turn that way, so what the agent changed for it can be shown and taken back by itself. */
  async function pump(s: Site, lane: Lane) {
    const key = `${s.origin}\n${lane}`
    if (pumping.has(key)) return
    pumping.add(key)
    try {
      for (;;) {
        const next = s.review.next(lane)
        // Out of reach: the notes wait until the agent is back, which settles them and comes here.
        // (So do the notes of a site whose agent was left while this waited for an answer.)
        if (!next || !backend || connection.status !== "online" || sites.get(s.origin) !== s) return
        try {
          if (await isBusy(backend, await laneSession(s, lane))) return
        } catch (err) {
          if (connection.status !== "online") return
          s.review.failed(next.id, say(err))
          changed(s)
          continue
        }
        // The agent ended while this was asked, or another note took the lane: looked at again.
        if (connection.status !== "online" || sites.get(s.origin) !== s) return
        if (s.review.next(lane) !== next) continue
        if (!s.review.release(next.id)) return
        changed(s)
        await deliver(s, next.id, lane)
        // It could not be sent: the lane is still free for the one after it.
        if (s.review.note(next.id)?.status !== "failed") return
      }
    } finally {
      pumping.delete(key)
    }
  }

  function pumpSite(s: Site) {
    void pump(s, "main")
    void pump(s, "bg")
  }

  async function deliver(s: Site, id: string, lane: Lane) {
    const payload = outbox.get(id) ?? (await outboxFiles.read(id))
    try {
      if (!payload) throw new Error("The app was restarted, so this note's screenshot is gone. Write the note again.")
      outbox.set(id, payload)
      if (s === site) await today()
      const target = await laneSession(s, lane)
      payload.id ??= backend!.messageId()
      // On disk with the id it goes by before it goes: after a restart it is retried under the
      // same id, which the agent does not queue twice.
      await outboxFiles.save(id, payload)
      // Another note took its place while it was made ready: it does not go.
      if (s.review.giveUp(id)) return changed(s)
      const b = backend!
      const first = s.review.note(id)?.first
      timings.sending(id)
      const sent = await telling(target, payload.text, (text, mid) => b.prompt(target, { ...(mid ? { id: mid } : {}), text, files: payload.files, ...(first ? { first } : {}) }), payload.id)
      s.review.sent(id, sent.id, target)
      // Its message wakes the queue there, and a run of its own that fails is not one cut short.
      if (first) cut.delete(target)
      // …or while it was on its way.
      if (s.review.note(id)?.superseded) void stopSuperseded(s, id)
      void autoName(target, s.review.rows().find((r) => r.id === id)?.text ?? "")
    } catch (err) {
      s.review.failed(id, say(err))
    }
    changed(s)
  }

  /** The conversation a lane's notes go to. The background one is made on its first note: a child
   *  of the main one, on the same model and folder, so its queue runs beside the main queue. */
  async function laneSession(s: Site, lane: Lane): Promise<string> {
    if (!backend) throw new Error(connection.status === "unconfigured" ? "Connect an agent first." : "The agent can't be reached.")
    const saved = siteSettings(s.origin)
    if (!saved) throw new Error("Pick this site's folder first.")
    if (s === site && !session) await openSite()
    const main = mainOf(s.origin)
    if (!main) throw new Error("No conversation is open for this site.")
    if (lane === "main") return main
    const known = bgOf(s.origin)
    if (known && (await backend.session(known))) return known
    // One per conversation, whichever address its notes come from.
    let pending = backgrounds.get(main)
    if (!pending) {
      const b = backend
      pending = (async () => {
        const parent = await b.session(main)
        const made = await b.createSession({
          directory: saved.directory,
          parent: main,
          title: "Background notes",
          ...(parent?.model ? { model: parent.model } : {}),
        })
        owners.set(made.id, s.origin)
        setProject(saved.directory, (p) => void ((p.bg ??= {})[main] = made.id))
        return made.id
      })()
      backgrounds.set(main, pending)
      void pending.catch(() => undefined).finally(() => backgrounds.delete(main))
    }
    return pending
  }
  /** A finished note that can be taken back, and how that would go now. The app reverses its turn
   *  from its own file history when nothing is at work in the folder, the turn was not shared
   *  with another conversation, and its reverse applies to the files as they are ("restored":
   *  later changes stay). Else only the agent can take it out ("asked"). */
  async function takeBack(id: unknown) {
    const s = site
    const found = typeof id === "string" ? s?.review.note(id) : undefined
    if (!s || !found?.session || !found.message || found.status !== "done") throw new Error("Only a finished note can be taken back.")
    if (found.takenBack) throw new Error("This note was already taken back.")
    const note = found as typeof found & { session: string; message: string }
    const b = need()
    const on = here()
    const info = await b.session(note.session)
    if (!info) throw new Error("Its conversation no longer exists.")
    const mine = await noteTurn(s, note, on)
    // Taken back already, and the note does not say so: the take-back was made there while the
    // link dropped before its answer came. Its notes say so now.
    if (mine?.reversed) {
      const r = (await on.sn.history(mine.dir)).restores.find((x) => x.turns.includes(mine.turn.id))
      for (const st of sites.values()) {
        let touched = false
        for (const nid of r?.notes ?? [note.id]) if (st.review.note(nid) && !st.review.note(nid)!.takenBack) touched = st.review.mark(nid, { takenBack: "restored" }) || touched
        if (touched) changed(st)
      }
      throw new Error("This note was already taken back.")
    }
    // A turn that changed nothing the app saw (the agent worked in a nested repository, an
    // ignored file, outside the folder) has nothing to put back: the agent is asked.
    const usable = !!mine && !mine.reversed && !mine.turn.shared && !mine.turn.untrusted && mine.turn.before !== mine.turn.after
    const dry = usable && !info.busy && !(await folderBusy(mine.dir)) ? await mine.on.sn.reverse(mine.dir, [mine.turn], true).catch((err) => void log("warn", "can't tell whether the file history can take it back", say(err))) : undefined
    const files = dry?.files ?? []
    return { s, note, how: (files.length ? "restored" : "asked") as TakeBackWay, mine, files, dry: dry ?? undefined }
  }

  /** What the agent changed for a note: its turn from the app's history (a shared turn's may hold
   *  another conversation's changes too). null: not known (no turn was kept for it), not "no file
   *  changed". */
  async function diffOf(s: Site, note: { session: string; message: string }, mine?: Awaited<ReturnType<typeof noteTurn>>): Promise<FileChange[] | null> {
    need()
    const turn = mine ?? (await noteTurn(s, note))
    return turn ? turn.on.sn.diff(turn.dir, turn.turn.before, turn.turn.after) : null
  }

  /** Two alt+Enter notes in a row must not make two background conversations. */
  const backgrounds = new Map<string, Promise<string>>()

  // ── commands from the window ────────────────────────────────────────────────────────────────────

  /** The app's own slash commands, as "/" lists them, above the agent's. */
  const BUILTINS: SlashCommand[] = [
    { name: "compact", description: "Summarise the conversation to free up context", builtin: true },
    { name: "new", description: "Start a new conversation", builtin: true },
    { name: "clear", description: "Start a new conversation (the same as /new)", builtin: true },
    { name: "undo", description: "Take back the files the agent changed in its last turn", builtin: true },
    { name: "redo", description: "Bring back what /undo took away", builtin: true },
    { name: "rename", description: "Name this conversation: /rename new name", builtin: true },
    { name: "fork", description: "Go on in a copy of this conversation", builtin: true },
    { name: "checkpoint", description: "Mark this point to come back to: /checkpoint name", builtin: true },
    { name: "flow", description: "Map a process of the site, as it is or as it should be: /flow show me how sign-up works", builtin: true },
    { name: "takes", description: "Three separate takes of an ask, each in its own copy of the project: /takes ask", builtin: true },
  ]

  /** A built-in the backend can't do is not offered: an agent's own command of that name is. */
  const allowed = (b: Backend, name: string) => (name === "compact" ? !!b.can.compact : name === "fork" ? !!b.can.fork : true)

  /** What "/undo yes" is: the word that confirms. */
  const UNDO_CONFIRM = "yes"
  const quoted = (text: string) => JSON.stringify(text.length > 60 ? `${text.slice(0, 59)}…` : text)

  /** Nothing has been said in a conversation yet: no message of the reviewer's in it, no note sent
   *  to it or on its way, nothing waiting for it at the agent. One named by a person counts as
   *  used. */
  /** The conversation is an earlier day's and nothing of it is under way: the next thing said
   *  starts a new one (`today`). What this tool is asked is small and of the moment, so an old
   *  conversation is mostly stale context; it stays in the list. Never one the reviewer opened
   *  from the list (`chosen`: they meant that one), one working, asked or owed notes, or one
   *  nothing was said in (it is today's as it is). */
  async function earlier(b: Backend, c: SessionSummary): Promise<boolean> {
    if (c.id === chosen || !c.updated || dayOf(c.updated) >= dayOf(clock.now())) return false
    const bg = laneOf(c.id)?.lane === "main" ? store.settings().projects?.[laneOf(c.id)!.directory]?.bg?.[c.id] : undefined
    const ids = [c.id, ...(bg ? [bg] : [])]
    if (c.busy || ids.some((id) => busy.get(id))) return false
    if ([...permissions.values(), ...questions.values()].some((x) => ids.includes(x.session))) return false
    for (const s of sites.values()) if (s.review.sessions().some((id) => ids.includes(id))) return false
    for (const id of ids) if ((await b.waiting(id)).length) return false
    if ((await b.session(c.id))?.busy) return false
    // Nothing said in it yet (it still has the name it was made with): it is today's as it is.
    // By its name, not its transcript: reading that would load the old conversation in the agent.
    return !isPlaceholder(c.title)
  }
  /** The conversation the reviewer opened from the list: theirs to go on in, whatever its day,
   *  for as long as it is the one open (openSiteNow forgets it when another is). */
  let chosen: string | undefined

  /** Before something is said, and now and then while nothing is (`sittingTimer`): an earlier
   *  day's conversation gives way to a new one. */
  function today(): Promise<void> {
    return (rolling ??= (async () => {
      const b = backend
      const s = site
      const directory = s && siteSettings(s.origin)?.directory
      try {
        const was = session
        if (!b || !s || !directory || !was) return
        // (Another conversation opened while this was asked: that one is not the one judged.)
        // …nor one being opened (`switchTo`: the project's is then already another), nor while
        // the model of a new one is still being asked.
        if (modelChoice || mainOf(s.origin) !== was.id) return
        if (!(await earlier(b, was)) || backend !== b || site !== s || session !== was || mainOf(s.origin) !== was.id) return
        setProject(directory, (p) => void delete p.session)
        await openSite()
      } catch (err) {
        log("warn", "can't start the day's conversation", say(err))
      } finally {
        rolling = undefined
      }
    })())
  }
  /** One at a time: two notes sent together wait for the same new conversation. */
  let rolling: Promise<void> | undefined
  let sittingTimer: ReturnType<typeof setInterval> | undefined

  async function unsaid(b: Backend, c: SessionSummary): Promise<boolean> {
    if (c.busy || !isPlaceholder(c.title)) return false
    // Its background notes were said in it too.
    if (Object.values(store.settings().projects ?? {}).some((p) => p.bg?.[c.id])) return false
    const of = laneOf(c.id)
    const mine = (s: Site) => of?.lane === "main" && placeEntry(s.origin)?.directory === of.directory
    for (const s of sites.values()) {
      if (s.review.sessions().includes(c.id)) return false
      if (mine(s) && s.review.rows().some((r) => r.lane === "main" && r.status !== "done" && r.status !== "failed")) return false
    }
    if ((await b.waiting(c.id)).length) return false
    return !(await b.transcript(c.id)).items.some((i) => i.kind === "user")
  }

  /** Makes `id` the project's conversation and opens it. The one on screen stays until this one
   *  has been read (openSiteNow). `known`: as the agent just said it is. */
  async function switchTo(id: string, known?: SessionSummary) {
    const s = site
    const directory = s && siteSettings(s.origin)?.directory
    if (!directory) return
    setProject(directory, (p) => void (p.session = id))
    chosen = id
    await openSite(known)
  }

  type Builtin = (b: Backend, current: SessionSummary, args: string, options?: SendOptions) => Promise<CommandResult | void>

  const LATE_TURN = "The app's snapshot of the folder came late for that turn, so it can't tell exactly what the agent changed. Ask the agent to reverse it instead."

  /** What the last plain "/undo" showed: the conversation it was typed in, the folder, and the
   *  turn it said it would take back. "/undo yes" does only that, once: typed without it, in
   *  another conversation, or after what /undo would take back changed, it takes back nothing. */
  let undoAsked: { session: string; dir: string; turn: string } | undefined

  /** /undo: the agent's newest turn here that is not taken back already, from the app's history,
   *  files only. The conversation stays as it is; the agent is told with the next message. */
  async function undoFiles(current: SessionSummary, args: string): Promise<CommandResult> {
    // One yes for one question: used up here, whatever comes of it.
    const asked = undoAsked
    undoAsked = undefined
    const on = here()
    const dir = await localDir(knownDir(current.id) ?? current.directory, on)
    if (!dir) throw new Error("The app keeps no history of this folder: it is not there.")
    await Promise.all(finishing)
    const h = await on.sn.history(dir)
    const open = (t: (typeof h.turns)[number]) => t.before !== t.after && !h.restores.some((r) => r.turns.includes(t.id))
    // This conversation's first. With none (the day began with a new conversation: `today`), the
    // newest change any conversation made in the folder, and the question says it was another's.
    // Only for a conversation that has made no change of its own: one whose changes are all
    // taken back has nothing more to undo, and does not go on into another's.
    const own = h.turns.findLast((t) => t.session === current.id && open(t))
    const turn = own ?? (h.turns.some((t) => t.session === current.id && t.before !== t.after) ? undefined : h.turns.findLast(open))
    if (!turn) throw new Error("Nothing to undo: the agent has changed no file here that the app saw.")
    const notes = notesOf([turn])
    const what = (notes.length ? notes.map((x) => `note ${x.n} (${quoted(x.text)})`).join(" and ") : "its last turn") + (own ? "" : ", in an earlier conversation")
    if (args !== UNDO_CONFIRM) {
      undoAsked = { session: current.id, dir, turn: turn.id }
      return {
        say: `This takes back the changes the agent made to files for ${what}. The conversation stays as it is, and the agent is told with your next message. Press Enter to undo.`,
        draft: `/undo ${UNDO_CONFIRM}`,
      }
    }
    if (!asked) throw new Error("Type /undo first: it says what it would take back, and waits for a yes.")
    if (asked.session !== current.id || asked.dir !== dir || asked.turn !== turn.id)
      throw new Error("Nothing was taken back: what /undo would take back has changed since it asked. Type /undo to see what it is now.")
    if (turn.shared) throw new Error("Another conversation worked in this folder at the same time, so the app can't tell its changes apart. Ask the agent to reverse it instead.")
    if (turn.untrusted) throw new Error(LATE_TURN)
    if (await folderBusy(dir)) throw new Error("The agent is working in this folder. Stop it first, then /undo.")
    await restore(dir, current.id, [turn], on)
    return { say: `Took back the agent's changes to files for ${what}. /redo brings them back; your next message makes it final.` }
  }

  const builtins: Record<string, Builtin> = {
    // The summary arrives as chat events; so does "nothing to compact yet". Notes are not
    // touched: they follow their own messages, and what is queued still runs.
    async compact(b, current, _args, options) {
      const delivery = options?.delivery === "queue" || options?.delivery === "steer" ? options.delivery : undefined
      // What the app took back is said before the summary, or the summary may keep it as done.
      await tellFirst(current.id)
      await mayStartRun(current.id, () => b.compact(current.id, delivery ? { delivery } : undefined))
    },
    async new() {
      await commands.newSession()
    },
    // As Claude Code calls it.
    async clear() {
      await commands.newSession()
    },
    // Two steps: the first "/undo" only says what would go back.
    async undo(_b, current, args) {
      if (session?.id === current.id && session.busy) throw new Error("The agent is working. Stop it first, then /undo.")
      return undoFiles(current, args)
    },
    async redo(b, current) {
      // What the app took back, the newest first, until the agent is told.
      const on = here()
      const dir = await localDir(knownDir(current.id) ?? current.directory, on)
      const r = dir && (await lastRestore(dir, current.id, on))
      if (!dir || !r) throw new Error("Nothing to redo.")
      if (onItsWay(r)) throw new Error("Nothing to redo: your last message tells the agent what was taken back. Remove it from the queue first.")
      // Files changed while a conversation works in the folder would be in its turn.
      if ((session?.id === current.id && session.busy) || (await b.session(current.id))?.busy || (await folderBusy(dir)))
        throw new Error("The agent is working in this folder. Stop it first, then /redo.")
      await unrestore(dir, r, on)
      return { say: "Brought back what was taken back." }
    },
    flow: (_b, _current, args) => flows.start(args),
    async takes(_b, _current, args) {
      await commands.startTakes({ ask: args })
      return { say: `Making ${MAX_TAKES} takes, each in its own copy of the project. Keys 1 to ${MAX_TAKES} show one once it is ready.` }
    },
    async rename(b, current, args) {
      if (!args) throw new Error("Type the new name after /rename.")
      await b.rename(current.id, args)
      if (session?.id === current.id) (session = { ...session, title: args }), push()
      void refreshSessions()
      return { say: `Renamed to ${quoted(args)}.` }
    },
    async checkpoint(_b, _current, args) {
      commands.addCheckpoint(args)
      return { say: "Marked. The line in the conversation takes you back here." }
    },
    async fork(b, current) {
      const copy = await b.fork(current.id)
      await switchTo(copy.id)
      return { say: "This is a copy. The original is still in the list of conversations." }
    },
  }

  const need = () => {
    if (!backend) throw new Error("Not connected to an agent.")
    return backend
  }
  const needSession = () => {
    if (!session) throw new Error("No conversation is open yet.")
    return session
  }
  /** The request (permission or question) with this id, and the conversation it belongs to. */
  const pendingSession = (map: Map<string, { session: string }>, id: string) => {
    const found = map.get(id)
    if (!found) throw new Error("That request is no longer waiting.")
    return found.session
  }

  /** Pictures pasted into the message box, checked and named for the agent. At most four. */
  function pictures(images: PromptFile[] | undefined): PromptFile[] {
    const files: PromptFile[] = []
    for (const im of (images ?? []).slice(0, 4)) {
      const uri = imageUri(im.uri)
      if (!uri) throw new Error("One of the pictures could not be read. Remove it and send again.")
      files.push({ name: `image-${files.length + 1}.${uri.slice(11, uri.indexOf(";"))}`, uri })
    }
    return files
  }

  const MENTION_KINDS = new Set<unknown>(["file", "folder", "skill", "agent"])

  /** What a message sends besides its text: the delivery, and its mentions with each file or
   *  folder resolved against the conversation's folder (the window only knows relative paths).
   *  The window's input is checked here; a malformed mention is dropped, not sent. */
  function sendOptions(options: SendOptions | undefined, directory: string): { mentions?: Mention[]; delivery?: SendOptions["delivery"] } {
    const o = (options ?? {}) as Record<string, unknown>
    const mentions: Mention[] = []
    for (const raw of Array.isArray(o.mentions) ? o.mentions : []) {
      const m = (raw ?? {}) as Record<string, unknown>
      if (!MENTION_KINDS.has(m.kind) || typeof m.id !== "string" || !m.id || typeof m.start !== "number" || typeof m.end !== "number") continue
      const kind = m.kind as Mention["kind"]
      const id = kind === "file" || kind === "folder" ? path.posix.resolve(directory, m.id) : m.id
      mentions.push({ kind, id, start: m.start, end: m.end })
    }
    return {
      ...(mentions.length ? { mentions } : {}),
      ...(o.delivery === "steer" || o.delivery === "queue" ? { delivery: o.delivery } : {}),
    }
  }

  /** The folder of the conversation messages go to. */
  const chatDirectory = (s: SessionSummary) => (site && siteSettings(site.origin)?.directory) || s.directory

  /** Per connection, so a new agent (or the same one reconnected) is asked again. Failed reads
   *  are not kept. */
  const lookups = new WeakMap<Client, Map<string, Promise<unknown>>>()
  function cached<T>(b: Client, key: string, read: () => Promise<T>): Promise<T> {
    let map = lookups.get(b)
    if (!map) lookups.set(b, (map = new Map()))
    let hit = map.get(key) as Promise<T> | undefined
    if (!hit) {
      const p = read()
      map.set(key, p)
      p.catch(() => map!.get(key) === p && map!.delete(key))
      hit = p
    }
    return hit
  }

  const MENTIONS_MAX = 20

  const commands: Core["commands"] = {
    navigate(url) {
      flows.moved()
      blocked = undefined
      elsewhere = undefined
      page?.load(url)
    },
    reload() {
      flows.moved()
      if (blocked && !page?.state().url) return void blocked.again()
      page?.reload()
    },
    back() {
      flows.moved()
      page?.back()
    },
    forward() {
      flows.moved()
      page?.forward()
    },
    async saveDownload(id) {
      const asked = download
      if (!asked || asked.id !== id || asked.choosing) return
      asked.choosing = true
      let to: string | undefined
      try {
        to = await host.saveDialog(asked.held.file)
      } finally {
        delete asked.choosing
      }
      // Meanwhile another took its place, or the page went elsewhere: it was cancelled then, and
      // a file chosen for it is said not to be written.
      if (download !== asked) {
        if (to)
          host.dialog({
            type: "warning",
            message: `${asked.held.file} was not saved`,
            detail:
              downloadGone === asked.id
                ? "The download ended by itself while the Save dialog was open: the site dropped it, or the disk could not take it."
                : "The page started another download, or went to another site, while the Save dialog was open.",
          })
        return
      }
      if (!to) return dropDownload("the Save dialog was cancelled")
      download = undefined
      // A line saying how much has come, until it is in place.
      const line = { held: asked.held, received: 0 } as { held: HeldDownload; received: number; cancelled?: true }
      saving.set(asked.id, line)
      push()
      const { site, file } = asked.held
      log("info", "page: a download is saved", { site })
      const progress = (received: number) => {
        if (saving.get(asked.id) !== line) return
        line.received = received
        push()
      }
      asked.held.save(to, progress).then(
        () => log("info", "page: a download is in place", { site }),
        (err: unknown) => {
          if (line.cancelled) return log("info", "page: a download being saved was stopped by the reviewer", { site })
          log("warn", "page: a download was not saved", { site, error: say(err) })
          host.dialog({ type: "warning", message: `${file} was not saved`, detail: say(err) })
        },
      ).finally(() => {
        if (saving.get(asked.id) !== line) return
        saving.delete(asked.id)
        push()
      })
    },
    dropDownload(id) {
      if (download?.id === id) return dropDownload("the reviewer said no")
      // One being saved: stopped, and nothing of it kept.
      const line = saving.get(id)
      if (!line || line.cancelled) return
      line.cancelled = true
      line.held.cancel()
    },
    openFlow: (open) => flows.open(open === true),
    sendFlow: (text) => flows.send(typeof text === "string" ? text : ""),
    editFlow: (edit) => flows.edit(edit),
    undoFlow: () => flows.undo(),
    redoFlow: () => flows.redo(),
    stopFlow: () => flows.halt(),
    showFlowStep: (step, press) => flows.showStep(step, press === true),
    takeFlowPictures: () => flows.takePictures(),
    useFlowPage: (step) => flows.usePage(step),
    flowPicture: (step) => flows.picture(step),
    buildFlow: () => flows.build(),
    dropFlow: () => flows.drop(),
    openBoard(what) {
      if (!host.board) throw new Error("This window can't show the board.")
      // The rows: what was asked for (the ready takes, or a list), the open page four
      // ways, the site's other pages (board.ts finds them), the ready takes.
      const four = fourWays()
      const asked = what === undefined ? [] : isBoardTakes(what) ? what : boardPanes(what)
      return showBoard(boardRows(asked, four, takePanes(takes.state())), four.length > 0)
    },

    setBoardShow(show) {
      const next = boardShowOf(show)
      store.update((s) => void (s.boardShow = next))
      const b = board
      if (!b) return void push()
      // The open board again, with the page's row as chosen: the rows before it and after it
      // stay as they are (what was asked for, the takes, what was added); the site's other
      // pages are found again from the new row.
      const rows: BoardPane[] = b.panes().map(({ label, address, width, height, theme, row }) => ({ label, address, ...(width ? { width } : {}), ...(height ? { height } : {}), ...(theme ? { theme } : {}), ...(row ? { row } : {}) }))
      const ofPage = (p: BoardPane) => p.row === BOARD_ROWS.page || p.row === BOARD_ROWS.pages
      const first = Math.max(0, rows.findIndex(ofPage))
      const four = fourWays()
      return showBoard([...rows.slice(0, first), ...four, ...rows.slice(first).filter((p) => !ofPage(p))], four.length > 0)
    },

    async closeBoard(pick) {
      const b = board
      if (!b) return
      const chosen = typeof pick === "string" ? b.panes().find((p) => p.id === pick) : undefined
      const scroll = chosen ? await b.scrollOf(chosen.id) : 0
      if (board !== b) return
      closeBoardNow()
      push()
      if (!chosen || !page) return
      // A take's pane: that take is shown, as its number would.
      const take = takes.which(chosen.url)
      if (take !== undefined) return void commands.showTake(take)
      void commands.resetViewport()
      // The pane chosen is the page under review: where it is, scrolled as it is, laid out as a
      // phone's or a desktop's as it was. (Its colour scheme is the system's again.)
      if (chosen.width) commands.setDevice(chosen.width <= PHONE_WIDEST ? "phone" : "desktop")
      if (chosen.url && /^https?:/i.test(chosen.url) && chosen.url !== page.state().url) commands.navigate(chosen.url)
      page.scrollToFraction(scroll)
    },

    setBoardBounds(at) {
      // Of this board's canvas only; the caps are the board's (board.ts): here, only where in the window.
      if (!board || !at || typeof at !== "object" || at.board !== boardId) return
      const live = !at.moving && Array.isArray(at.live) ? at.live : []
      board.setBounds({ moving: !!at.moving, live: live.map((r) => (isRect(r) ? inWindow(r) : null)) })
    },

    addBoardFrame(pane) {
      if (!board) throw new Error("Open the board first.")
      board.add(boardPanes([pane]).map((p) => ({ ...p, row: BOARD_ROWS.added })))
      push()
    },

    boardPicture(id) {
      return typeof id === "string" ? (board?.picture(id) ?? null) : null
    },

    async turnPictures(id) {
      const s = site
      if (typeof id !== "string" || !s?.review.note(id)?.compare) return {}
      const got = await noteShots.read(id, "page")
      // Gone since (a week old): nothing to compare, and no button that says there is.
      if (!(got.before && got.after) && s.review.mark(id, { compare: undefined })) changed(s)
      return got
    },

    setPageBounds(bounds) {
      pageShownAt = bounds
      page?.setBounds(bounds && inWindow(bounds))
      // Kept for the next start, when the page is laid out before the window can say where it is
      // (lastPageBounds). Hidden (null) is no place to come back to. A window being resized says
      // a new place with every frame: written once it has come to rest (and at quit), not four
      // times a second for as long as the drag lasts.
      const at = bounds && { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
      if (at && JSON.stringify(at) !== JSON.stringify(store.settings().pageBounds)) store.settle((s) => void (s.pageBounds = at))
    },

    async pageStill() {
      const at = pageShownAt
      if (!page || !at) return null
      const frame = await page.capture().catch(() => undefined)
      // (A page that drew nothing has none.)
      if (!frame || frame.getSize().width < 1) return null
      return { url: `data:image/jpeg;base64,${frame.toJPEG(85).toString("base64")}`, width: at.width, height: at.height }
    },

    setDevice(d) {
      const to: Device = d === "phone" || d === "ds" ? d : "desktop"
      if (to === device()) return
      store.update((s) => void (to === "desktop" ? delete s.device : (s.device = to)))
      page?.setDevice(layout(to), phone())
      push()
    },

    async resetViewport() {
      // (It is over at once; what is waited for after, the page laid out again, is not the reviewer's to hear of.)
      if (page?.state().viewport) await page.setViewport(null).catch(() => undefined)
    },

    setPhoneSurround(around) {
      // From the window: checked as the page's overlay will be given it.
      const colour = (c: unknown) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)
      const shape = typeof around?.shape === "string" && /^[a-z0-9().\s-]{1,80}$/i.test(around.shape) ? around.shape : "round"
      if (!around || !(typeof around.ring === "number" && around.ring >= 0 && around.ring <= 100) || !colour(around.ringColour) || !colour(around.around)) return
      surround = { shape, ring: around.ring, ringColour: around.ringColour, around: around.around }
      page?.setSurround(surroundInView())
    },

    setPhone(id) {
      const to = phoneOf(id)
      if (to.id === phone().id) return
      store.update((s) => void (to.id === PHONE.id ? delete s.phone : (s.phone = to.id)))
      if (device() === "phone") page?.setDevice("phone", to)
      push()
    },

    toggleReview() {
      if (!site) return
      site.review.enabled = !site.review.enabled
      page?.send({ type: "enabled", enabled: site.review.enabled })
      if (site.review.enabled) page?.focus()
      changed(site)
    },
    setMode(mode, stay) {
      if (!site) return
      const on = mode !== "preview"
      if (site.review.enabled !== on) {
        site.review.enabled = on
        page?.send({ type: "enabled", enabled: on })
      }
      if (on) {
        // Shown at once; the overlay answers with the mode it is in, and that is what stays.
        pageMode = { canvas: mode === "edit", motion: mode === "motion", brush: mode === "notes" ? pageMode.brush : false }
        page?.send({ type: "mode", mode: pageMode.canvas ? "canvas" : pageMode.motion ? "motion" : "notes" })
        if (!stay) page?.focus()
      }
      changed(site)
    },
    peek(on) {
      page?.send({ type: "peek", on: on === true })
    },
    toggleBrush() {
      if (!site) return
      const on = !(site.review.enabled && pageMode.brush)
      if (on && !site.review.enabled) {
        site.review.enabled = true
        page?.send({ type: "enabled", enabled: true })
      }
      pageMode = { canvas: on ? false : pageMode.canvas, motion: on ? false : pageMode.motion, brush: on }
      page?.send({ type: "mode", brush: on })
      if (on) page?.focus()
      changed(site)
    },
    async capture(kind) {
      if (!host.capture) throw new Error("Copying to a design tool is not available here.")
      if (!CAPTURE_KINDS.includes(kind)) throw new Error("No such design tool.")
      if (capturing || !capturesOn().includes(kind)) return
      // The extension's picker takes the page's clicks: the overlay steps aside.
      if (site?.review.enabled) commands.setMode("preview")
      capturing = kind
      push()
      try {
        await host.capture(kind)
      } finally {
        capturing = undefined
        push()
      }
    },
    setCapture(kind, on) {
      if (!host.capture || !CAPTURE_KINDS.includes(kind) || capturesOn().includes(kind) === !!on) return
      store.update((s) => {
        const off = new Set(CAPTURE_KINDS.filter((k) => k !== kind && !capturesOn().includes(k)))
        if (!on) off.add(kind)
        if (off.size) s.captureOff = [...off]
        else delete s.captureOff
      })
      if (!on) host.uncapture?.(kind)
      push()
    },
    toggleAutoReload() {
      if (!site) return
      site.review.autoReload = !site.review.autoReload
      changed(site)
    },
    panel(act) {
      // From a dock the window draws, to the overlay that does it. Only for such a dock, and
      // only something with an act in it: the overlay reads the rest.
      const a = act as { panel?: unknown; act?: unknown } | null
      if (!a || !isPane(a.panel) || typeof a.act !== "object" || a.act === null) return
      const type = (a.act as { type?: unknown }).type
      // Send, in the window's dock: the note the overlay now makes has no key or click in the
      // page to come with, which the page view asks of every note. The window vouches for this one.
      if (type === "send" && a.panel !== "facts") page?.admitNote()
      // Note, in the facts pane: the note card opens on the page, and what is typed goes there.
      if (type === "note" && a.panel === "facts") page?.focus()
      page?.send({ type: "panel", panel: a.panel, act: a.act } as Parameters<Page["send"]>[0])
    },
    clearNotes() {
      if (!site) return
      const before = site.review.rows().map((r) => r.id)
      site.review.clearDone()
      const left = new Set(site.review.rows().map((r) => r.id))
      for (const id of before) if (!left.has(id)) (void noteShots.drop(id), void outboxFiles.drop(id))
      changed(site)
    },
    async retryNote(id) {
      const s = site
      if (!s) return
      // A note the agent had accepted (then stopped, or lost with its conversation) goes again as
      // a new message. One that may never have arrived keeps its id, so it can't be queued twice.
      const accepted = !!s.review.note(id)?.message
      const note = s.review.retry(id)
      if (!note) return
      const payload = outbox.get(id) ?? (await outboxFiles.read(id))
      if (payload) {
        if (accepted) delete payload.id
        outbox.set(note.id, payload)
        void outboxFiles.save(note.id, payload)
      }
      await enqueue(s, note.id, note.lane)
    },
    removeNote(id) {
      if (!site) return
      site.review.remove(id)
      if (typeof id === "string") (void noteShots.drop(id), void outboxFiles.drop(id))
      changed(site)
    },
    async notePictures(id) {
      const s = site
      if (typeof id !== "string" || !s?.review.note(id)?.pictures) return {}
      const got = await noteShots.read(id)
      if (!got.before && !got.after && s.review.mark(id, { pictures: undefined })) changed(s)
      return got
    },
    async noteDiff(id) {
      const s = site
      const note = typeof id === "string" ? s?.review.note(id) : undefined
      if (!s || !note?.session || !note.message) throw new Error("This note has not reached the agent.")
      return diffOf(s, { session: note.session, message: note.message })
    },
    async takeBackWay(id) {
      return (await takeBack(id)).how
    },
    async takeBackPlan(id) {
      const { how, files } = await takeBack(id)
      return { how, ...(how === "restored" && files?.length ? { files } : {}) }
    },
    async takeBackNote(id, expect) {
      const { s, note, how, mine, dry } = await takeBack(id)
      // The question named one way; the conversation has moved since, and this is not that way.
      if ((expect === "restored" || expect === "asked") && expect !== how)
        throw new Error("Its conversation or its files changed meanwhile. Press Take back again to see what it would do now.")
      const b = need()
      if (how === "restored") {
        // Every note of the turn is taken back with it (notes that waited together share one).
        await restore(mine!.dir, note.session, [mine!.turn], mine!.on, dry)
        return how
      }
      const diff = (await diffOf(s, note, mine).catch(() => null)) ?? []
      await startsRun(note.session, () => telling(note.session, takeBackPrompt(note.n, note.text, diff), (text, mid) => b.prompt(note.session, { ...(mid ? { id: mid } : {}), text })))
      reversing.add(note.session)
      s.review.mark(note.id, { takenBack: how })
      changed(s)
      return how
    },
    addCheckpoint(name) {
      const s = site
      const current = needSession()
      if (!s || !siteSettings(s.origin)) return
      const clean = (typeof name === "string" ? name : "").replace(/\s+/g, " ").trim().slice(0, CHECKPOINT_NAME_MAX)
      const made: Checkpoint = { id: `cp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, session: current.id, name: clean || `Checkpoint ${checkpointsOf(current.id).length + 1}`, time: Date.now() }
      store.update((x) => void (x.sites[s.origin] && (x.sites[s.origin]!.checkpoints = [...(x.sites[s.origin]!.checkpoints ?? []), made])))
      if (chat?.session === current.id) toChat({ type: "item", session: current.id, item: checkpointMarker(made) })
    },
    removeCheckpoint(id) {
      if (typeof id !== "string") return
      let from: string | undefined
      store.update((x) => {
        for (const entry of Object.values(x.sites)) {
          const found = entry.checkpoints?.find((c) => c.id === id)
          if (!found) continue
          from = found.session
          entry.checkpoints = entry.checkpoints!.filter((c) => c.id !== id)
          if (!entry.checkpoints.length) delete entry.checkpoints
        }
      })
      if (from && chat?.session === from) toChat({ type: "remove", session: from, item: `checkpoint:${id}` })
    },
    async returnToCheckpoint(id) {
      const cp = Object.values(store.settings().sites)
        .flatMap((entry) => entry.checkpoints ?? [])
        .find((c) => c.id === id)
      if (!cp) throw new Error("That checkpoint is gone.")
      const b = need()
      const info = await b.session(cp.session)
      if (!info) throw new Error("Its conversation no longer exists.")
      if (info.busy) throw new Error("The agent is working. Stop it first.")
      // The files go back from the app's history, every turn of the agent's since the checkpoint
      // that is not taken back already. The conversation stays as it is.
      const on = here()
      const dir = await localDir(knownDir(cp.session) ?? info.directory, on)
      if (!dir) throw new Error("The app keeps no history of this folder: it is not there.")
      await Promise.all(finishing)
      const h = await on.sn.history(dir)
      const turns = h.turns.filter((t) => t.session === cp.session && t.start > cp.time && t.before !== t.after && !h.restores.some((r) => r.turns.includes(t.id)))
      if (!turns.length) throw new Error("The agent has changed no file since this checkpoint.")
      if (turns.some((t) => t.shared)) throw new Error("Another conversation worked in this folder meanwhile, so the app can't tell its changes apart. Ask the agent to go back instead.")
      if (turns.some((t) => t.untrusted)) throw new Error(LATE_TURN)
      if (await folderBusy(dir)) throw new Error("The agent is working in this folder. Stop it first.")
      await restore(dir, cp.session, turns, on)
      return { taken: turns.length }
    },
    async refreshRepo() {
      await refreshRepo()
    },
    async commitChanges(message) {
      const clean = typeof message === "string" ? message.trim() : ""
      if (!clean) throw new Error("Write what the commit is.")
      const id = needSession().id
      const b = need()
      await startsRun(id, () => telling(id, commitPrompt(clean), (text, mid) => b.prompt(id, { ...(mid ? { id: mid } : {}), text })))
    },
    showNote(id) {
      // The overlay knows where the note's pin is (its element, else where the note was made).
      if (typeof id === "string" && site?.review.note(id)) page?.send({ type: "show", id })
    },

    localAgents: () => localAgents(thisMachine(), startPrefs()),
    async setAgentLatest(input) {
      const id = typeof input?.id === "string" ? input.id : ""
      if (!KNOWN_AGENTS.some((a) => a.id === id)) throw new Error("That agent is not one the app knows.")
      const latest = input?.latest === true
      store.update((s) => {
        const rest = (s.agentLatest ?? []).filter((x) => x !== id)
        if (latest) s.agentLatest = [...rest, id]
        else if (rest.length) s.agentLatest = rest
        else delete s.agentLatest
      })
      const where = typeof input?.host === "string" && input.host.trim() ? checkHost(input.host) : undefined
      return (await localAgent(id, where ? await remoteOf(where) : thisMachine(), startPrefs()))!
    },
    async connectAgent(input) {
      const id = typeof input?.id === "string" ? input.id : ""
      const where = typeof input?.host === "string" && input.host.trim() ? checkHost(input.host) : undefined
      if (typeof input?.command === "string" && input.command.trim()) return connectAgent(id || "custom", splitCommand(input.command.trim()), where)
      if (!KNOWN_AGENTS.some((a) => a.id === id)) throw new Error("Type the command that starts the agent.")
      await connectAgent(id, undefined, where)
    },
    async connectSsh(input) {
      const where = checkHost(typeof input === "string" ? input : "")
      // A connection that was dropped by hand or never made: made now.
      const m = await remoteOf(where)
      const error = () => (m.reach().status === "down" ? (m.reach() as { error: string }).error : `Can't reach ${where}.`)
      if (m.reach().status !== "up") {
        if (m !== machine) {
          remotes.delete(where)
          void m.close()
          throw new Error(error())
        }
        // The computer the agent in use is on, out of reach: its connection is tried again, as
        // the banner's Retry does, never ended (the agent works on there).
        m.retry()
        const end = Date.now() + 20_000
        while (m.reach().status !== "up" && Date.now() < end && m === machine) await sleep(100)
        if (m.reach().status !== "up") throw new Error(error())
      }
      const agents = await localAgents(m, startPrefs())
      return { host: where, computer: m.hostname(), home: m.home, agents }
    },
    leaveSsh() {
      // The connect screen said that saved servers were put aside: once is enough.
      if (store.settings().serversRetired) store.update((s) => void delete s.serversRetired), push()
      // Connected to only to list its agents: let go, with the connect screen.
      for (const [h, p] of remotes)
        void p.then(
          (r) => {
            if (r === machine || startingOn(h) || remotes.get(h) !== p) return
            remotes.delete(h)
            void r.close()
          },
          () => undefined,
        )
    },
    servers() {
      const s = store.settings()
      return (s.servers ?? [])
        .map(
          (x): ServerInfo => ({
            id: x.id,
            ...((x.name ?? x.computer) ? { name: x.name ?? x.computer } : {}),
            current: !!s.server && x.id === s.current,
            agent: x.agent,
            command: x.command.join(" "),
            ...(x.host ? { host: x.host } : {}),
            kind: describe(x).kind,
            here: describe(x).here,
          }),
        )
        .sort((a, b) => Number(b.current) - Number(a.current))
    },
    async useServer(id) {
      const saved = store.settings().servers?.find((x) => x.id === id)
      if (!saved) throw new Error("That agent is no longer saved.")
      await connectAgent(saved.agent, saved.command, saved.host)
    },
    forgetServer(id) {
      const s = store.settings()
      if (s.server && s.current === id) throw new Error("Disconnect from it first.")
      store.update((x) => {
        x.servers = (x.servers ?? []).filter((v) => v.id !== id)
        // Not connected, and it was the one last in use: what is here was its own.
        // `current` stays, though nothing in the list has it: the next agent is then not taken
        // for the first ever, and gets its own repo, page, notes and prefix (enter).
        if (x.current === id) delete x.folder, delete x.lastUrl, delete x.defaultModel, delete x.projects, (x.sites = {})
      })
      push()
    },
    async reconnect() {
      // Another computer that can't be reached: its connection is tried again, and its agent,
      // which works on there, is left as it is.
      if (connection.status === "offline" && connection.away && "retry" in machine) return void (machine as RemoteMachine).retry()
      await reconnectSaved()
    },
    disconnect() {
      overtake()
      drop()
      const was = machine
      machine = thisMachine()
      sessionFor(machine)
      snapshots = snapshotsOf(machine)
      letGo(was)
      store.update((s) => void delete s.server)
      connection = { status: "unconfigured" }
      toChat({ type: "reset", session: "", items: [] })
      push()
    },
    async projects() {
      const b = need()
      // The agent lists every folder a conversation was ever started for, also one that is not
      // there (deleted since, or another computer's, named by mistake): those are left out.
      const known = (await b.projects()).slice(0, 40)
      const there = await Promise.all(known.map((d) => folderExists(b, d)))
      const list = known.filter((_, i) => there[i])
      // Kept with the agent, so its projects can be offered while another one is in use.
      store.update((s) => {
        const mine = s.servers?.find((x) => x.id === s.current)
        if (mine) mine.projects = list
      })
      return list
    },
    async allProjects() {
      const s = store.settings()
      const mine = s.servers?.find((x) => x.id === s.current)
      const here = site && siteSettings(site.origin)?.directory
      const live = backend ? await Promise.resolve(commands.projects()).catch(() => [] as string[]) : []
      const on = mine ? serverCalled(mine) : ""
      const what = (x: SavedServer | undefined) => (x ? { kind: describe(x).kind, ...(describe(x).here ? { here: true as const } : {}) } : {})
      const out: ProjectInfo[] = [...new Set([...(here ? [here] : []), ...live])].map((directory) => ({ directory, on, ...what(mine), ...(directory === here ? { open: true as const } : {}) }))
      for (const x of s.servers ?? []) {
        if (x.id === s.current && backend) continue
        const theirs = x.id === s.current ? { folder: s.folder, sites: s.sites } : x.space
        const known = [...new Set([...(theirs?.folder ? [theirs.folder] : []), ...Object.values(theirs?.sites ?? {}).map((e) => e.directory), ...(x.projects ?? [])])]
        for (const directory of known) out.push({ directory, server: x.id, on: serverCalled(x), ...what(x) })
      }
      return out
    },
    listFolders: (dir) => need().listFolders(dir),
    async setDirectory(directory) {
      if (typeof directory !== "string" || !directory.startsWith("/")) throw new Error("Choose a folder.")
      missingFolder = undefined
      const at = site?.origin
      // The place on screen goes to the folder, with its notes (the code moved, or the folder was
      // the wrong one). A folder that has a place of its own at this address opens that instead.
      const theirs = at ? placeIn(directory, addressOf(at)) : undefined
      store.update((s) => {
        s.folder = directory
        // Its conversations were the folder's before, and stay there; where the page was is the site's.
        const { url, seen } = (at && s.sites[at]) || {}
        if (at && (!theirs || theirs === at)) s.sites[at] = { directory, ...(url ? { url } : {}), ...(seen ? { seen } : {}) }
      })
      flows.pageChanged()
      roomForFlow()
      session = null
      // No page and no repo until now: the repo's own place opens, and its conversation with it.
      if (!site) return void (switchSite(placeOf(page?.state().url ?? "")), await openSite())
      if (theirs && theirs !== at) switchSite(theirs)
      push()
      await openSite()
    },
    zedCli: () => findZed() ?? null,
    async zedFiles(query) {
      const directory = site && siteSettings(site.origin)?.directory
      if (!directory || typeof query !== "string") return []
      const [files, hits] = await Promise.all([
        need().findFiles(directory, query.slice(0, 256)),
        sourceLines(machine, directory, query),
      ])
      return [...files.filter((f) => f.kind === "file").map((f) => ({ file: f.id })), ...hits]
    },
    async openInZed(target) {
      const directory = site && siteSettings(site.origin)?.directory
      if (!directory) throw new Error("Open a project first.")
      if (!host.openZed) throw new Error("Zed is unavailable in this window.")
      const m = machine
      let file: string | undefined
      let position = target && !("sources" in target) ? target : undefined
      if (target && "sources" in target) {
        // Only try alternatives for unresolvable hints. Launch the editor at most once.
        for (const hint of target.sources.slice(0, 12)) {
          file = await projectFile(m, directory, hint.file).catch(() => undefined)
          if (file) { position = hint; break }
        }
      } else if (target) {
        const base = target.repo ? (await repoGit(m, directory, ["rev-parse", "--show-toplevel"])).trimEnd() : directory
        file = await projectFile(m, directory, m.path.resolve(base, target.file))
      }
      if (m !== machine || !site || siteSettings(site.origin)?.directory !== directory) throw new Error("The project changed. Choose the file again.")
      if (target && !file) return false
      await host.openZed(directory, m.local ? undefined : (m as RemoteMachine).host, file, position?.line, position?.column)
      return true
    },
    async openProject(directory, server) {
      if (typeof directory !== "string" || !directory.startsWith("/")) throw new Error("Choose a folder.")
      // A project of another agent: that agent first. Its own repo and page come up with it,
      // and then this project is opened there.
      if (typeof server === "string" && (server !== store.settings().current || !backend)) await commands.useServer(server)
      const b = need()
      if (!(await folderExists(b, directory))) throw new Error(`${directory} is not a folder there.`)
      missingFolder = undefined
      // Its site, as it was last open: the one visited most recently among those that work in it.
      const known = Object.entries(store.settings().sites)
        .filter(([place, entry]) => addressOf(place) && entry.directory === directory)
        .sort((a, b) => (b[1].seen ?? 0) - (a[1].seen ?? 0))[0]
      const here = site && addressOf(site.origin) && siteSettings(site.origin)?.directory === directory
      store.update((s) => {
        s.folder = directory
        // No site of its own yet: the next launch starts in the repo too, not on the last project's page.
        if (!known && !here) delete s.lastUrl
      })
      siteAsked = undefined
      starting = false
      if (here) return push() // already on one of its sites
      // Another project: what the page asked for in this one is not answered, though the page stays.
      dropDownload("another project")
      const to = known ? (known[1].url ?? addressOf(known[0])) : ""
      if (page?.state().url === to) switchSite(placeOf(to), true)
      else page?.load(to)
      await openSite()
    },
    async startSite() {
      const b = need()
      const current = needSession()
      const p = page?.state()
      siteAsked = current.id
      starting = true
      push()
      try {
        await startsRun(current.id, () => telling(current.id, startPrompt(p?.error ? p.url : ""), (text, mid) => b.prompt(current.id, { ...(mid ? { id: mid } : {}), text })))
      } catch (err) {
        siteAsked = undefined
        starting = false
        push()
        throw err
      }
    },

    async send(text, images, options) {
      if (!text.trim()) return
      const b = need()
      await today()
      const current = needSession()
      const files = pictures(images)
      await startsRun(current.id, () =>
        telling(current.id, text, (said, mid) => b.prompt(current.id, { ...(mid ? { id: mid } : {}), text: said, ...(files.length ? { files } : {}), ...sendOptions(options, chatDirectory(current)) })),
      )
      void autoName(current.id, text)
    },
    async commands() {
      const b = need()
      const directory = site && siteSettings(site.origin)?.directory
      if (!directory) return [] as SlashCommand[]
      // The app's own first. The agent's list is extra: without it "/" still works.
      const theirs = await cached(b, `commands:${directory}`, () => b.commands(directory)).catch((err) => {
        log("warn", "can't list the agent's commands", say(err))
        return [] as SlashCommand[]
      })
      const ours = BUILTINS.filter((c) => allowed(b, c.name))
      return [...ours, ...theirs.filter((c) => !ours.some((x) => x.name === c.name))]
    },
    async runCommand(name, args, images, options) {
      const b = need()
      const current = needSession()
      if (typeof name !== "string" || !name.trim()) throw new Error("Which command? Type its name after the slash.")
      const builtin = allowed(b, name.trim()) ? builtins[name.trim()] : undefined
      if (builtin) return builtin(b, current, typeof args === "string" ? args.trim() : "", options)
      const files = pictures(images)
      // An agent's own command acts on what it believes the files are: it is told first.
      await tellFirst(current.id)
      await startsRun(current.id, () =>
        b.command(current.id, {
          name: name.trim(),
          text: typeof args === "string" ? args : "",
          ...(files.length ? { files } : {}),
          ...sendOptions(options, chatDirectory(current)),
        }),
      )
    },
    async mentions(query) {
      const b = need()
      const directory = site && siteSettings(site.origin)?.directory
      if (!directory) return [] as MentionOption[]
      const [skills, helpers] = await Promise.all([
        cached(b, `skills:${directory}`, () => b.skills(directory)),
        cached(b, "agents", () => b.mentionAgents()),
      ])
      const typed = (typeof query === "string" ? query : "").trim()
      const q = typed.toLowerCase()
      const named = [...skills, ...helpers].filter((o) => o.label.toLowerCase().includes(q) || o.id.toLowerCase().includes(q))
      // Files first: they are what a message names most. Room is kept for a few named matches.
      const files = (await b.findFiles(directory, typed)).slice(0, MENTIONS_MAX - Math.min(named.length, MENTIONS_MAX / 2))
      return [...files, ...named].slice(0, MENTIONS_MAX)
    },
    async cancelQueued(item) {
      if (typeof item !== "string" || !item) return
      await need().cancelQueued(needSession().id, item)
    },
    async cancelNote(id) {
      const s = site
      const note = typeof id === "string" ? s?.review.note(id) : undefined
      // Still waiting in the app: no conversation has it, so there is nothing to tell the agent.
      if (s && note && s.review.cancel(note.id)) return changed(s)
      if (!note?.session || !note.message || note.status !== "queued") throw new Error("This note is no longer waiting.")
      // The agent's "cancelled" event is what moves the note; it arrives for any conversation.
      await need().cancelQueued(note.session, note.message)
    },
    async stop() {
      const b = need()
      const id = needSession().id
      stopping.add(id)
      try {
        await stopAll(b, id)
      } finally {
        stopping.delete(id)
      }
    },
    async newSession() {
      const s = site
      const directory = s && siteSettings(s.origin)?.directory
      if (!directory) throw new Error("Pick this site's folder first.")
      const b = need()
      // Nothing said in the open one yet: it is the new one (no pile of empty conversations).
      if (session && (await unsaid(b, session))) return
      setProject(directory, (p) => void delete p.session)
      await openSite()
    },
    async openSession(id) {
      const s = site
      if (!s || !siteSettings(s.origin)) return
      const known = await need().session(id)
      if (!known) throw new Error("That conversation no longer exists.")
      await switchTo(id, known)
    },
    async refreshSessions() {
      await refreshSessions()
    },
    async archivedSessions() {
      const directory = site && siteSettings(site.origin)?.directory
      return directory && need().can.archive ? await need().sessions(directory, true) : []
    },
    async renameSession(id, title) {
      if (typeof id !== "string" || !id || typeof title !== "string") return
      const clean = title.replace(/\s+/g, " ").trim().slice(0, SESSION_TITLE_MAX)
      if (!clean) throw new Error("Type a name for the conversation.")
      await need().rename(id, clean)
      retitle(id, clean)
    },
    pinSession(id, pinned) {
      const s = site
      if (typeof id !== "string" || !id || !s) return
      unpin(id)
      const directory = siteSettings(s.origin)?.directory
      if (pinned && directory) setProject(directory, (p) => void (p.pinned = [...(p.pinned ?? []), id]))
      push()
    },
    async archiveSession(id, archived) {
      if (typeof id !== "string" || !id) return
      if (!need().can.archive) throw new Error("This agent can't put a conversation away.")
      await need().archive(id, !!archived)
      if (!archived) return void (await refreshSessions())
      unpin(id)
      const open = session?.id === id
      if (open) await leave(id)
      sessions = sessions.filter((x) => x.id !== id)
      push()
    },
    async deleteSession(id) {
      if (typeof id !== "string" || !id) return
      // The project's addresses, by the name their notes are saved under: as they are now, since
      // another agent may be the one in use once this one has answered.
      const directory = site && siteSettings(site.origin)?.directory
      const saved = directory ? placesOf(directory).map(reviewKey) : []
      await need().remove(id)
      flows.event({ type: "session-gone", session: id })
      deletedSessions.add(id)
      unpin(id)
      // The agent says so too (sessionGone); by then the site has moved on, so that it goes to
      // the conversation before this one and not to a new one.
      for (const s of sitesOf(id)) if (s.review.gone(id)) changed(s)
      // Its notes stay in the list, without their pictures. (What one sends is still in memory, if
      // it was sent in this run: Retry has it until the app quits.)
      for (const s of sites.values()) {
        for (const { id: note } of s.review.rows()) {
          if (s.review.note(note)?.session !== id) continue
          void noteShots.drop(note)
          void outboxFiles.drop(note)
          if (s.review.mark(note, { pictures: undefined, compare: undefined })) changed(s)
        }
      }
      // And those at the project's addresses not opened in this run. Their reviews are only read:
      // a note that says it has pictures stops saying so when they are asked for (notePictures,
      // turnPictures). One still with the agent there fails once its address is opened, and can
      // be retried: it keeps what it sends.
      const opened = new Set([...sites.keys()].map(reviewKey))
      for (const key of saved) {
        if (opened.has(key)) continue
        const review = createReview(store.loadReview(key))
        for (const { id: note, status } of review.rows()) {
          if (review.note(note)?.session !== id) continue
          void noteShots.drop(note)
          if (status === "done" || status === "failed") void outboxFiles.drop(note)
        }
      }
      const open = session?.id === id
      if (open) await leave(id)
      sessions = sessions.filter((x) => x.id !== id)
      push()
    },
    async setModel(model) {
      const current = needSession()
      const b = need()
      await b.setModel(current.id, model)
      // Reasoning in an older conversation must not replace the model chosen for new ones.
      const preferred = defaultModel()
      if (!current.model || !sameModel(current.model, model) || !preferred || sameModel(preferred, model))
        store.update((s) => void (s.defaultModel = { providerID: model.providerID, id: model.id, ...(model.variant ? { variant: model.variant } : {}) }))
      // The chip shows the model the agent now says the conversation is on, never only the one
      // that was asked for: an agent may answer with another.
      const now = await b.session(current.id).catch(() => null)
      if (now && session?.id === current.id) session = { ...session, model: now.model }
      push()
    },
    setServerName(name) {
      const server = store.settings().server
      if (!server) throw new Error("Connect an agent first.")
      const clean = name.replace(/\s+/g, " ").trim().slice(0, SERVER_NAME_MAX)
      store.update((s) => {
        for (const x of [s.server, s.servers?.find((v) => v.id === s.current)]) {
          if (!x) continue
          if (clean) x.name = clean
          else delete x.name
        }
      })
      push()
    },
    async setDefaultModel(model) {
      const known = models.find((m) => typeof model?.providerID === "string" && typeof model.id === "string" && sameModel(model, m))
      if (!known) throw new Error("This agent does not offer that model. Choose another one.")
      const variant = typeof model.variant === "string" && known.variants.includes(model.variant) ? model.variant : undefined
      store.update((s) => void (s.defaultModel = { providerID: known.providerID, id: known.id, ...(variant ? { variant } : {}) }))
      modelChoice = undefined
      push()
      // The conversation that waited for this answer can be made now.
      if (!session) await openSite()
    },
    async setAgent(id) {
      const current = needSession()
      await need().setAgent(current.id, id)
      if (session?.id === current.id) session = { ...session, agent: id }
      push()
    },
    async replyPermission(id, decision) {
      await need().replyPermission(pendingSession(permissions, id), id, decision)
      // The agent confirms with an event; don't leave the card up if that event is missed.
      if (permissions.delete(id)) push()
    },
    async answerQuestion(id, answer) {
      await need().answerQuestion(pendingSession(questions, id), id, answer)
      if (questions.delete(id)) push()
    },
    async dismissQuestion(id) {
      await need().dismissQuestion(pendingSession(questions, id), id)
      if (questions.delete(id)) push()
    },
    async startTakes(input) {
      const dir = site && siteSettings(site.origin)?.directory
      if (!dir) throw new Error("Open a project's site first: takes are copies of its folder.")
      if (!machine.local) throw new Error("Takes work only with a project on this computer for now.")
      if (!backend) throw new Error("Connect an agent first.")
      await takes.start({ dir, ask: typeof input?.ask === "string" ? input.ask : "", ...(typeof input?.n === "number" ? { n: input.n } : {}), ...(Array.isArray(input?.agents) ? { agents: input.agents.map((a) => (typeof a === "string" ? a : undefined)) } : {}) })
    },
    showTake(n) {
      flows.moved()
      const to = typeof n === "number" && n > 0 ? takes.show(n) : (takes.show(0), undefined)
      if (to) {
        if (!takesFrom) takesFrom = page?.state().url ?? ""
        return void page?.load(to)
      }
      if (n === 0 || !takes.state()) backFromTakes()
    },
    async keepTake(id) {
      if (typeof id !== "string") throw new Error("Which take?")
      // The board's panes are the takes' sites, which end with them.
      closeBoardNow()
      const said = await takes.keep(id, snapshots, session?.id)
      backFromTakes()
      showFiles(site)
      return said
    },
    async dropTakes() {
      closeBoardNow()
      await takes.drop()
      backFromTakes()
    },
    takeTranscript(id) {
      return typeof id === "string" ? takes.transcript(id) : []
    },
    async installUpdate() {
      if (!host.installUpdate) throw new Error("This copy of the app does not update itself.")
      await host.installUpdate()
    },
  }

  // ── for the shell ───────────────────────────────────────────────────────────────────────────────

  async function invoke(name: string, args: unknown): Promise<unknown> {
    const run = commands[name as CommandName] as ((...a: unknown[]) => unknown) | undefined
    if (!run) throw new Error(`Unknown command: ${String(name)}`)
    try {
      return await run(...(Array.isArray(args) ? args : []))
    } catch (err) {
      // Only the sentence goes on: the window shows it as it is.
      log("warn", `${name} failed`, say(err))
      throw new Error(say(err))
    }
  }

  return {
    commands,
    invoke,
    snapshot,
    refresh: push,
    chat() {
      if (session) void openChat(session.id)
      else toChat({ type: "reset", session: "", items: [] })
    },
    picture: (url) => chatPictures.serve(url),
    pageEvents: { onMessage: onPage, onChange: onPageChange, onDownload, onDownloadGone },
    attach(p) {
      page = p
      // A page is a desktop's until told otherwise: only a phone's is said.
      if (device() === "phone") p.setDevice("phone", phone())
      p.setZoom(zoom())
      p.setSurround(surroundInView())
    },
    detach() {
      // (The page cancels what it held as it closes.)
      closeBoardNow()
      page = undefined
      download = undefined
    },
    // A site of another computer's is opened by the controller once it is forwarded (use).
    lastUrl() {
      const last = store.settings().lastUrl ?? ""
      const saved = store.settings().server
      if (saved && "agent" in saved && saved.host && store.settings().forwards?.[saved.host]) {
        try {
          const u = new URL(last)
          if ((u.hostname === "127.0.0.1" || u.hostname === "localhost") && store.settings().forwards![saved.host]![u.port]) return ""
        } catch {}
      }
      return last
    },
    partition() {
      const saved = store.settings().server
      return partitionOf(saved && "agent" in saved ? saved.host : undefined)
    },
    lastPageBounds() {
      // From disk: only a rectangle if it has the four numbers of one.
      const b = store.settings().pageBounds
      const ok = !!b && typeof b === "object" && [b.x, b.y, b.width, b.height].every((n) => typeof n === "number" && Number.isFinite(n)) && b.width >= 1 && b.height >= 1
      return ok ? inWindow({ x: b.x, y: b.y, width: b.width, height: b.height }) : undefined
    },
    zoom,
    stepZoom(dir) {
      const to = zoomStep(zoom(), dir)
      if (to === zoom()) return to
      store.update((s) => void (to === 1 ? delete s.zoom : (s.zoom = to)))
      // The window lays itself out again and says where the page is then; till that frame, the
      // page view is where it was, at the new zoom, so it does not lag a frame behind the bar.
      page?.setZoom(to)
      if (pageShownAt) page?.setBounds(inWindow(pageShownAt))
      page?.setSurround(surroundInView())
      push()
      return to
    },
    start() {
      // An app left open overnight begins the day with a new conversation too (`today`).
      sittingTimer = setInterval(() => void today(), 5 * 60_000)
      sittingTimer.unref?.()
      void reconnectSaved()
      void sweepFiles().catch((err) => log("warn", "can't clean up old pictures of notes", say(err)))
      void takes.cleanStale().catch((err) => log("warn", "can't remove takes left from before", say(err)))
      if (store.readOnly)
        host.dialog({
          type: "warning",
          message: "Settings were written by a newer Bicycle42",
          detail: "This version leaves them untouched, so nothing you change now will be remembered. Update Bicycle42 to keep your changes.",
        })
    },
    dispose() {
      disposed = true
      clearInterval(sittingTimer)
      closeBoardNow()
      unlisten?.()
      settleChanges()
      chatPictures.clear()
      store.flush()
      // Another computer's connection ends once what the app writes there is written (the agent's
      // process there was ended by unlisten, as one here is).
      const sn = snapshots
      const away = [...remotes.values()]
      remotes.clear()
      return Promise.all([
        takes.dispose().catch((err) => log("warn", "can't end the takes", say(err))),
        flows.dispose(),
        outboxFiles.idle(),
        noteShots.idle(),
        timings.dispose(),
        Promise.all(finishing)
          .then(() => sn.idle())
          .then(() => Promise.all(away.map((m) => m.then((r) => r.close(), () => undefined)))),
      ]).then(() => undefined)
    },
  }
}
