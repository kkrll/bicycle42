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
import { createTakes, siteSaid, stopProcessesIn, takePrompt, type TakeAgent, type TakesDeps } from "../src/main/takes"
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
    assert.equal(takes.owns(t.address!), true)
  }
  assert.equal(takes.owns("http://localhost:1/"), false)
  // The board's list.
  assert.deepEqual(takes.panes().map((p) => p.label), ["Take 1 · Fake Agent", "Take 2 · Fake Agent", "Take 3 · Fake Agent"])
  assert.equal(takes.show(2), rows[1]!.address)
  assert.equal(takes.state()!.shown, 2)
  // Each take has the owner's new file and packages (a link), and its own worktree.
  assert.equal(worktrees(dir), 4)
  const trees = fs.readdirSync(path.join(data, "takes")).filter((f) => !f.endsWith(".json"))
  assert.equal(trees.length, 3)
  for (const t of trees) {
    const tree = path.join(data, "takes", t, path.basename(dir))
    assert.equal(read(tree, "new.css"), "h1 { color: black }\n")
    assert.equal(fs.lstatSync(path.join(tree, "node_modules")).isSymbolicLink(), true)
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

test("takes: refused in a folder that is not a git repository, and while takes are open", async () => {
  const { dir, takes } = setup()
  await assert.rejects(takes.start({ dir: tmp("plain"), ask: "x" }), /git repository/)
  await takes.start({ dir, ask: "x", n: 1 })
  await assert.rejects(takes.start({ dir, ask: "y" }), /open already/)
})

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
