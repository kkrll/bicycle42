// The harness of the controller's tests with an agent on another computer (controller-ssh*.test.ts).
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { timing } from "../src/main/acp"
import { sshTiming } from "../src/main/ssh"
import { testShell, type TestShell } from "./stubs/host"
import { fakeHost, until, type FakeHost } from "./ssh-fixture"

timing.retryMin = 50
timing.retryMax = 200
sshTiming.retryMin = 100
sshTiming.retryMax = 300

export const SITE = "http://site.test"

/** Whether this computer lets a test give the "other computer" a mount of its own (unshare). */
export function canBind() {
  try {
    execFileSync("unshare", ["-rm", "true"], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

export function boot(opts: { bind?: { there: string; here: string } } = {}) {
  const h: FakeHost = fakeHost()
  if (opts.bind) process.env.B42_FAKE_SSH_BIND = `${opts.bind.there}=${opts.bind.here}`
  const repo = opts.bind?.there ?? path.join(h.home, "repo")
  fs.mkdirSync(repo, { recursive: true })
  const state = path.join(h.root, "fake-agent.json")
  const command = `"${process.execPath}" "${path.join(__dirname, "acp-agent.cjs")}" "${state}"`
  const quiet = { log: console.log, warn: console.warn, error: console.error }
  if (!process.env.V) console.log = console.warn = console.error = () => {}
  const opened: unknown[][] = []
  const shells: TestShell[] = []
  const shell = () => {
    const s = testShell(h.data, { openZed: async (...args) => void opened.push(args) })
    shells.push(s)
    return s
  }
  let current = shell()
  const cmd = (name: string, ...args: unknown[]) => current.core.invoke(name, args)
  const snap = () => current.core.snapshot()
  const notes = () => snap().review.notes.map((n) => `${n.n}:${n.status}`).join(" ")
  let k = 0
  const note = (text: string) => {
    const id = `n${++k}`
    current.page.message({ type: "note", note: { id, text, url: `${SITE}/`, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }, targets: [], area: null, strokes: [], bounds: { x: 1, y: 2, w: 3, h: 4 } } })
    return id
  }
  return {
    h,
    opened,
    repo,
    cmd,
    snap,
    notes,
    note,
    shell: () => current,
    /** The app quits and starts again (on the same data folder). */
    async restart() {
      await current.core.dispose()
      current = shell()
    },
    /** The app's ssh connections running "there": the helper attached to, one per host. */
    attached: () => {
      const dir = path.join(h.root, "sessions")
      return (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => {
        try {
          return fs.readFileSync(path.join(dir, f), "utf8").includes(" attach")
        } catch {
          return false
        }
      }).length
    },
    /** `page: false`: no page is open (the site is to be started). */
    async ready(o: { page?: false } = {}) {
      await cmd("connectSsh", "dev-box")
      await cmd("connectAgent", { id: "custom", command, host: "dev-box" })
      if (o.page !== false) current.page.load(`${SITE}/`)
      await cmd("setDirectory", repo)
      await until(() => !!snap().session)
    },
    async close() {
      for (const s of shells) await s.core.dispose()
      Object.assign(console, quiet)
      delete process.env.B42_FAKE_SSH_BIND
      await h.end()
    },
  }
}
