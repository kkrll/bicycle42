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
// owner's index, branches and files are never touched). `node_modules` is a link to the owner's,
// shared: installing per take takes minutes, a link nothing. A take that installs a package
// therefore installs it in the owner's folder too; that is said in the take's prompt.
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { takePanes, type Backend, type BackendEvent, type ChatItem, type TakePane, type TakeRow, type TakesState } from "../shared/types"
import type { Snapshots } from "./snapshots"

type Log = (level: "info" | "warn" | "error", msg: string, data?: unknown) => void

/** At most this many takes of one ask: three agents and three dev servers is already much for a
 *  small computer. */
export const MAX_TAKES = 3

export type { TakePane }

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
  /** Ends the processes working in a folder (the take's dev server). */
  stopProcessesIn?(dir: string): Promise<void>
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
  /** The takes that are ready, for a board of live panes. */
  panes(): TakePane[]
  /** An event of the agent in use: true when it was a take's (and is not the controller's). */
  event(e: BackendEvent): boolean
  /** Whether the address is one of the takes' (the page showing it is not another site). */
  owns(url: string): boolean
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
}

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
function run(cmd: string, args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv; input?: string; timeout?: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: ["pipe", "pipe", "pipe"] })
    const out: Buffer[] = []
    const err: Buffer[] = []
    const timer = setTimeout(() => p.kill("SIGKILL"), opts.timeout ?? 120_000)
    p.stdout.on("data", (b: Buffer) => out.push(b))
    p.stderr.on("data", (b: Buffer) => err.push(b))
    p.on("error", (e) => (clearTimeout(timer), reject(e)))
    p.on("close", (code) => {
      clearTimeout(timer)
      if (code === 0) resolve(Buffer.concat(out).toString("utf8"))
      else reject(new Error(Buffer.concat(err).toString("utf8").trim() || `${cmd} ${args[0] ?? ""} exited with ${code}`))
    })
    // A program that does not read its input may be gone before it is written.
    p.stdin.on("error", () => {})
    p.stdin.end(opts.input ?? "")
  })
}

/** git without the owner's hooks (a worktree's checkout would run post-checkout). */
const git = (cwd: string, args: string[], opts: { env?: NodeJS.ProcessEnv; input?: string } = {}) =>
  run("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd, ...opts })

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

/** Ends the processes whose working folder is in `dir` (and their own children with them): the
 *  take's dev server, a watcher it started. Never this process. */
export async function stopProcessesIn(dir: string) {
  let real: string
  try {
    real = fs.realpathSync(dir)
  } catch {
    return
  }
  const inside = (cwd: string) => cwd === real || cwd.startsWith(real + path.sep)
  const pids: number[] = []
  if (process.platform === "linux") {
    for (const name of fs.readdirSync("/proc")) {
      const pid = Number(name)
      if (!pid || pid === process.pid) continue
      try {
        if (inside(fs.readlinkSync(`/proc/${pid}/cwd`))) pids.push(pid)
      } catch {}
    }
  } else {
    // macOS: lsof says every process's working folder ("p<pid>" then "n<path>").
    const out = await run("lsof", ["-nP", "-d", "cwd", "-F", "pn"], { cwd: "/", timeout: 20_000 }).catch(() => "")
    let pid = 0
    for (const line of out.split("\n")) {
      if (line.startsWith("p")) pid = Number(line.slice(1))
      else if (line.startsWith("n") && pid && pid !== process.pid && inside(line.slice(1))) pids.push(pid)
    }
  }
  if (!pids.length) return
  for (const pid of pids) try { process.kill(pid, "SIGTERM") } catch {}
  await new Promise((r) => setTimeout(r, 1500))
  for (const pid of pids) try { process.kill(pid, "SIGKILL") } catch {}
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
    // Nobody watches a take's conversation: what it asks is answered here. Its folder is its own
    // copy of the project, so what it may change is allowed once; a question is left to it.
    else if (e.type === "permission") void b.replyPermission(e.ask.session, e.ask.id, "once").catch((err) => log("warn", "can't answer a take's permission", say(err)))
    else if (e.type === "question") void b.dismissQuestion(e.question.session, e.question.id).catch((err) => log("warn", "can't answer a take's question", say(err)))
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
      if (set !== s || t.state !== "making") return
      changed()
      // Resolves once the run ends one way or the other (the events say how), or the takes end.
      const settled = new Promise<void>((resolve) => (t.settle = resolve))
      await a.backend.prompt(c.id, { text: takePrompt(s.ask, t.n, s.takes.length, t.port) })
      await settled
    } catch (err) {
      fail(t, say(err))
    }
  }

  /** Ends a take's agent session and what runs in its worktree, and removes the worktree. */
  async function end(s: Set, t: Take) {
    const b = t.agent?.backend
    if (b && t.session) {
      await b.stop(t.session).catch(() => false)
      await b.remove(t.session).catch(() => b.archive(t.session!, true).catch(() => {}))
    }
    await stopIn(t.tree).catch((err) => log("warn", "can't stop what runs in a take", say(err)))
    await removeTree(s.top, t.tree)
  }

  async function removeTree(top: string, tree: string) {
    await git(top, ["worktree", "remove", "--force", "--force", tree]).catch(() => {})
    fs.rmSync(path.dirname(tree), { recursive: true, force: true })
  }

  /** Every take goes: agents, servers, worktrees, the set's record. */
  function endAll(s: Set): Promise<void> {
    if (s.ending) return s.ending
    s.ending = (async () => {
      for (const t of s.takes) {
        if (t.state !== "kept") t.state = "dropped"
        t.settle?.()
      }
      await Promise.all(s.takes.map((t) => end(s, t).catch((err) => log("warn", "can't end a take", say(err)))))
      for (const u of s.unlisten.splice(0)) u()
      await git(s.top, ["worktree", "prune"]).catch(() => {})
      fs.rmSync(manifest(s.id), { force: true })
      if (set === s) set = undefined
      changed()
    })()
    return s.ending
  }

  const takes: Takes = {
    async start(input) {
      if (set) throw new Error("Takes are open already: keep one or drop them first.")
      const ask = input.ask.trim()
      if (!ask) throw new Error("Say what the takes are of.")
      const n = Math.max(1, Math.min(MAX_TAKES, Math.floor(input.n ?? MAX_TAKES)))
      let top: string
      try {
        top = (await git(input.dir, ["rev-parse", "--show-toplevel"])).trim()
      } catch {
        throw new Error("Takes need the project to be a git repository, and this folder is not one.")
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
        s.takes.push({ id: `${id}-${i}`, n: i, ...(input.agents?.[i - 1] ? { agentId: input.agents[i - 1] } : {}), agentName: "", state: "making", port: p, tree, dir: rel ? path.join(tree, rel) : tree })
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
            if (fs.existsSync(from) && !fs.existsSync(to)) fs.symlinkSync(from, to, "dir")
        }
      } catch (err) {
        for (const t of s.takes) await removeTree(top, t.tree)
        await git(top, ["worktree", "prune"]).catch(() => {})
        fs.rmSync(manifest(id), { force: true })
        throw new Error(`Can't make the takes' copies of the project: ${say(err)}`)
      }
      set = s
      changed()
      // At most `atOnce` agents at work; the rest wait for one to be done.
      const atOnce = Math.max(1, Math.min(n, input.atOnce ?? n))
      const queue = [...s.takes]
      const worker = async () => {
        for (let t = queue.shift(); t; t = queue.shift()) if (set === s) await make(s, t)
      }
      for (let i = 0; i < atOnce; i++) void worker()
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

    panes() {
      return takePanes(takes.state())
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
      return (await t.agent.backend.transcript(t.session)).items
    },

    owns(url) {
      let origin: string
      try {
        origin = new URL(url).origin
      } catch {
        return false
      }
      return !!set?.takes.some((t) => {
        if (t.address && new URL(t.address).origin === origin) return true
        // Before it is ready: its port on this computer is its too.
        return [`http://localhost:${t.port}`, `http://127.0.0.1:${t.port}`].includes(origin)
      })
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
        await git(s.top, ["apply", "--binary", "--whitespace=nowarn"], { input: patch })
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
      if (set) await endAll(set)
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
        } catch {}
        fs.rmSync(path.join(root, f), { force: true })
      }
      for (const [top, trees] of tops) {
        for (const tree of trees) {
          await stopIn(tree).catch(() => {})
          await removeTree(top, tree)
        }
        await git(top, ["worktree", "prune"]).catch(() => {})
      }
      // Folders with no record (a crash between the two) go too.
      for (const f of names) {
        if (f.endsWith(".json") || (set && f.startsWith(`${set.id}-`))) continue
        const p = path.join(root, f)
        await stopIn(p).catch(() => {})
        fs.rmSync(p, { recursive: true, force: true })
      }
      if (tops.size) log("info", "removed takes left by an earlier run", [...tops.keys()])
    },
  }
  return takes
}
