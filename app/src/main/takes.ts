// Variations as isolated takes: one ask, N takes, each made by its own agent session in its own
// git worktree of the project, served from there on its own port. The owner looks at each, keeps
// one (its change comes into the owner's folder as one turn of the app's history, so /undo takes
// it back), and everything of every take goes: its agent's session, the processes working in its
// worktree (the dev server), the worktree itself. What a quit or a crash left is cleaned at start.
//
// This computer only, and only in a git repository: a worktree is git's.
//
// What a take starts from: the owner's folder as it is, uncommitted changes and new files that are
// not ignored included (the take is made from a commit of that state, outside every branch: the
// owner's index, branches and files are never touched). `node_modules` is a folder of the take's
// own whose entries are links to the owner's packages (`linkPackages`): installing per take takes
// minutes, linking ~10 ms. What a tool writes in `node_modules` itself (Vite's `.vite`) is the
// take's; a package installed or changed through a link is the owner's, which the prompt forbids.
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { type Backend, type BackendEvent, type ChatItem, type ChatMarker, type PermissionAsk, type TakeRow, type TakesState } from "../shared/types"
import type { Snapshots } from "./snapshots"

type Log = (level: "info" | "warn" | "error", msg: string, data?: unknown) => void

/** At most this many takes of one ask: three agents and three dev servers is already much for a
 *  small computer. */
export const MAX_TAKES = 3

/** The agent a take is made by: the one in use (`shared`: its events come through the
 *  controller, which hands those of the takes' sessions to `event`), or one started for the
 *  takes alone, whose events are listened to here and whose process ends with them. */
export type TakeAgent = { id: string; name: string; backend: Backend; shared: boolean }

export type TakesDeps = {
  /** The app's data folder: the worktrees are made under `takes/` there. */
  dataDir: string
  /** The agent of that id, or the one in use without an id. Rejects with a sentence. */
  agent(id?: string): Promise<TakeAgent>
  log: Log
  /** The takes' state changed: the window is told. */
  onChange(): void
  // For tests: the parts that reach the system.
  /** Ends the processes working in a folder (the take's dev server), and what listens on its port. */
  stopProcessesIn?(dir: string, opts?: StopOptions): Promise<StopReport | void>
  /** Whether something answers at the address. */
  answers?(url: string): Promise<boolean>
  freePort?(): Promise<number>
}

export type StartTakes = {
  /** The owner's project folder (the open site's). */
  dir: string
  /** The owner's words. */
  ask: string
  /** How many takes (1..MAX_TAKES, 3 when not said). */
  n?: number
  /** The agent per take, by id: a missing one is the agent in use. */
  agents?: Array<string | undefined>
  /** Takes made at once; the rest wait their turn. All at once when not said. */
  atOnce?: number
}

export type Takes = {
  /** Makes the takes; resolves once they are under way. Rejects with a sentence (another set is
   *  open, the folder is not a git repository, …), leaving nothing behind. */
  start(input: StartTakes): Promise<void>
  /** For the window: undefined when there are none. */
  state(): TakesState | undefined
  /** An event of the agent in use: true when it was a take's (and is not the controller's). */
  event(e: BackendEvent): boolean
  /** Which take the address is (its `n`): the take's own address, or before it is ready, its port
   *  on this computer. Undefined for any other address. The one test of "this page is a take". */
  which(url: string): number | undefined
  /** Take `id`'s conversation as it is so far, to read: empty before its session starts. */
  transcript(id: string): Promise<ChatItem[]>
  /** Take `n`'s address (1-based), when it is ready. Marks it as the one shown; 0 or none: none. */
  show(n: number): string | undefined
  /** Brings take `id`'s change into the owner's folder as one turn of `session` (undo takes it
   *  back), then ends every take. Resolves with a sentence for the owner; rejects with one when
   *  nothing was brought in (the takes are left as they were). */
  keep(id: string, snapshots: Snapshots, session?: string): Promise<string>
  /** Ends every take, bringing nothing in. */
  drop(): Promise<void>
  /** Before a quit: ends what is running and removes the worktrees. */
  dispose(): Promise<void>
  /** At start: removes what an earlier run of the app left (a quit that could not finish, a crash). */
  cleanStale(): Promise<void>
}

/** What git says of a folder that is not in a repository at all. */
const NOT_A_REPO = /not a git repository/i

/** The line a take's agent ends with, as `startPrompt`'s (asks.ts). */
const SITE_LINE = /^\s*`?SITE:\s*<?(https?:\/\/[^\s<>`"']{1,2000})>?`?\s*$/gim

/** How each take is pushed away from the others: they are made at once and can't see each other. */
const LEANS = [
  "Lean toward a restrained, careful reading of the ask.",
  "Lean toward a bold, expressive reading of the ask.",
  "Lean toward an unexpected one: change the structure or the idea, not only the styling.",
]

/** What take `n` of `of` is asked. */
export function takePrompt(ask: string, n: number, of: number, port: number) {
  return [
    ask,
    "",
    `This is take ${n} of ${of}: separate attempts at the same ask are being made at the same time, each in its own copy of the project, and the reviewer will keep one. Make a take that differs from the obvious one. ${LEANS[(n - 1) % LEANS.length]}`,
    "Work only in this folder. node_modules is shared with the reviewer's own copy: do not install or remove packages.",
    "",
    `Then get this project's site running from this folder on port ${port}, and no other port, as a background command of your shell tool (not nohup, & or tmux), so it ends when this session does.`,
    "",
    `When it answers, end your reply with one line: SITE: http://localhost:${port}/`,
  ].join("\n")
}

/** The address a reply ends with, if any. */
export function siteSaid(text: string) {
  return [...text.matchAll(SITE_LINE)].pop()?.[1]
}

type Take = {
  id: string
  n: number
  agentId?: string
  agentName: string
  state: TakeRow["state"]
  port: number
  /** The worktree, and the project's folder in it (the same unless the project is a subfolder). */
  tree: string
  dir: string
  agent?: TakeAgent
  session?: string
  address?: string
  error?: string
  /** Called once it is no longer being made. */
  settle?: () => void
  /** What its agent asked to do and how the app answered (nobody watches it): its conversation
   *  shows them. */
  asks: TakeAsk[]
}

/** A permission a take's agent asked for, answered by the app. `outside`: the paths that are not
 *  the take's, for which it was refused. */
type TakeAsk = { time: number; action: string; title: string; paths: string[]; outside: string[] }

type Set = {
  id: string
  ask: string
  /** The owner's project folder, its repository's top, and the project's place in it. */
  dir: string
  top: string
  rel: string
  /** The commit the takes start from: the owner's files as they were. */
  base: string
  takes: Take[]
  shown?: number
  busy?: "keeping" | "dropping"
  /** Agents started for these takes alone: their processes end with the takes. */
  unlisten: Array<() => void>
  /** Each agent once, by id ("" the one in use), however many takes it makes. */
  agents: Map<string, Promise<TakeAgent>>
  ending?: Promise<void>
}

// ── git and the system ───────────────────────────────────────────────────────────────────────────

/** Runs a program; resolves with its output, rejects with its error output. */
function run(cmd: string, args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv; input?: string; timeout?: number; what?: string }): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: ["pipe", "pipe", "pipe"] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    const ms = opts.timeout ?? 120_000
    let late = false
    const timer = setTimeout(() => ((late = true), p.kill("SIGKILL")), ms)
    p.stdout.on("data", (b: Buffer) => out.push(b))
    p.stderr.on("data", (b: Buffer) => err.push(b))
    p.on("error", (e) => (clearTimeout(timer), reject(e)))
    p.on("close", (code, signal) => {
      clearTimeout(timer)
      if (code === 0) return resolve(Buffer.concat(out).toString("utf8"))
      const said = Buffer.concat(err).toString("utf8").trim()
      const what = opts.what ?? `${cmd} ${args[0] ?? ""}`
      reject(new Error(said || (late ? `${what} was stopped after ${ms / 1000} s` : signal ? `${what} was ended by ${signal}` : `${what} exited with ${code}`)))
    })
    // A program that does not read its input may be gone before it is written.
    p.stdin.on("error", () => {})
    p.stdin.end(opts.input ?? "")
  })
}

/** git without the owner's hooks (a worktree's checkout would run post-checkout), and saying what
 *  it says in English, whatever this person's own language is: the app reads it. */
const git = (cwd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string } = {}) =>
  run("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, ...opts, env: { LC_ALL: "C", ...opts.env }, what: `git ${args[0] ?? ""}` })

/** The folder's files as they are, as a tree of its repository (`top`), written with an index of
 *  its own: the repository's index is not touched. `exclude`: paths left out. */
async function treeOf(top: string, exclude: string[] = []) {
  const index = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "b42-takes-index-")), "index")
  try {
    // A copy of the folder's index, so that only what changed is read again.
    const own = await realGitPath(top, "index")
    if (fs.existsSync(own)) fs.copyFileSync(own, index)
    const env = { GIT_INDEX_FILE: index }
    await git(top, ["add", "-A", "--", ":/"], { env })
    // (Taken out after: named in `add`, an ignored path is an error.)
    if (exclude.length) await git(top, ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", ...exclude.map((p) => `:(top)${p}`)], { env })
    return (await git(top, ["write-tree"], { env })).trim()
  } finally {
    fs.rmSync(path.dirname(index), { recursive: true, force: true })
  }
}

async function realGitPath(top: string, name: string) {
  const p = (await git(top, ["rev-parse", "--git-path", name])).trim()
  return path.resolve(top, p)
}

/** Runs a program to its end whatever its exit code: `lsof` exits 1 on any error with the rest of
 *  its listing still written. Never rejects (a program that can't be started is code -1). */
function runAll(cmd: string, args: string[], timeout = 20_000): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd: "/", stdio: ["ignore", "pipe", "pipe"] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    const timer = setTimeout(() => p.kill("SIGKILL"), timeout)
    p.stdout.on("data", (b: Buffer) => out.push(b))
    p.stderr.on("data", (b: Buffer) => err.push(b))
    p.on("error", (e) => (clearTimeout(timer), resolve({ code: -1, out: "", err: e.message })))
    p.on("close", (code) => (clearTimeout(timer), resolve({ code: code ?? -1, out: Buffer.concat(out).toString("utf8"), err: Buffer.concat(err).toString("utf8") })))
  })
}

/** A process as the system lists it. `start` tells it apart from a later one given the same pid. */
export type Proc = { pid: number; ppid: number; pgid: number; start: string }

/** `lsof -nP -d cwd -F pn`'s listing: each process's working folder ("p<pid>" then "n<path>"),
 *  partial listings included. */
export function parseLsofCwd(out: string): Map<number, string> {
  const cwds = new Map<number, string>()
  let pid = 0
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1)) || 0
    else if (line.startsWith("n") && pid) cwds.set(pid, line.slice(1))
  }
  return cwds
}

/** `ps -A -o pid=,ppid=,pgid=,lstart=`'s listing (the start time last: it has spaces). */
export function parsePs(out: string): Proc[] {
  return out.split("\n").flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(line)
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), start: m[4]! }] : []
  })
}

/** Linux's `/proc/<pid>/stat`: its parent, group and start time (fields 4, 5 and 22; the name in
 *  field 2 may hold spaces and brackets, so they are counted from its closing one). Undefined for a
 *  zombie: it is gone but for its parent's reading of it. */
export function parseStat(pid: number, text: string): Proc | undefined {
  const f = text.slice(text.lastIndexOf(")") + 2).split(" ")
  if (f.length < 20 || f[0] === "Z" || f[0] === "X") return undefined
  return { pid, ppid: Number(f[1]), pgid: Number(f[2]), start: f[19]! }
}

/** The pids `lsof -t` lists, one a line. */
export const parsePids = (out: string) => out.split("\n").flatMap((l) => (/^\s*\d+\s*$/.test(l) ? [Number(l)] : []))

/** The sockets listening on `port` in a `/proc/net/tcp` or `tcp6` listing (their inodes). */
export function listeningInodes(text: string, port: number): string[] {
  const hex = port.toString(16).toUpperCase().padStart(4, "0")
  return text.split("\n").flatMap((line) => {
    const f = line.trim().split(/\s+/)
    // sl local rem st … uid timeout inode; 0A is LISTEN.
    return f[1]?.endsWith(`:${hex}`) && f[3] === "0A" && f[9] ? [f[9]] : []
  })
}

/** What is ended along with `roots`: their descendants, and every process of a group led by one of
 *  them (a server that went to the background keeps its group). Never `spared` (this app and the
 *  processes it runs under). */
export function toStop(procs: Proc[], roots: number[], spared: ReadonlySet<number>): number[] {
  const children = new Map<number, number[]>()
  for (const p of procs) children.set(p.ppid, [...(children.get(p.ppid) ?? []), p.pid])
  const out = new Set<number>()
  const add = (pid: number) => {
    if (out.has(pid) || spared.has(pid)) return
    out.add(pid)
    for (const c of children.get(pid) ?? []) add(c)
  }
  for (const r of roots) add(r)
  // A group's members, when its leader is one of these.
  for (const p of procs) if (p.pgid !== p.pid && out.has(p.pgid)) add(p.pid)
  return [...out]
}

/** At most this many filesystem reads in flight at once. */
const IO_LIMIT = 32

/** Runs `fn` over `items`, at most `limit` at once, keeping the results' order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]!)
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

/** The processes with these pids now, by pid (only those asked for). */
async function processesOf(pids: readonly number[]): Promise<Map<number, Proc>> {
  const all = new Map<number, Proc>()
  if (!pids.length) return all
  if (process.platform === "linux") {
    await mapLimit(pids, IO_LIMIT, async (pid) => {
      try {
        const p = parseStat(pid, await fs.promises.readFile(`/proc/${pid}/stat`, "utf8"))
        if (p) all.set(pid, p)
      } catch {}
    })
  } else {
    const r = await runAll("ps", ["-p", pids.join(","), "-o", "pid=,ppid=,pgid=,lstart="])
    for (const p of parsePs(r.out)) all.set(p.pid, p)
  }
  return all
}

/** Every process now, by pid. */
async function processes(): Promise<Map<number, Proc>> {
  if (process.platform !== "linux") {
    const all = new Map<number, Proc>()
    const r = await runAll("ps", ["-A", "-o", "pid=,ppid=,pgid=,lstart="])
    for (const p of parsePs(r.out)) all.set(p.pid, p)
    return all
  }
  const pids = (await fs.promises.readdir("/proc")).map(Number).filter((pid) => pid > 0)
  return processesOf(pids)
}

/** Every process's working folder. */
async function workingFolders(pids: Iterable<number>, log?: Log): Promise<Map<number, string>> {
  if (process.platform === "linux") {
    const cwds = new Map<number, string>()
    await mapLimit([...pids], IO_LIMIT, async (pid) => {
      try {
        cwds.set(pid, await fs.promises.readlink(`/proc/${pid}/cwd`))
      } catch {}
    })
    return cwds
  }
  // macOS: lsof exits 1 when it could not read some process, with the rest listed.
  const r = await runAll("lsof", ["-nP", "-d", "cwd", "-F", "pn"])
  if (r.code !== 0) log?.("warn", "takes: lsof did not list every process's folder", { code: r.code, err: r.err.trim().slice(0, 500) })
  return parseLsofCwd(r.out)
}

/** The processes listening on the port. */
async function listeners(port: number): Promise<number[]> {
  if (process.platform !== "linux") return parsePids((await runAll("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"])).out)
  const inodes = new Set<string>()
  for (const f of ["/proc/net/tcp", "/proc/net/tcp6"])
    try {
      for (const i of listeningInodes(await fs.promises.readFile(f, "utf8"), port)) inodes.add(i)
    } catch {}
  if (!inodes.size) return []
  const pids = (await fs.promises.readdir("/proc")).map(Number).filter((pid) => pid > 0)
  const found = await mapLimit(pids, IO_LIMIT, async (pid) => {
    try {
      for (const fd of await fs.promises.readdir(`/proc/${pid}/fd`)) {
        if (inodes.has(/^socket:\[(\d+)\]$/.exec(await safeReadlink(`/proc/${pid}/fd/${fd}`))?.[1] ?? "")) return pid
      }
    } catch {}
    return undefined
  })
  return found.filter((pid): pid is number => pid !== undefined)
}

async function safeReadlink(p: string) {
  try {
    return await fs.promises.readlink(p)
  } catch {
    return ""
  }
}

/** Whether something takes a connection on the port on this computer, now (no waiting for it). */
function listening(port: number): Promise<boolean> {
  const one = (host: string) =>
    new Promise<boolean>((resolve) => {
      const s = net.connect({ port, host })
      s.setTimeout(300, () => (s.destroy(), resolve(false)))
      s.on("connect", () => (s.destroy(), resolve(true)))
      s.on("error", () => resolve(false))
    })
  return Promise.all([one("127.0.0.1"), one("::1")]).then((x) => x.some(Boolean))
}

/** This app and the processes it runs under: never stopped. */
function spared(all: Map<number, Proc>) {
  const out = new Set<number>([process.pid])
  for (let p = all.get(process.pid)?.ppid; p && !out.has(p); p = all.get(p)?.ppid) out.add(p)
  return out
}

export type StopOptions = {
  /** The take's port: whatever still listens there once the folder's processes are ended is
   *  ended too. */
  port?: number
  /** How long a process has to end by itself after SIGTERM before SIGKILL (ms). */
  grace?: number
  log?: Log
}

/** What was ended: the processes found (and their descendants and groups), those killed after
 *  the grace, those still there after that, and the port's owners. */
export type StopReport = { found: number[]; killed: number[]; alive: number[]; portOwners: number[]; portAnswers?: boolean }

/** SIGTERM, then SIGKILL after the grace to each that is still the same process (its start time:
 *  a pid can be given to a new one meanwhile). */
async function endProcesses(pids: number[], was: Map<number, Proc>, grace: number) {
  for (const pid of pids) try { process.kill(pid, "SIGTERM") } catch {}
  const same = (now: Map<number, Proc>, asking: readonly number[]) => asking.filter((pid) => now.has(pid) && now.get(pid)?.start === was.get(pid)?.start)
  // Ends as soon as they are all gone, the grace at most: only those still there are looked up.
  let left = pids
  for (const end = Date.now() + grace; left.length && Date.now() < end; ) {
    await new Promise((r) => setTimeout(r, 50))
    left = same(await processesOf(left), left)
  }
  for (const pid of left) try { process.kill(pid, "SIGKILL") } catch {}
  if (left.length) await new Promise((r) => setTimeout(r, 100))
  return { killed: left, alive: left.length ? same(await processesOf(left), left) : [] }
}

/** Ends the processes working in `dir` (its dev server, a watcher it started), what each of them
 *  started (one that went to another folder, or to the background, included), and with `port`
 *  what still listens on the take's port after. Never this process or those it runs under. */
export async function stopProcessesIn(dir: string, opts: StopOptions = {}): Promise<StopReport> {
  const grace = opts.grace ?? 1500
  const report: StopReport = { found: [], killed: [], alive: [], portOwners: [] }
  let real: string | undefined
  try {
    real = fs.realpathSync(dir)
  } catch {}
  let all = await processes()
  const keep = spared(all)
  if (real) {
    const inside = (cwd: string) => cwd === real || cwd.startsWith(real + path.sep)
    const cwds = await workingFolders(all.keys(), opts.log)
    const roots = [...cwds].flatMap(([pid, cwd]) => (inside(cwd) && all.has(pid) ? [pid] : []))
    report.found = toStop([...all.values()], roots, keep)
    if (report.found.length) Object.assign(report, await endProcesses(report.found, all, grace))
  }
  if (opts.port) {
    report.portAnswers = await listening(opts.port)
    if (report.portAnswers) {
      all = await processes()
      const owners = (await listeners(opts.port)).filter((pid) => !keep.has(pid) && all.has(pid))
      report.portOwners = owners
      if (owners.length) {
        const r = await endProcesses(toStop([...all.values()], owners, keep), all, grace)
        report.killed.push(...r.killed)
        report.alive.push(...r.alive)
        report.portAnswers = await listening(opts.port)
      }
    }
  }
  return report
}

/** `to` as a folder of the take's own whose entries are links to the packages in `from` (a scoped
 *  `@org` folder is a folder of links one level down), so a package's files are the owner's but
 *  what a tool writes in `node_modules` itself (`.vite`, `.cache`) is the take's. `.bin` is a copy
 *  of the owner's (its links are relative: `../vite/bin/vite.js` finds the take's link to vite);
 *  pnpm's store `.pnpm` is linked whole. Other dot-entries are left out: the take's tools make
 *  their own. */
export function linkPackages(from: string, to: string) {
  fs.mkdirSync(to)
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, e.name)
    const dst = path.join(to, e.name)
    if (e.name === ".bin" && e.isDirectory()) {
      fs.mkdirSync(dst)
      for (const b of fs.readdirSync(src, { withFileTypes: true })) {
        const at = path.join(src, b.name)
        if (b.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(at), path.join(dst, b.name))
        else if (b.isFile()) fs.copyFileSync(at, path.join(dst, b.name))
      }
    } else if (e.name === ".pnpm") fs.symlinkSync(src, dst, "dir")
    else if (e.name.startsWith(".")) continue
    else if (e.name.startsWith("@") && e.isDirectory()) {
      fs.mkdirSync(dst)
      for (const c of fs.readdirSync(src)) fs.symlinkSync(path.join(src, c), path.join(dst, c), "dir")
    } else fs.symlinkSync(src, dst, e.isDirectory() ? "dir" : "file")
  }
}

/** `linkPackages`, off the event loop: the same links, made a bounded number at a time. */
export async function linkPackagesAsync(from: string, to: string) {
  await fs.promises.mkdir(to)
  const entries = await fs.promises.readdir(from, { withFileTypes: true })
  await mapLimit(entries, IO_LIMIT, async (e) => {
    const src = path.join(from, e.name)
    const dst = path.join(to, e.name)
    if (e.name === ".bin" && e.isDirectory()) {
      await fs.promises.mkdir(dst)
      const bins = await fs.promises.readdir(src, { withFileTypes: true })
      await mapLimit(bins, IO_LIMIT, async (b) => {
        const at = path.join(src, b.name)
        if (b.isSymbolicLink()) await fs.promises.symlink(await fs.promises.readlink(at), path.join(dst, b.name))
        else if (b.isFile()) await fs.promises.copyFile(at, path.join(dst, b.name))
      })
    } else if (e.name === ".pnpm") await fs.promises.symlink(src, dst, "dir")
    else if (e.name.startsWith(".")) return
    else if (e.name.startsWith("@") && e.isDirectory()) {
      await fs.promises.mkdir(dst)
      const children = await fs.promises.readdir(src)
      await mapLimit(children, IO_LIMIT, (c) => fs.promises.symlink(path.join(src, c), path.join(dst, c), "dir"))
    } else await fs.promises.symlink(src, dst, e.isDirectory() ? "dir" : "file")
  })
}

/** `p` with its links followed as far as it exists (the rest of it as written). */
function realish(p: string): string {
  try {
    return fs.realpathSync(p)
  } catch {
    const up = path.dirname(p)
    return up === p ? p : path.join(realish(up), path.basename(p))
  }
}

/** The paths a permission ask names: its locations and the files of its changes (a shell
 *  command's or a fetch's resources are not paths). A relative one is the take's folder's. */
export function askPaths(ask: Pick<PermissionAsk, "action" | "resources" | "changes">, dir: string): string[] {
  const named = [...(ask.action === "shell" || ask.action === "webfetch" ? [] : ask.resources), ...(ask.changes ?? []).map((c) => c.file)]
  return [...new Set(named.filter((p) => p && !/^[a-z][a-z0-9+.-]*:\/\//i.test(p)).map((p) => path.resolve(dir, p)))]
}

/** Whether `p` is in one of `roots` (real paths), its links followed. */
export function within(p: string, roots: string[]) {
  const r = realish(p)
  return roots.some((root) => r === root || r.startsWith(root + path.sep))
}

/** The files `git apply` says it could not write ("error: unable to write file 'sub/b.txt' mode
 *  100644: Permission denied", "error: unable to create file x: …"). */
export function unwritten(err: string): string[] {
  const out = new Set<string>()
  for (const m of err.matchAll(/^error: unable to (?:write|create|unlink)(?: file)? '?(.+?)'?(?: mode \d+)?: /gm)) out.add(m[1]!)
  return [...out]
}

/** A port nothing listens on now. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.unref()
    s.on("error", reject)
    s.listen(0, "127.0.0.1", () => {
      const port = (s.address() as net.AddressInfo).port
      s.close(() => resolve(port))
    })
  })
}

/** Whether a web server answers there, trying for a while (a dev server can take seconds). */
async function answers(url: string) {
  for (let i = 0; i < 10; i++) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(3000), redirect: "manual" })
      return true
    } catch {
      await new Promise((r) => setTimeout(r, 1000))
    }
  }
  return false
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"])

// ── the takes ────────────────────────────────────────────────────────────────────────────────────

export function createTakes(deps: TakesDeps): Takes {
  const { log } = deps
  const root = path.join(deps.dataDir, "takes")
  const stopIn = deps.stopProcessesIn ?? stopProcessesIn
  const answer = deps.answers ?? answers
  const port = deps.freePort ?? freePort
  let set: Set | undefined
  /** A set being made: a second `start` meanwhile is refused as one while a set is open. */
  let starting: Promise<void> | undefined

  const say = (err: unknown) => (err instanceof Error ? err.message : String(err))
  const changed = () => deps.onChange()
  const manifest = (id: string) => path.join(root, `${id}.json`)

  function takeOf(session: string) {
    return set?.takes.find((t) => t.session === session)
  }

  /** A take's agent is done: where it says its site is, when that answers. */
  async function finished(t: Take, ok: boolean, error?: string) {
    if (t.state !== "making") return
    if (!ok) return fail(t, error ? `The agent stopped: ${error}` : "The agent stopped before it was done.")
    try {
      const items = (await t.agent!.backend.transcript(t.session!)).items
      const last = items.findLast((i) => i.kind === "assistant" && i.parts.some((p) => p.kind === "text" && p.text.trim()))
      const said = last?.kind === "assistant" ? last.parts.map((p) => (p.kind === "text" ? p.text : "")).join("\n") : ""
      const url = siteSaid(said) ?? `http://localhost:${t.port}/`
      let host = ""
      try {
        host = new URL(url).hostname
      } catch {}
      if (!LOOPBACK.has(host) && !LOOPBACK.has(`[${host}]`)) return fail(t, `The agent said its take is at ${url}, which is not on this computer.`)
      if (!(await answer(url))) return fail(t, siteSaid(said) ? `Nothing answers at ${url}.` : "The agent did not say where its take is served, and nothing answers on its port.")
      if (t.state !== "making") return
      t.address = url
      t.state = "ready"
      t.settle?.()
      changed()
    } catch (err) {
      fail(t, `Can't read what the agent said: ${say(err)}`)
    }
  }

  function fail(t: Take, error: string) {
    if (t.state !== "making") return
    t.state = "failed"
    t.error = error
    t.settle?.()
    changed()
  }

  /** An event of a take's agent. */
  function onEvent(t: Take, e: BackendEvent) {
    const b = t.agent!.backend
    if (e.type === "run" && e.status !== "started") void finished(t, e.status === "succeeded", e.error)
    else if (e.type === "session-gone") fail(t, "The agent's conversation is gone.")
    // Nobody watches a take's conversation: what it asks is answered here (a question is left to
    // it). Its folder is its own copy of the project, so what it asks to do there is allowed once;
    // what names a path outside it is refused. Each answer is logged and kept with the take.
    else if (e.type === "permission") {
      const paths = askPaths(e.ask, t.dir)
      const outside = paths.filter((p) => !within(p, ownRoots(t)))
      const ask: TakeAsk = { time: Date.now(), action: e.ask.action, title: e.ask.message ?? "", paths, outside }
      t.asks.push(ask)
      log(outside.length ? "warn" : "info", `takes: take ${t.n} ${outside.length ? "refused" : "allowed"} ${ask.action}`, { take: t.id, kind: ask.action, title: ask.title, paths, ...(outside.length ? { outside } : {}) })
      void b.replyPermission(e.ask.session, e.ask.id, outside.length ? "reject" : "once").catch((err) => log("warn", "can't answer a take's permission", say(err)))
    }
    else if (e.type === "question") void b.dismissQuestion(e.question.session, e.question.id).catch((err) => log("warn", "can't answer a take's question", say(err)))
  }

  /** Where a take's agent may act without asking anyone: its worktree, the owner's packages its
   *  `node_modules` links to, and the system's temporary folder. */
  function ownRoots(t: Take): string[] {
    const s = set
    const out = [t.tree, os.tmpdir(), ...(s ? [path.join(s.top, "node_modules"), path.join(s.dir, "node_modules")] : [])]
    return [...new Set(out.map((p) => realish(p)))]
  }

  function sessionOf(e: BackendEvent): string | undefined {
    switch (e.type) {
      case "inbox":
      case "run":
      case "session-gone":
      case "context":
      case "permission-done":
      case "question-done":
        return e.session
      case "resync":
        return e.session
      case "session":
        return e.session.id
      case "chat":
        return e.event.session
      case "permission":
        return e.ask.session
      case "question":
        return e.question.session
      default:
        return undefined
    }
  }

  /** Makes one take: its agent, its session, its message. */
  async function make(s: Set, t: Take) {
    try {
      let got = s.agents.get(t.agentId ?? "")
      if (!got) {
        got = deps.agent(t.agentId).then((a) => {
          // Its own agent: listened to here, and its process ends with the takes.
          if (!a.shared)
            s.unlisten.push(
              a.backend.listen((e) => {
                const sid = sessionOf(e)
                const x = sid ? takeOf(sid) : undefined
                if (x) onEvent(x, e)
              }),
            )
          return a
        })
        s.agents.set(t.agentId ?? "", got)
      }
      const a = await got
      if (set !== s || t.state !== "making") return
      t.agent = a
      t.agentName = a.name
      const c = await a.backend.createSession({ directory: t.dir, title: `Take ${t.n}: ${s.ask.slice(0, 60)}` })
      t.session = c.id
      // Ended while its session was being made: end() found none to take away.
      if (set !== s || t.state !== "making") return dropSession(a.backend, c.id)
      changed()
      // Resolves once the run ends one way or the other (the events say how), or the takes end.
      const settled = new Promise<void>((resolve) => (t.settle = resolve))
      await a.backend.prompt(c.id, { text: takePrompt(s.ask, t.n, s.takes.length, t.port) })
      await settled
    } catch (err) {
      fail(t, say(err))
    }
  }

  /** Ends a session the agent keeps for a take, or puts it away when it cannot be removed. */
  async function dropSession(b: Backend, session: string) {
    await b.stop(session).catch(() => false)
    await b.remove(session).catch(() => b.archive(session, true).catch(() => {}))
  }

  /** Ends a take's agent session and what runs in its worktree, and removes the worktree. On a
   *  quit (`quick`) the processes are ended first and at once, the session alongside, and the
   *  worktree is left for the next start's `cleanStale` (the set's record says where it is). */
  async function end(s: Set, t: Take, quick = false) {
    const b = t.agent?.backend
    const session = (async () => {
      if (!b || !t.session) return
      await dropSession(b, t.session)
    })()
    if (!quick) await session
    try {
      const r = await stopIn(t.tree, { port: t.port, grace: quick ? 300 : 1500, log })
      if (r) log(r.alive.length || r.portAnswers ? "warn" : "info", `takes: take ${t.n} ended`, { take: t.id, port: t.port, found: r.found, killed: r.killed, alive: r.alive, portOwners: r.portOwners, portAnswers: !!r.portAnswers })
    } catch (err) {
      log("warn", "can't stop what runs in a take", { take: t.id, err: say(err) })
    }
    if (quick) return void (await Promise.race([session, new Promise((r) => setTimeout(r, 500))]))
    await removeTree(s.top, t.tree)
  }

  async function removeTree(top: string, tree: string) {
    await git(top, ["worktree", "remove", "--force", "--force", tree]).catch((err) => {
      // Gone already is fine (a crash before it was made, or `rmSync` below on an earlier try).
      if (fs.existsSync(tree)) log("warn", "takes: git worktree remove failed", { tree, err: say(err) })
    })
    try {
      fs.rmSync(path.dirname(tree), { recursive: true, force: true })
    } catch (err) {
      log("warn", "takes: can't remove a take's folder", { tree, err: say(err) })
    }
  }

  /** Every take goes: agents, servers, worktrees, the set's record. `quick` (a quit): what runs
   *  is ended, the worktrees and the record are left for the next start. */
  function endAll(s: Set, quick = false): Promise<void> {
    if (s.ending) return s.ending
    s.ending = (async () => {
      for (const t of s.takes) {
        if (t.state !== "kept") t.state = "dropped"
        t.settle?.()
      }
      await Promise.all(s.takes.map((t) => end(s, t, quick).catch((err) => log("warn", "can't end a take", say(err)))))
      for (const u of s.unlisten.splice(0)) u()
      if (!quick) {
        await git(s.top, ["worktree", "prune"]).catch((err) => log("warn", "takes: git worktree prune failed", say(err)))
        fs.rmSync(manifest(s.id), { force: true })
      }
      if (set === s) set = undefined
      changed()
    })()
    return s.ending
  }

  /** Makes a set of takes (`start`, once no other is open or being made). */
  async function begin(input: StartTakes) {
      const ask = input.ask.trim()
      if (!ask) throw new Error("Say what the takes are of.")
      const n = Math.max(1, Math.min(MAX_TAKES, Math.floor(input.n ?? MAX_TAKES)))
      let top: string
      try {
        top = (await git(input.dir, ["rev-parse", "--show-toplevel"])).trim()
      } catch (err) {
        // git not there, its command line tools missing, this folder another user's: its own words
        // name the fix, so they are passed on (and kept) rather than called a folder that is not
        // a repository.
        log("warn", "takes: can't find the project's repository", say(err))
        throw new Error(NOT_A_REPO.test(say(err)) ? "Takes need the project to be a git repository, and this folder is not one." : `Can't read the project's repository: ${say(err)}`)
      }
      const realDir = fs.realpathSync(input.dir)
      const rel = path.relative(fs.realpathSync(top), realDir)
      // The owner's files as they are, uncommitted changes and new files too, as a commit outside
      // every branch.
      const tree = await treeOf(top, ["node_modules", ...(rel ? [path.join(rel, "node_modules")] : [])])
      const head = await git(top, ["rev-parse", "--verify", "-q", "HEAD"]).then((x) => x.trim(), () => "")
      const base = (
        await git(top, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", "Bicycle42: the files the takes start from"], {
          env: { GIT_AUTHOR_NAME: "Bicycle42", GIT_AUTHOR_EMAIL: "takes@bicycle42", GIT_COMMITTER_NAME: "Bicycle42", GIT_COMMITTER_EMAIL: "takes@bicycle42" },
        })
      ).trim()
      const id = `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`
      const name = path.basename(top) || "project"
      const s: Set = { id, ask, dir: input.dir, top, rel, base, takes: [], unlisten: [], agents: new Map() }
      const ports = new Set<number>()
      for (let i = 1; i <= n; i++) {
        let p = await port()
        while (ports.has(p)) p = await port()
        ports.add(p)
        const tree = path.join(root, `${id}-${i}`, name)
        s.takes.push({ id: `${id}-${i}`, n: i, ...(input.agents?.[i - 1] ? { agentId: input.agents[i - 1] } : {}), agentName: "", state: "making", port: p, tree, dir: rel ? path.join(tree, rel) : tree, asks: [] })
      }
      // Written first, so that a crash while they are made still leaves a record to clean by.
      fs.mkdirSync(root, { recursive: true })
      fs.writeFileSync(manifest(id), JSON.stringify({ top, trees: s.takes.map((t) => t.tree) }))
      try {
        for (const t of s.takes) {
          fs.mkdirSync(path.dirname(t.tree), { recursive: true })
          await git(top, ["worktree", "add", "--detach", "--quiet", t.tree, base])
          // The owner's packages, shared (see the top of this file).
          for (const [from, to] of [[path.join(top, "node_modules"), path.join(t.tree, "node_modules")], ...(rel ? [[path.join(input.dir, "node_modules"), path.join(t.dir, "node_modules")]] : [])] as const)
            if (fs.existsSync(from) && !fs.existsSync(to)) await linkPackagesAsync(from, to)
        }
      } catch (err) {
        log("warn", "takes: can't make the worktrees", say(err))
        for (const t of s.takes) await removeTree(top, t.tree)
        await git(top, ["worktree", "prune"]).catch(() => {})
        fs.rmSync(manifest(id), { force: true })
        throw new Error(`Can't make the takes' copies of the project: ${say(err)}`)
      }
      set = s
      log("info", "takes: made", { id, dir: input.dir, base, takes: s.takes.map((t) => ({ tree: t.tree, port: t.port })) })
      changed()
      // At most `atOnce` agents at work; the rest wait for one to be done.
      const atOnce = Math.max(1, Math.min(n, input.atOnce ?? n))
      const queue = [...s.takes]
      const worker = async () => {
        for (let t = queue.shift(); t; t = queue.shift()) if (set === s) await make(s, t)
      }
      for (let i = 0; i < atOnce; i++) void worker()
  }

  const takes: Takes = {
    start(input) {
      if (set || starting) return Promise.reject(new Error("Takes are open already: keep one or drop them first."))
      const made = begin(input)
      starting = made.finally(() => (starting = undefined)).catch(() => {})
      return made
    },

    state() {
      const s = set
      if (!s) return undefined
      return {
        ask: s.ask,
        takes: s.takes.map((t): TakeRow => ({
          id: t.id,
          n: t.n,
          label: `Take ${t.n}`,
          agent: t.agentName || t.agentId || "",
          state: t.state,
          ...(t.address ? { address: t.address } : {}),
          ...(t.error ? { error: t.error } : {}),
        })),
        ...(s.shown ? { shown: s.shown } : {}),
        ...(s.busy ? { busy: s.busy } : {}),
      }
    },

    event(e) {
      const sid = sessionOf(e)
      const t = sid ? takeOf(sid) : undefined
      if (!t || !t.agent?.shared) return false
      onEvent(t, e)
      return true
    },

    async transcript(id) {
      const t = set?.takes.find((x) => x.id === id)
      if (!t?.agent || !t.session) return []
      const items = (await t.agent.backend.transcript(t.session)).items
      // What the app answered for it, each where it was asked.
      const marks: ChatMarker[] = t.asks.map((a, i) => ({
        kind: "marker",
        id: `take-ask-${i}`,
        time: a.time,
        tone: a.outside.length ? "error" : "info",
        text: a.outside.length
          ? `Refused by Bicycle42: ${a.action} outside this take's folder (${a.outside.join(", ")})`
          : `Allowed by Bicycle42: ${a.action}${a.title ? ` · ${a.title}` : a.paths.length ? ` · ${a.paths.join(", ")}` : ""}`,
      }))
      const out: ChatItem[] = []
      for (const item of items) {
        while (marks.length && marks[0]!.time < item.time) out.push(marks.shift()!)
        out.push(item)
      }
      return [...out, ...marks]
    },

    which(url) {
      let origin: string
      try {
        origin = new URL(url).origin
      } catch {
        return undefined
      }
      return set?.takes.find((t) => {
        if (t.address && new URL(t.address).origin === origin) return true
        // Before it is ready: its port on this computer is its too.
        return [`http://localhost:${t.port}`, `http://127.0.0.1:${t.port}`].includes(origin)
      })?.n
    },

    show(n) {
      const s = set
      if (!s) return undefined
      const t = s.takes.find((x) => x.n === n)
      if (!t?.address || t.state !== "ready") {
        if (s.shown) (s.shown = undefined), changed()
        return undefined
      }
      s.shown = n
      changed()
      return t.address
    },

    async keep(id, snapshots, session) {
      const s = set
      const t = s?.takes.find((x) => x.id === id)
      if (!s || !t) throw new Error("That take is gone.")
      if (s.busy) throw new Error("The takes are being ended already.")
      if (t.state !== "ready") throw new Error(`Take ${t.n} is not ready to keep.`)
      s.busy = "keeping"
      changed()
      try {
        // Its files as the agent left them (its own commits too), its link to the packages left out.
        const done = await treeOf(t.tree, ["node_modules", ...(s.rel ? [path.join(s.rel, "node_modules")] : [])])
        const patch = await git(s.top, ["diff", "--binary", "--no-color", "--no-ext-diff", s.base, done, ...(s.rel ? ["--", s.rel] : [])])
        if (!patch.trim()) throw new Error(`Take ${t.n} changed no file.`)
        // Before the files change: a file the take adds is then one the turn added (undo removes it).
        const start = Date.now()
        const before = await snapshots.snapshot(s.dir)
        try {
          await git(s.top, ["apply", "--check", "--binary", "--whitespace=nowarn"], { input: patch })
        } catch {
          throw new Error(`Your files changed since the takes began, where take ${t.n} changes them too, so nothing was brought in.`)
        }
        // `--check` does not try writing: a file that can't be written fails here, after the ones
        // before it were. The folder is put back as it was; failing that, what came in is one turn.
        try {
          await git(s.top, ["apply", "--binary", "--whitespace=nowarn"], { input: patch })
        } catch (err) {
          const files = unwritten(say(err))
          const which = files.length ? `: ${files.join(", ")} could not be written` : ` (${say(err).split("\n").pop()})`
          const mid = await snapshots.snapshot(s.dir)
          const back = !!before && !!mid && (mid === before || (await snapshots.apply(s.dir, mid, before).catch(() => false)))
          log("warn", "takes: a kept take could not be written", { take: t.id, files, err: say(err), putBack: back })
          if (back) throw new Error(`Take ${t.n} was not brought in${which}. Your files are as they were, and the takes are still open.`)
          if (session && before && mid) {
            await snapshots.addTurn(s.dir, { session, start, before, after: mid, messages: [] })
            throw new Error(`Take ${t.n} came in only in part${which}. /undo takes back what came in; the takes are still open.`)
          }
          throw new Error(`Take ${t.n} came in only in part${which}, and could not be taken back. The takes are still open.`)
        }
        const after = await snapshots.snapshot(s.dir)
        // One turn of the conversation, as an agent's: /undo takes it back.
        if (session && before && after && before !== after) await snapshots.addTurn(s.dir, { session, start, before, after, messages: [] })
        t.state = "kept"
        s.busy = undefined
        void endAll(s)
        return session && before && after
          ? `Kept take ${t.n}: its changes are in your files. /undo takes them back.`
          : `Kept take ${t.n}: its changes are in your files.`
      } catch (err) {
        s.busy = undefined
        changed()
        throw err
      }
    },

    async drop() {
      const s = set
      if (!s) return
      s.busy = "dropping"
      changed()
      await endAll(s)
    },

    async dispose() {
      // A set still being made is ended once it is (its record is written before any worktree).
      if (starting) await starting
      if (set) await endAll(set, true)
    },

    async cleanStale() {
      let names: string[]
      try {
        names = fs.readdirSync(root)
      } catch {
        return
      }
      const tops = new Map<string, string[]>()
      for (const f of names.filter((x) => x.endsWith(".json"))) {
        if (set && f === `${set.id}.json`) continue
        try {
          const m = JSON.parse(fs.readFileSync(path.join(root, f), "utf8")) as { top: string; trees: string[] }
          tops.set(m.top, [...(tops.get(m.top) ?? []), ...m.trees])
        } catch (err) {
          log("warn", "takes: can't read a record of takes left from before", { file: f, err: say(err) })
        }
        fs.rmSync(path.join(root, f), { force: true })
      }
      for (const [top, trees] of tops) {
        for (const tree of trees) {
          const r = await stopIn(tree, { log }).catch((err) => void log("warn", "can't stop what runs in a take", { tree, err: say(err) }))
          if (r?.found.length) log("info", "takes: ended processes left from before", { tree, found: r.found, killed: r.killed, alive: r.alive })
          await removeTree(top, tree)
        }
        await git(top, ["worktree", "prune"]).catch((err) => log("warn", "takes: git worktree prune failed", { top, err: say(err) }))
      }
      // Folders with no record (a crash between the two) go too.
      for (const f of names) {
        if (f.endsWith(".json") || (set && f.startsWith(`${set.id}-`))) continue
        const p = path.join(root, f)
        await stopIn(p, { log }).catch((err) => log("warn", "can't stop what runs in a take", { tree: p, err: say(err) }))
        try {
          fs.rmSync(p, { recursive: true, force: true })
        } catch (err) {
          log("warn", "takes: can't remove a take's folder", { tree: p, err: say(err) })
        }
      }
      if (tops.size) log("info", "removed takes left by an earlier run", [...tops.keys()])
    },
  }
  return takes
}
