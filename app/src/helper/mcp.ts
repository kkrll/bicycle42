// Code Mode for an agent on another computer (the app's end: src/main/remote-mcp.ts). The MCP
// server and the script's sandbox run beside the app; here is only the way to them, two modes of
// the helper's file:
//
//   relay                    started by the app through the helper, which keeps it, and every byte
//                            to and from it once and in order, while the app is away. Listens on
//                            ~/.bicycle42/mcp-<pid>, a unix socket of this user's only
//   mcp <socket> <project>   the stdio MCP server the agent starts for a conversation: joins its
//                            stdio to that socket. Never sends anything twice
//
// Between the relay and the app, one JSON message per line:
//   relay → app   {ready: socket}, {open: id, project}, {id, line}, {close: id}
//   app → relay   {id, line}, {close: id}
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { lineReader } from "../shared/wire"

/** The longest message taken from an agent: its script is 64 KB at most, before JSON's escapes. */
const MESSAGE_MAX = 1024 * 1024
/** An unanswered call fails after this long: a script's own limit is 60 s, so by then the app is
 *  out of reach, and an agent that works on meanwhile must not wait until it is back. */
const ANSWER_MS = Number(process.env.B42_MCP_ANSWER_MS) || 90_000

export function relay(dir: string) {
  const address = path.join(dir, `mcp-${process.pid}`)
  // Sockets of relays that were killed outright.
  for (const name of fs.readdirSync(dir)) {
    const pid = Number(/^mcp-(\d+)$/.exec(name)?.[1])
    if (!pid || !fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false })?.isSocket()) continue
    try {
      if (pid !== process.pid) process.kill(pid, 0)
      else fs.rmSync(address, { force: true })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ESRCH") fs.rmSync(path.join(dir, name), { force: true })
    }
  }
  const say = (msg: unknown) => void process.stdout.write(`${JSON.stringify(msg)}\n`)
  const leave = () => {
    fs.rmSync(address, { force: true })
    process.exit(0)
  }
  const sockets = new Map<number, net.Socket>()
  let last = 0
  const server = net.createServer((sock) => {
    const id = ++last
    let opened = false
    const lines = lineReader({
      max: MESSAGE_MAX,
      line(line) {
        if (opened) return say({ id, line })
        opened = true
        sockets.set(id, sock)
        say({ open: id, project: line })
      },
      tooLong: () => sock.destroy(),
    })
    sock.on("data", (d: Buffer) => lines.push(d))
    sock.on("error", () => sock.destroy())
    sock.on("close", () => {
      if (sockets.delete(id)) say({ close: id })
    })
  })
  server.on("error", (err) => {
    process.stderr.write(`${err}\n`)
    process.exit(1)
  })
  process.umask(0o077)
  server.listen(address, () => say({ ready: address }))
  const lines = lineReader({
    line(text) {
      const msg = JSON.parse(text) as { id?: number; line?: string; close?: number }
      if (msg.close !== undefined) {
        const sock = sockets.get(msg.close)
        sockets.delete(msg.close)
        sock?.end()
      } else sockets.get(msg.id!)?.write(`${msg.line}\n`)
    },
    tooLong: leave,
  })
  process.stdin.on("data", (d: Buffer) => lines.push(d))
  process.stdin.on("end", leave)
  process.on("SIGTERM", leave)
}

export function connect(address: string, project: string) {
  const sock = net.connect(address)
  const quit = (why: string) => {
    process.stderr.write(`${why}\n`)
    process.exit(1)
  }
  /** Requests on their way, by id. One that ran out of time is gone from here, and so its answer,
   *  if one still comes, is let go. */
  const waiting = new Map<string | number, NodeJS.Timeout>()
  const ask = lineReader({
    max: MESSAGE_MAX,
    line(line) {
      sock.write(`${line}\n`)
      let msg: { id?: string | number; method?: string; params?: { requestId?: string | number } }
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (msg?.method === "notifications/cancelled" && msg.params?.requestId !== undefined) {
        clearTimeout(waiting.get(msg.params.requestId))
        waiting.delete(msg.params.requestId)
      }
      if (msg?.id === undefined || !msg.method) return
      const { id, method } = msg
      waiting.set(id, setTimeout(() => {
        waiting.delete(id)
        // Still on its way, when the app is away: cancelled, so it does not run once it is back.
        if (method === "tools/call") sock.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: id, reason: "timed out" } })}\n`)
        const message = "Bicycle42 can't be reached now. The script may have run, or run in part: look at the state of the page before running it again."
        process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32001, message } })}\n`)
      }, ANSWER_MS))
    },
    tooLong: () => quit("The message is too long."),
  })
  const answer = lineReader({
    line(line) {
      const msg = JSON.parse(line) as { id?: string | number; method?: string }
      if (msg.id !== undefined && !msg.method) {
        const timer = waiting.get(msg.id)
        if (!timer) return
        clearTimeout(timer)
        waiting.delete(msg.id)
      }
      process.stdout.write(`${line}\n`)
    },
    tooLong: () => quit("The answer is too long."),
  })
  sock.write(`${project}\n`)
  sock.on("data", (d: Buffer) => answer.push(d))
  sock.on("error", (err) => quit(`Bicycle42 is not connected: ${err.message}`))
  sock.on("close", () => quit("Bicycle42 disconnected."))
  process.stdin.on("data", (d: Buffer) => ask.push(d))
  process.stdin.on("end", () => process.exit(0))
  process.stdout.on("error", () => process.exit(0))
}
