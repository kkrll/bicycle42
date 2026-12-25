// What the tests of another computer share: a fake ssh (test/fake-ssh.ts) in a folder of its own,
// pointed at by B42_SSH, and a way to drop its connection and to end its helper.
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"

export type FakeHost = {
  root: string
  /** The other computer's HOME. */
  home: string
  /** The app's data folder. */
  data: string
  /** The connection drops: what runs "there" for it is hung up on, and nothing reaches it until `up`. */
  drop(): void
  up(): void
  /** Ends every helper running there, with what it runs. */
  end(): Promise<void>
}

/** `under`: the folder its own is made in (a long one gives the other computer a long home). */
export function fakeHost(o: { under?: string } = {}): FakeHost {
  if (o.under) fs.mkdirSync(o.under, { recursive: true })
  const root = fs.mkdtempSync(path.join(o.under ?? os.tmpdir(), "b42-ssh-"))
  const home = path.join(root, "home")
  const data = path.join(root, "data")
  fs.mkdirSync(home, { recursive: true })
  fs.mkdirSync(data, { recursive: true })
  const bin = path.join(root, "bin", "ssh")
  fs.mkdirSync(path.dirname(bin))
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${path.join(__dirname, "fake-ssh.cjs")}" "$@"\n`, { mode: 0o755 })
  process.env.B42_SSH = bin
  process.env.B42_FAKE_SSH_ROOT = root
  return {
    root,
    home,
    data,
    drop() {
      fs.writeFileSync(path.join(root, "down"), "")
      fs.rmSync(path.join(root, "master"), { force: true })
      const sessions = path.join(root, "sessions")
      for (const pid of fs.existsSync(sessions) ? fs.readdirSync(sessions) : []) {
        try {
          process.kill(Number(pid), "SIGTERM")
        } catch {}
      }
    },
    up() {
      fs.rmSync(path.join(root, "down"), { force: true })
    },
    async end() {
      const dir = path.join(home, ".bicycle42")
      for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : [])
        if (f.endsWith(".sock"))
          await new Promise<void>((resolve) => {
            const s = net.connect(path.join(dir, f))
            const t = setTimeout(() => (s.destroy(), resolve()), 2000)
            s.on("connect", () => s.write(`${JSON.stringify({ id: 1, method: "shutdown" })}\n`))
            s.on("data", () => (clearTimeout(t), s.destroy(), setTimeout(resolve, 400)))
            s.on("error", () => (clearTimeout(t), resolve()))
          })
      for (const f of fs.existsSync(path.join(root, "forwards")) ? fs.readdirSync(path.join(root, "forwards")) : []) {
        try {
          process.kill(Number(fs.readFileSync(path.join(root, "forwards", f), "utf8")))
        } catch {}
      }
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    },
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
export async function until(what: () => boolean | Promise<boolean>, ms = 10_000) {
  const end = Date.now() + ms
  // A file it reads that is not there is "not yet": git replaces one by taking it away and
  // writing it again, and a look in between found nothing.
  const holds = async () => {
    try {
      return await what()
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err
      return false
    }
  }
  while (!(await holds())) {
    if (Date.now() > end) throw new Error("timed out")
    await sleep(20)
  }
}

/** What is waited for, or a failure that says what did not come: a wait with no end holds the whole run. */
export function within<T>(wait: Promise<T>, what: string, ms = 10_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} did not come in ${ms / 1000} s`)), ms)))
  return Promise.race([wait, late]).finally(() => clearTimeout(timer))
}

/** A program that answers each line of its stdin with "got <line>" and says "ready" first. */
export const ECHO = `process.stdout.write("ready\\n"); let b = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", (d) => { b += d; let i; while ((i = b.indexOf("\\n")) >= 0) { process.stdout.write("got " + b.slice(0, i) + "\\n"); b = b.slice(i + 1) } })`

export function reader(stream: NodeJS.ReadableStream) {
  let text = ""
  // Decoded as a stream: a character cut between two reads is read whole.
  stream.setEncoding("utf8")
  stream.on("data", (d: string) => void (text += d))
  return () => text
}

export const bundle = () => path.join(__dirname, "..", "helper.cjs")
export const helperDir = (h: { home: string }) => path.join(h.home, ".bicycle42")
/** Ends the helpers there (as fixture.end does), keeping their files. */
export async function endHelpers(h: { home: string }) {
  for (const f of fs.readdirSync(helperDir(h)))
    if (f.endsWith(".sock"))
      await new Promise<void>((resolve) => {
        const s = net.connect(path.join(helperDir(h), f))
        s.on("connect", () => s.write(`${JSON.stringify({ id: 1, method: "shutdown" })}\n`))
        s.on("data", () => (s.destroy(), setTimeout(resolve, 300)))
        s.on("error", () => resolve())
      })
}
