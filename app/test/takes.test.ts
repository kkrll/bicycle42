// Takes (main/takes.ts) end to end with a real temporary git repository and the fake ACP agent:
// an ask, three takes each in its own worktree with its own "dev server", one kept (its change
// in the owner's folder as one turn that undo takes back), and nothing of any take left after.
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { afterEach, test } from "node:test"
import { createAcp, timing } from "../src/main/acp"
import { createSnapshots } from "../src/main/snapshots"
import { takePanes } from "../src/shared/types"
import { askPaths, createTakes, listeningInodes, parseLsofCwd, parsePids, parsePs, parseStat, siteSaid, stopProcessesIn, takePrompt, toStop, unwritten, type TakeAgent, type TakesDeps } from "../src/main/takes"
import { fakeAgent, type FakeAgent } from "./fake-agent"

timing.save = 0

const tmp = (name: string) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `b42-takes-${name}-`)))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(what: () => boolean, ms = 10_000) {
  const end = Date.now() + ms
  while (!what()) {
    if (Date.now() > end) throw new Error("timed out")
    await sleep(10)
  }
}
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
const status = (dir: string) => execFileSync("git", ["status", "--porcelain"], { cwd: dir, encoding: "utf8" }).trimEnd()
const read = (dir: string, file: string) => fs.readFileSync(path.join(dir, file), "utf8")

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

/** A repository with a commit, an uncommitted change, a new file, and ignored packages. */
function repo() {
  const dir = tmp("repo")
  git(dir, "init", "-q", "-b", "main")
  git(dir, "config", "user.email", "t@example.com")
  git(dir, "config", "user.name", "T")
  fs.writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n")
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>Hello</h1>\n<p>one</p>\n")
  git(dir, "add", "-A")
  git(dir, "commit", "-q", "-m", "first")
  // Not committed: the takes start from these too.
  fs.writeFileSync(path.join(dir, "index.html"), "<h1>Hello, owner</h1>\n<p>one</p>\n")
  fs.writeFileSync(path.join(dir, "new.css"), "h1 { color: black }\n")
  fs.mkdirSync(path.join(dir, "node_modules", "pkg"), { recursive: true })
  fs.writeFileSync(path.join(dir, "node_modules", "pkg", "index.js"), "module.exports = 1\n")
  return dir
}

/** A fake agent whose turn makes a take: changes the page in its folder, serves it on the port it
 *  was told, and ends with the SITE line. */
function takingAgent(servers: Map<string, http.Server>) {
  const fake = fakeAgent()
  fake.onPrompt = async (turn) => {
    const cwd = fake.sessions.get(turn.session)!.cwd
    const n = Number(/This is take (\d+) of/.exec(turn.text)?.[1])
    const port = Number(/on port (\d+)/.exec(turn.text)?.[1])
    fs.writeFileSync(path.join(cwd, "index.html"), read(cwd, "index.html").replace("<p>one</p>", `<p>take ${n}</p>`))
    fs.writeFileSync(path.join(cwd, `take-${n}.css`), `p { order: ${n} }\n`)
    const server = http.createServer((_req, res) => res.end(read(cwd, "index.html")))
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r))
    servers.set(cwd, server)
    await turn.say({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `Done.\nSITE: http://localhost:${port}/` }, messageId: "m1" })
  }
  return fake
}

function setup(opts: { fake?: FakeAgent; agentIds?: string[] } = {}) {
  const dir = repo()
  const data = tmp("data")
  const servers = new Map<string, http.Server>()
  const fake = opts.fake ?? takingAgent(servers)
  const backend = createAcp({ id: "fake", name: "Fake Agent", command: ["fake"], connect: () => fake.connect() })
  const stopped: string[] = []
  const asked: Array<string | undefined> = []
  let changes = 0
  const deps: TakesDeps = {
    dataDir: data,
    log: () => {},
    onChange: () => void changes++,
    agent: async (id) => {
      asked.push(id)
      return { id: id ?? "fake", name: id ? `Agent ${id}` : "Fake Agent", backend, shared: false } satisfies TakeAgent
    },
    // The "dev servers" are in this process: they are closed by folder, as the real one ends
    // the processes working in it.
    stopProcessesIn: async (tree) => {
      stopped.push(tree)
      for (const [cwd, s] of servers) if (cwd.startsWith(tree)) (s.close(), servers.delete(cwd))
    },
  }
  const takes = createTakes(deps)
  cleanups.push(async () => {
    await takes.dispose()
    for (const s of servers.values()) s.close()
  })
  return { dir, data, takes, fake, backend, servers, stopped, asked, deps, changes: () => changes }
}

const worktrees = (dir: string) => git(dir, "worktree", "list", "--porcelain").split("\n").filter((l) => l.startsWith("worktree ")).length

// Caught 2026-12-06: the turn's snapshot came after the take's files, so undo kept a file the take had added.
test("takes: three takes of one ask, each in its own copy with the owner's uncommitted files, one kept and undone, nothing left", async () => {
  const { dir, data, takes, stopped } = setup()
  const head = git(dir, "rev-parse", "HEAD")
  const was = status(dir)
  await takes.start({ dir, ask: "Make the paragraph say something better" })
  assert.equal(takes.state()?.takes.length, 3)
  await until(() => takes.state()!.takes.every((t) => t.state !== "making"))
  const rows = takes.state()!.takes
  assert.deepEqual(rows.map((t) => [t.label, t.agent, t.state]), [
    ["Take 1", "Fake Agent", "ready"],
    ["Take 2", "Fake Agent", "ready"],
    ["Take 3", "Fake Agent", "ready"],
  ])
  // Three ports, and what answers there is each take's own page, made from the owner's files as
  // they were (the uncommitted heading).
  assert.equal(new Set(rows.map((t) => t.address)).size, 3)
  for (const t of rows) {
    const body = await (await fetch(t.address!)).text()
    assert.equal(body, `<h1>Hello, owner</h1>\n<p>take ${t.n}</p>\n`)
    assert.equal(takes.which(`${t.address!}deeper/page?x=1`), t.n, "any page of a take's site is that take")
  }
  assert.equal(takes.which("http://localhost:1/"), undefined)
  assert.equal(takes.which("not a url"), undefined)
  // The board's list.
  assert.deepEqual(takePanes(takes.state()).map((p) => p.label), ["Take 1 · Fake Agent", "Take 2 · Fake Agent", "Take 3 · Fake Agent"])
  assert.equal(takes.show(2), rows[1]!.address)
  assert.equal(takes.state()!.shown, 2)
  // Each take has the owner's new file and packages (links), and its own worktree.
  assert.equal(worktrees(dir), 4)
  const trees = fs.readdirSync(path.join(data, "takes")).filter((f) => !f.endsWith(".json"))
  assert.equal(trees.length, 3)
  for (const t of trees) {
    const tree = path.join(data, "takes", t, path.basename(dir))
    assert.equal(read(tree, "new.css"), "h1 { color: black }\n")
    assert.equal(fs.lstatSync(path.join(tree, "node_modules", "pkg")).isSymbolicLink(), true)
  }
  // The owner's files are untouched while the takes are made.
  assert.equal(read(dir, "index.html"), "<h1>Hello, owner</h1>\n<p>one</p>\n")
  assert.equal(fs.existsSync(path.join(dir, "take-2.css")), false)

  // Keep take 2: its change comes in as one turn of the conversation.
  const snaps = createSnapshots(tmp("snaps"))
  const said = await takes.keep(rows[1]!.id, snaps, "s1")
  assert.match(said, /Kept take 2.*\/undo/)
  assert.equal(read(dir, "index.html"), "<h1>Hello, owner</h1>\n<p>take 2</p>\n")
  assert.equal(read(dir, "take-2.css"), "p { order: 2 }\n")
  assert.equal(fs.existsSync(path.join(dir, "take-1.css")), false)
  // Not a commit, not staged: the owner's repository is as it was, but for the files.
  assert.equal(git(dir, "rev-parse", "HEAD"), head)
  assert.equal(was, " M index.html\n?? new.css")
  assert.equal(status(dir), " M index.html\n?? new.css\n?? take-2.css")
  assert.equal(fs.lstatSync(path.join(dir, "node_modules")).isDirectory(), true)

  // Everything of every take goes.
  await until(() => takes.state() === undefined)
  assert.equal(worktrees(dir), 1)
  assert.deepEqual(fs.readdirSync(path.join(data, "takes")), [])
  assert.equal(stopped.length, 3)

  // /undo's way: the turn is in the folder's log, and reversing it gives the owner's files back.
  const h = await snaps.history(dir)
  const turn = h.turns.findLast((t) => t.session === "s1")!
  assert.ok(turn)
  assert.ok(await snaps.reverse(dir, [turn]))
  assert.equal(read(dir, "index.html"), "<h1>Hello, owner</h1>\n<p>one</p>\n")
  assert.equal(fs.existsSync(path.join(dir, "take-2.css")), false)
  assert.equal(read(dir, "new.css"), "h1 { color: black }\n")
})

test("takes: dropping them all brings nothing in and leaves nothing behind", async () => {
  const { dir, data, takes } = setup()
  await takes.start({ dir, ask: "Try it", n: 2 })
  await until(() => takes.state()!.takes.every((t) => t.state === "ready"))
  await takes.drop()
  assert.equal(takes.state(), undefined)
  assert.equal(read(dir, "index.html"), "<h1>Hello, owner</h1>\n<p>one</p>\n")
  assert.equal(worktrees(dir), 1)
  assert.deepEqual(fs.readdirSync(path.join(data, "takes")), [])
})

test("takes: a session the agent makes after they were dropped is taken away too", async () => {
  const { dir, takes, fake, backend, deps } = setup()
  // The agent in use: the takes end but its backend stays up, so session/new can still be answered.
  deps.agent = async () => ({ id: "fake", name: "Fake Agent", backend, shared: true })
  let asked!: () => void
  const asking = new Promise<void>((r) => (asked = r))
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  const create = backend.createSession.bind(backend)
  backend.createSession = async (input) => {
    asked()
    await held
    return create(input)
  }
  await takes.start({ dir, ask: "Try it", n: 1 })
  // Dropped while the agent is still answering session/new.
  await asking
  await takes.drop()
  assert.equal(takes.state(), undefined)
  release()
  await until(() => fake.calls.some((c) => c.method === "session/delete"))
  assert.equal(fake.sessions.size, 0)
})

test("takes: the agent per take is a parameter, each started once; one at a time when asked", async () => {
  const { dir, takes, asked } = setup()
  await takes.start({ dir, ask: "Try it", agents: [undefined, "codex", "codex"], atOnce: 1 })
  // One agent at work at a time: the second is asked for only once the first is done.
  await until(() => asked.length >= 1)
  await until(() => takes.state()!.takes.every((t) => t.state === "ready"))
  // An agent that makes two takes is started once.
  assert.deepEqual(asked, [undefined, "codex"])
  assert.deepEqual(takes.state()!.takes.map((t) => t.agent), ["Fake Agent", "Agent codex", "Agent codex"])
})

// Caught 2026-12-06: git add was told to leave out an ignored node_modules, which git refuses.
test("takes: a take whose agent says no address and serves nothing fails, and can't be kept", async () => {
  const fake = fakeAgent()
  fake.onPrompt = async (turn) => {
    await turn.say({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "I could not start it." }, messageId: "m1" })
  }
  const { dir, takes, deps } = setup({ fake })
  deps.answers = async () => false
  const t2 = createTakes(deps)
  cleanups.push(() => t2.dispose())
  await t2.start({ dir, ask: "Try it", n: 1 })
  await until(() => t2.state()!.takes[0]!.state !== "making")
  assert.equal(t2.state()!.takes[0]!.state, "failed")
  assert.match(t2.state()!.takes[0]!.error!, /did not say where/)
  await assert.rejects(t2.keep(t2.state()!.takes[0]!.id, createSnapshots(tmp("s"))), /not ready/)
  void takes
})

// Caught 2026-12-06: git add was told to leave out an ignored node_modules, which git refuses.
test("takes: refused in a folder that is not a git repository, and while takes are open", async () => {
  const { dir, takes } = setup()
  await assert.rejects(takes.start({ dir: tmp("plain"), ask: "x" }), /git repository/)
  await takes.start({ dir, ask: "x", n: 1 })
  await assert.rejects(takes.start({ dir, ask: "y" }), /open already/)
})

test("takes: a repository git can't read is said in git's own words, not called a folder that is not one", async () => {
  const { takes } = setup()
  const broken = repo()
  fs.writeFileSync(path.join(broken, ".git", "config"), "this is not git config\n")
  await assert.rejects(takes.start({ dir: broken, ask: "x" }), /^Error: Can't read the project's repository: fatal: bad config line 1/)
})

// Caught 2026-12-06: git add was told to leave out an ignored node_modules, which git refuses.
test("takes: what a crash left is removed at the next start", async () => {
  const { dir, data, deps } = setup()
  const first = createTakes(deps)
  await first.start({ dir, ask: "x", n: 2 })
  await until(() => first.state()!.takes.every((t) => t.state === "ready"))
  assert.equal(worktrees(dir), 3)
  // The app is gone without ending them; the next one cleans up.
  const next = createTakes(deps)
  await next.cleanStale()
  assert.equal(worktrees(dir), 1)
  assert.deepEqual(fs.readdirSync(path.join(data, "takes")), [])
})

test("takes: the prompt and the SITE line", () => {
  const p = takePrompt("Bolder hero", 2, 3, 5173)
  assert.match(p, /^Bolder hero\n/)
  assert.match(p, /take 2 of 3/)
  assert.match(p, /port 5173, and no other port/)
  assert.equal(siteSaid("Done.\n`SITE: http://localhost:5173/`"), "http://localhost:5173/")
  assert.equal(siteSaid("no line"), undefined)
})

test("takes: the processes working in a take's folder are ended, others are not", async () => {
  const inside = tmp("inside")
  const outside = tmp("outside")
  const spawnIn = (cwd: string) => spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd, stdio: "ignore" })
  const a = spawnIn(inside)
  const b = spawnIn(outside)
  cleanups.push(() => void b.kill("SIGKILL"))
  const gone = new Promise((r) => a.on("exit", r))
  await sleep(200)
  await stopProcessesIn(inside)
  await gone
  assert.equal(b.exitCode, null)
})

// ── review findings ─────────────────────────────────────────────────────────────────────────────

test("takes: two starts at once make one set, the other refused, and dropping it leaves nothing", async () => {
  const { dir, data, takes } = setup()
  const [a, b] = await Promise.allSettled([takes.start({ dir, ask: "one", n: 2 }), takes.start({ dir, ask: "two", n: 2 })])
  assert.deepEqual([a.status, b.status].sort(), ["fulfilled", "rejected"])
  const refused = (a.status === "rejected" ? a : b) as PromiseRejectedResult
  assert.match(String(refused.reason), /open already/)
  await takes.drop()
  assert.equal(worktrees(dir), 1)
  assert.deepEqual(fs.readdirSync(path.join(data, "takes")), [])
})

test("takes: a page at a take's address is known as that take, by its port before it is ready and by its address after", async () => {
  const fake = fakeAgent()
  const servers = new Map<string, http.Server>()
  const ports = new Map<number, number>()
  let go!: () => void
  const gate = new Promise<void>((r) => (go = r))
  fake.onPrompt = async (turn) => {
    const cwd = fake.sessions.get(turn.session)!.cwd
    const n = Number(/This is take (\d+) of/.exec(turn.text)?.[1])
    const port = Number(/on port (\d+)/.exec(turn.text)?.[1])
    ports.set(n, port)
    await gate
    const server = http.createServer((_req, res) => res.end("ok"))
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r))
    servers.set(cwd, server)
    await turn.say({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `SITE: http://localhost:${port}/` }, messageId: "m1" })
  }
  const { dir, takes } = setup({ fake })
  cleanups.push(() => servers.forEach((s) => s.close()))
  await takes.start({ dir, ask: "x", n: 2 })
  await until(() => ports.size === 2)
  assert.ok(takes.state()!.takes.every((t) => t.state === "making"))
  for (const [n, port] of ports) {
    assert.equal(takes.which(`http://localhost:${port}/`), n, "before it is ready: its port")
    assert.equal(takes.which(`http://127.0.0.1:${port}/about`), n)
  }
  go()
  await until(() => takes.state()!.takes.every((t) => t.state === "ready"))
  for (const t of takes.state()!.takes) assert.equal(takes.which(t.address!), t.n, "once ready: its address")
  await takes.drop()
  assert.equal(takes.which(`http://localhost:${ports.get(1)}/`), undefined, "dropped: no take")
})

test("takes: a keep that can't write every file puts the folder back, says which, and leaves the takes open", async () => {
  const fake = fakeAgent()
  const servers = new Map<string, http.Server>()
  fake.onPrompt = async (turn) => {
    const cwd = fake.sessions.get(turn.session)!.cwd
    const port = Number(/on port (\d+)/.exec(turn.text)?.[1])
    fs.writeFileSync(path.join(cwd, "a.txt"), "A by the take\n")
    fs.writeFileSync(path.join(cwd, "sub", "b.txt"), "B by the take\n")
    const server = http.createServer((_req, res) => res.end("ok"))
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r))
    servers.set(cwd, server)
    await turn.say({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `SITE: http://localhost:${port}/` }, messageId: "m1" })
  }
  const { dir, takes } = setup({ fake })
  cleanups.push(() => servers.forEach((s) => s.close()))
  fs.writeFileSync(path.join(dir, "a.txt"), "a\n")
  fs.mkdirSync(path.join(dir, "sub"))
  fs.writeFileSync(path.join(dir, "sub", "b.txt"), "b\n")
  await takes.start({ dir, ask: "x", n: 1 })
  await until(() => takes.state()!.takes[0]!.state === "ready")
  fs.chmodSync(path.join(dir, "sub"), 0o555)
  cleanups.push(() => fs.chmodSync(path.join(dir, "sub"), 0o755))
  await assert.rejects(takes.keep(takes.state()!.takes[0]!.id, createSnapshots(tmp("snaps")), "s1"), (err: Error) => {
    assert.match(err.message, /sub\/b\.txt/)
    assert.match(err.message, /as they were/)
    return true
  })
  assert.equal(read(dir, "a.txt"), "a\n")
  assert.equal(read(dir, "sub/b.txt"), "b\n")
  assert.equal(takes.state()!.takes[0]!.state, "ready")
  assert.equal(takes.state()!.busy, undefined)
})

test("takes: a process that left the take's folder, a child of one working there, is ended too", async () => {
  const inside = tmp("inside")
  const sh = spawn("bash", ["-c", "(cd / && exec sleep 1001) & echo $!; wait"], { cwd: inside, stdio: ["ignore", "pipe", "ignore"] })
  const pid = Number(await new Promise<string>((r) => sh.stdout.once("data", (b: Buffer) => r(b.toString()))))
  cleanups.push(() => {
    try {
      process.kill(pid, "SIGKILL")
    } catch {}
  })
  assert.ok(pid > 0)
  const report = await stopProcessesIn(inside, { grace: 500 })
  assert.ok(report && report.found.includes(pid), "the child that left is found")
  await sleep(50)
  assert.throws(() => process.kill(pid, 0), "the child that left is gone")
})

test("takes: what still listens on a take's port after its folder's processes end is ended too", async () => {
  const outside = tmp("outside")
  const srv = spawn(process.execPath, ["-e", "const s=require('net').createServer().listen(0,'127.0.0.1',()=>console.log(s.address().port))"], { cwd: outside, stdio: ["ignore", "pipe", "ignore"] })
  cleanups.push(() => void srv.kill("SIGKILL"))
  const port = Number(await new Promise<string>((r) => srv.stdout.once("data", (b: Buffer) => r(b.toString()))))
  const gone = new Promise((r) => srv.on("exit", r))
  const report = await stopProcessesIn(tmp("inside"), { port, grace: 500 })
  await Promise.race([gone, sleep(3000).then(() => assert.fail("the port's owner is still running"))])
  assert.deepEqual(report?.portOwners, [srv.pid])
  assert.equal(report?.portAnswers, false)
})

test("takes: a take's node_modules is its own folder of links to the owner's packages, and what it writes there stays its own", async () => {
  const { dir, data, takes } = setup()
  fs.mkdirSync(path.join(dir, "node_modules", "@org", "a"), { recursive: true })
  fs.writeFileSync(path.join(dir, "node_modules", "@org", "a", "index.js"), "module.exports = 'a'\n")
  fs.mkdirSync(path.join(dir, "node_modules", ".bin"))
  fs.symlinkSync("../pkg/index.js", path.join(dir, "node_modules", ".bin", "pkg"))
  fs.mkdirSync(path.join(dir, "node_modules", ".vite"))
  await takes.start({ dir, ask: "x", n: 1 })
  await until(() => takes.state()!.takes[0]!.state === "ready")
  const tree = path.join(data, "takes", fs.readdirSync(path.join(data, "takes")).find((f) => !f.endsWith(".json"))!, path.basename(dir))
  const nm = path.join(tree, "node_modules")
  assert.equal(fs.lstatSync(nm).isDirectory(), true)
  assert.equal(fs.lstatSync(path.join(nm, "pkg")).isSymbolicLink(), true)
  assert.equal(fs.lstatSync(path.join(nm, "@org")).isDirectory(), true)
  assert.equal(read(nm, "@org/a/index.js"), "module.exports = 'a'\n")
  assert.equal(read(nm, ".bin/pkg"), "module.exports = 1\n")
  assert.equal(fs.existsSync(path.join(nm, ".vite")), false)
  // A dependency cache written in the take is the take's.
  fs.mkdirSync(path.join(nm, ".vite", "deps"), { recursive: true })
  fs.writeFileSync(path.join(nm, ".vite", "deps", "x.js"), "x")
  assert.equal(fs.existsSync(path.join(dir, "node_modules", ".vite", "deps")), false)
  await takes.drop()
  assert.equal(read(dir, "node_modules/pkg/index.js"), "module.exports = 1\n")
  assert.equal(read(dir, "node_modules/@org/a/index.js"), "module.exports = 'a'\n")
  assert.equal(fs.readlinkSync(path.join(dir, "node_modules", ".bin", "pkg")), "../pkg/index.js")
})

test("takes: a take's agent is refused what names a path outside its folder, allowed the rest, and both are logged and shown in its conversation", async () => {
  const fake = fakeAgent()
  const answers: unknown[] = []
  const options = [
    { optionId: "yes", kind: "allow_once", name: "Allow" },
    { optionId: "no", kind: "reject_once", name: "Reject" },
  ]
  fake.onPrompt = async (turn) => {
    const cwd = fake.sessions.get(turn.session)!.cwd
    const ask = (id: string, kind: string, title: string, paths: string[], rawInput: object = {}) =>
      turn.ask({ toolCall: { toolCallId: id, kind, title, locations: paths.map((p) => ({ path: p })), rawInput }, options })
    answers.push(await ask("t1", "edit", "Edit index.html", [path.join(cwd, "index.html")]))
    answers.push(await ask("t2", "edit", "Edit the owner's file", [path.join(os.homedir(), "elsewhere.txt")]))
    answers.push(await ask("t3", "execute", "npm run dev", [], { command: "npm run dev" }))
    answers.push(await ask("t4", "edit", "A dependency cache", [path.join(os.tmpdir(), "x", "y.js")]))
    await turn.say({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "no site" }, messageId: "m1" })
  }
  const { dir, takes, deps } = setup({ fake })
  const logged: string[] = []
  deps.log = (_level, msg) => void logged.push(msg)
  deps.answers = async () => false
  const t = createTakes(deps)
  cleanups.push(() => t.dispose())
  await t.start({ dir, ask: "x", n: 1 })
  await until(() => t.state()!.takes[0]!.state !== "making")
  assert.deepEqual(answers.map((a) => (a as { outcome: { optionId: string } }).outcome.optionId), ["yes", "no", "yes", "yes"])
  assert.deepEqual(logged.filter((l) => /allowed|refused/.test(l)), ["takes: take 1 allowed edit", "takes: take 1 refused edit", "takes: take 1 allowed shell", "takes: take 1 allowed edit"])
  const marks = (await t.transcript(t.state()!.takes[0]!.id)).flatMap((i) => (i.kind === "marker" ? [i.text] : []))
  assert.equal(marks.length, 4)
  assert.match(marks[1]!, /^Refused by Bicycle42: edit outside this take's folder \(.*elsewhere\.txt\)/)
  assert.match(marks[2]!, /^Allowed by Bicycle42: shell/)
  void takes
})

test("takes: the paths a permission ask names", () => {
  assert.deepEqual(askPaths({ action: "edit", resources: ["/a/b.txt", "rel.txt"], changes: [{ file: "c.txt", patch: "", additions: 0, deletions: 0 }] }, "/t"), ["/a/b.txt", "/t/rel.txt", "/t/c.txt"])
  assert.deepEqual(askPaths({ action: "shell", resources: ["rm -rf /"] }, "/t"), [])
  assert.deepEqual(askPaths({ action: "webfetch", resources: ["https://x.dev/"] }, "/t"), [])
})

test("takes: the listings the processes are found in are read whatever the program's exit", () => {
  // lsof exits 1 on any process it could not read, with the rest listed.
  assert.deepEqual([...parseLsofCwd("p1\nn/\np412\nfcwd\nn/Users/k/takes/a-1/site\np500\n")], [[1, "/"], [412, "/Users/k/takes/a-1/site"]])
  assert.deepEqual(parsePs("    1     0     1 Sat Dec  6 09:00:01 2026\n  412     1   412 Sat Dec  6 10:12:13 2026\nbad line\n"), [
    { pid: 1, ppid: 0, pgid: 1, start: "Sat Dec  6 09:00:01 2026" },
    { pid: 412, ppid: 1, pgid: 412, start: "Sat Dec  6 10:12:13 2026" },
  ])
  assert.deepEqual(parsePids("412\n413\n"), [412, 413])
  const stat = "77 (a (weird) name) S 70 77 70 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 1 0 123456 1000 10"
  assert.deepEqual(parseStat(77, stat), { pid: 77, ppid: 70, pgid: 77, start: "123456" })
  assert.equal(parseStat(78, "78 (z) Z 70 70 70 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 5 0 0"), undefined)
  const tcp = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 4242 1\n   1: 0100007F:1F90 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  1000        0 4343 1\n"
  assert.deepEqual(listeningInodes(tcp, 8080), ["4242"])
  assert.deepEqual(unwritten("warning: unable to unlink 'sub/b.txt': Permission denied\nerror: unable to write file 'sub/b.txt' mode 100644: Permission denied\n"), ["sub/b.txt"])
})

test("takes: what is ended with a take's processes: their descendants and the groups they lead, never the app", () => {
  const procs = [
    { pid: 1, ppid: 0, pgid: 1, start: "" },
    { pid: 10, ppid: 1, pgid: 10, start: "" }, // the app
    { pid: 20, ppid: 10, pgid: 10, start: "" }, // the agent, in the app's group
    { pid: 30, ppid: 20, pgid: 30, start: "" }, // the take's shell, in the worktree
    { pid: 31, ppid: 30, pgid: 30, start: "" }, // a child that went to /
    { pid: 40, ppid: 1, pgid: 30, start: "" }, // a server that went to the background
    { pid: 50, ppid: 20, pgid: 10, start: "" }, // another of the agent's
  ]
  assert.deepEqual(toStop(procs, [30], new Set([10, 1])).sort(), [30, 31, 40])
  assert.deepEqual(toStop(procs, [10], new Set([10, 1])), [])
})

test("takes: a quit ends what runs at once and leaves the worktrees to the next start", async () => {
  const { dir, data, deps, stopped } = setup()
  const first = createTakes(deps)
  await first.start({ dir, ask: "x", n: 2 })
  await until(() => first.state()!.takes.every((t) => t.state === "ready"))
  const t0 = Date.now()
  await first.dispose()
  assert.ok(Date.now() - t0 < 1500, `quick: ${Date.now() - t0} ms`)
  assert.equal(first.state(), undefined)
  assert.equal(stopped.length, 2)
  assert.equal(worktrees(dir), 3)
  assert.equal(fs.readdirSync(path.join(data, "takes")).filter((f) => f.endsWith(".json")).length, 1)
})
