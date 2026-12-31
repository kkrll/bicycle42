// Runs the unit tests (dist/test/*.test.cjs, built by `scripts/build.mjs --tests`) and fails when
// any file's results did not all arrive, which node's own exit code does not.
//
//   node scripts/unit.mjs [dist/test/some.test.cjs ...]
//
// UNIT_SHARD=1/2 runs every second file, from the first (CI: a machine for each part).
// UNIT_CONCURRENCY is how many files run at once, two more than there are processors without it: most
// of a test's time is spent waiting (for a process, an ssh, a timer).
//
// Why: node --test runs each file in a child process that reports over a pipe. With
// --test-force-exit the child calls process.exit() as soon as its tests are done, and what it
// had written that the pipe (64 KiB on Linux) could not hold yet is thrown away: a file whose
// reports are over 64 KiB (review.test, controller.test, acp.test) lost its last results whenever
// the parent was slow to read, and the run still said "pass 349, fail 0" and exited 0. So the
// flag is not used here. Without it a child that leaves a handle open does not end; the watchdog
// below ends the run after UNIT_TIMEOUT_S (600) and names the files that had not finished.
//
// And whatever else may lose a file, the guard checks, from a second reporter's count
// (unit-ledger.mjs), that every file was heard from and that every test a file announced has
// finished. Counting `test(` in the source would miss the tests a loop declares.
import { execFileSync, spawn } from "node:child_process"
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { heavyLock } from "./heavy-lock.mjs"

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const testDir = path.join(root, "dist", "test")
const [shard, shards] = (process.env.UNIT_SHARD ?? "1/1").split("/").map(Number)
if (!(shard >= 1 && shard <= shards)) {
  console.error(`unit: UNIT_SHARD is "${process.env.UNIT_SHARD}", not a part of a whole such as 1/2`)
  process.exit(1)
}
const files = (process.argv.length > 2
  ? process.argv.slice(2).map((f) => path.resolve(f))
  : fs.readdirSync(testDir).filter((f) => f.endsWith(".test.cjs")).sort().map((f) => path.join(testDir, f))
).filter((_, i) => i % shards === shard - 1)
if (!files.length) {
  console.error("unit: no test files in dist/test; run `node scripts/build.mjs --tests` first")
  process.exit(1)
}

await heavyLock("unit tests")

// Electron 44 downloads its binary lazily on first require("electron"), not during install. When
// several test files in one shard require it at once on a fresh runner, concurrent extracts race
// into node_modules/electron/dist. Trigger the download once here before workers spawn.
if (files.some((f) => fs.readFileSync(f, "utf8").includes('require("electron")'))) {
  createRequire(path.join(root, "package.json"))("electron")
}

const timeout = Number(process.env.UNIT_TIMEOUT_S ?? 600) * 1000
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "b42-unit-"))
const ledgerFile = path.join(tmp, "ledger.json")
// The test files' own temporary folders go here (TMPDIR), and go with it at the end: a test that
// does not clean up after itself no longer leaves its folders behind in /tmp, which on a machine
// whose /tmp is in memory filled it and made later runs fail on writes. Short, for unix sockets.
const scratch = path.join(tmp, "t")
fs.mkdirSync(scratch)
// Where the files' processes write what keeps them alive when the watchdog asks (hang-report.cjs).
const hangDir = path.join(tmp, "hang")
fs.mkdirSync(hangDir)
const hangReport = path.join(root, "scripts", "hang-report.cjs")

// Its own process group, so that the watchdog ends the files' processes too.
const child = spawn(
  process.execPath,
  [
    "--test",
    `--test-concurrency=${process.env.UNIT_CONCURRENCY ?? os.availableParallelism() + 2}`,
    `--require=${hangReport}`,
    "--test-reporter=spec", "--test-reporter-destination=stdout",
    `--test-reporter=${path.join(root, "scripts", "unit-ledger.mjs")}`, `--test-reporter-destination=${ledgerFile}`,
    ...files,
  ],
  { stdio: "inherit", cwd: root, detached: true, env: { ...process.env, TMPDIR: scratch, B42_HANG_DIR: hangDir } },
)
let timedOut = false
const watchdog = setTimeout(async () => {
  timedOut = true
  await reportHang()
  try { process.kill(-child.pid, "SIGTERM") } catch {}
  setTimeout(() => { try { process.kill(-child.pid, "SIGKILL") } catch {} }, 5000).unref()
}, timeout)

/** Before the hung run is ended: which processes are still there (the run's own tree, and those
 * that left it but run on in its temporary folder, as a daemon does), and what keeps each test
 * file's process alive. Without this a hang on the runner said only "16 of 17 finished". */
async function reportHang() {
  try {
    const procs = execFileSync("ps", ["-A", "-o", "pid=,ppid=,etime=,args="], { encoding: "utf8" })
      .split("\n").map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean)
      .map(([, pid, ppid, etime, args]) => ({ pid: +pid, ppid: +ppid, etime, args }))
    // A test file's process is named by its file; node's own flags before it fill the line.
    const show = (args) => {
      const file = args.match(/(\S+\.test\.cjs)\s*$/)?.[1]
      return file && args.includes(hangReport) ? `node (test file) ${path.basename(file)}` : args.replaceAll(tmp, "$TMP").slice(0, 240)
    }
    const kids = new Map()
    for (const p of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), p])
    const shown = new Set()
    const lines = []
    const walk = (pid, depth) => {
      for (const p of kids.get(pid) ?? []) {
        shown.add(p.pid)
        lines.push(`  ${"  ".repeat(depth)}${p.pid} (${p.etime}) ${show(p.args)}`)
        walk(p.pid, depth + 1)
      }
    }
    walk(child.pid, 0)
    const strays = procs.filter((p) => !shown.has(p.pid) && p.pid !== process.pid && p.pid !== child.pid && p.args.includes(tmp))
    console.error(`\nunit: hung after ${timeout / 1000} s; still running under the test run:`)
    console.error(lines.join("\n") || "  (nothing)")
    if (strays.length) {
      console.error("unit: and outside it, in its temporary folder (left behind by a test):")
      // With what each of them runs: a command there that never ends is what its caller waits for,
      // and its own words need not name the folder.
      lines.length = 0
      for (const p of strays) if (!shown.has(p.pid)) {
        shown.add(p.pid)
        lines.push(`  ${p.pid} (${p.etime}) ${show(p.args)}`)
        walk(p.pid, 1)
      }
      console.error(lines.join("\n"))
    }
    // The test files' own processes (those that loaded hang-report) say what keeps them alive.
    for (const p of procs) if (shown.has(p.pid) && p.args.includes(hangReport) && p.args.includes(".test.cjs")) {
      try { process.kill(p.pid, "SIGURG") } catch {}
    }
    await new Promise((r) => setTimeout(r, 1500))
    const reports = fs.readdirSync(hangDir).map((f) => fs.readFileSync(path.join(hangDir, f), "utf8").replaceAll(tmp, "$TMP"))
    if (reports.length) console.error(`unit: what keeps each test file's process alive:\n${reports.join("")}`)
  } catch (e) {
    console.error(`unit: could not report the hang: ${e?.message ?? e}`)
  }
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { try { process.kill(-child.pid, sig) } catch {}; fs.rmSync(tmp, { recursive: true, force: true }); process.exit(130) })

child.on("exit", (code) => {
  clearTimeout(watchdog)
  const byName = new Map()
  let ended = false
  try {
    for (const l of fs.readFileSync(ledgerFile, "utf8").split("\n")) {
      if (!l) continue
      const n = JSON.parse(l)
      if (n.ended) ended = true
      else byName.set(path.basename(n.file), n)
    }
  } catch {}
  fs.rmSync(tmp, { recursive: true, force: true })

  const problems = []
  let tests = 0
  for (const file of files) {
    const name = path.basename(file)
    const n = byName.get(name)
    const announced = n ? n.announced - 1 : 0 // the file itself is one of them
    const finished = n ? n.finished - (n.fileFinished ? 1 : 0) : 0
    if (!n) problems.push(`${name}: ${ended ? "nothing was reported for it" : "it had not started or not finished"}`)
    else if (!n.fileFinished) problems.push(`${name}: it did not finish (${finished} of ${announced} tests had)`)
    else if (announced < 1) problems.push(`${name}: its process ended before it said what it ran`)
    else if (finished < announced) problems.push(`${name}: ${announced} tests announced, ${finished} finished`)
    else tests += finished
  }
  if (timedOut) problems.unshift(`no end after ${timeout / 1000} s (UNIT_TIMEOUT_S): a test left a handle open or hung, and the run was stopped`)
  else if (!ended) problems.unshift("the run ended without the ledger reporter finishing, so no file can be vouched for")

  if (problems.length) {
    console.error(`\nunit: results are missing, so this run cannot count as passing even if the tests above passed:`)
    for (const p of problems) console.error(`  ✖ ${p}`)
    process.exit(1)
  }
  if (code !== 0) process.exit(code ?? 1)
  console.log(`\nunit: all ${files.length} files reported, ${tests} tests, none missing`)
  process.exit(0)
})
