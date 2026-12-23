// Code Mode for an agent on another computer. The agent there starts a stdio MCP server as one
// here does, but that is only a pipe (src/helper/mcp.ts): through a relay the helper keeps, each
// of its connections reaches an MCP server of its own on this computer (variant-mcp.ts), where the
// script and its sandbox run. No port is opened on either computer, and nothing is signed in to.
//
// The relay is a process of the machine's (ssh.ts), so a connection that drops loses and repeats
// nothing: what the agent asked, and what was answered, goes on once it is back. When the relay
// itself is lost its connections end, and what was under way fails: it is never sent again.
import { randomUUID } from "node:crypto"
import { spawn, type ChildProcess } from "node:child_process"
import { lineReader } from "../shared/wire"
import type { RemoteMachine } from "./ssh"
import { variantBridge } from "./variant-bridge"

/** Each is a process on this computer, asked for by another one. */
const CONNECTIONS_MAX = 64
/** Exported so tests can shorten it. How long the relay may take to start, in ms, not counting
 *  the time its computer is out of reach. */
export const relayTiming = { start: 20_000 }

export function remoteVariantBridge(machine: Pick<RemoteMachine, "spawn" | "reach" | "helperCommand" | "where">, run: Parameters<typeof variantBridge>[0]) {
  const local = variantBridge(run)
  // A session only receives its own project's opaque handle. Never accept a
  // directory, process arguments or a guessable project index from the relay.
  const projects = new Map<string, { handle: string; args: string[] }>()
  let relay: { ready: Promise<string>; stop(why: string): void } | undefined
  let closed = false

  function start() {
    const [program, ...args] = machine.helperCommand("relay")
    const child = machine.spawn(program!, args)
    const connections = new Map<number, ChildProcess>()
    const say = (msg: unknown) => void child.stdin.write(`${JSON.stringify(msg)}\n`)
    let stopped = false
    let settle!: { resolve(address: string): void; reject(err: Error): void }
    const ready = new Promise<string>((resolve, reject) => (settle = { resolve, reject }))
    ready.catch(() => undefined)

    function open(id: number, project: string) {
      const args = [...projects.values()].find(p => p.handle === project)?.args
      if (connections.has(id)) return me.stop("The Code Mode relay reused a connection ID.")
      if (!args || connections.size >= CONNECTIONS_MAX) return say({ close: id })
      // The app's own Electron as Node: this computer may have no node of its own.
      const mcp = spawn(process.execPath, args, { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, stdio: ["pipe", "pipe", "ignore"], windowsHide: true })
      connections.set(id, mcp)
      const ended = () => {
        if (connections.get(id) !== mcp) return
        connections.delete(id)
        say({ close: id })
      }
      const lines = lineReader({ line: (line) => connections.get(id) === mcp && say({ id, line }), tooLong: () => mcp.kill() })
      mcp.stdout!.on("data", (d: Buffer) => lines.push(d))
      mcp.stdin!.on("error", () => undefined)
      mcp.on("error", ended)
      mcp.on("close", ended)
    }

    const me = {
      ready,
      stop(why: string) {
        if (stopped) return
        stopped = true
        clearInterval(timer)
        lines.stop()
        if (relay === me) relay = undefined
        settle.reject(new Error(why))
        const ending = [...connections.values()]
        connections.clear()
        for (const mcp of ending) mcp.kill()
        void child.kill()
      },
    }
    const lines = lineReader({
      line(text) {
        let msg: { ready?: string; open?: number; project?: string; id?: number; line?: string; close?: number }
        try {
          msg = JSON.parse(text)
        } catch {
          return me.stop(`The Code Mode relay on ${machine.where} said something that is not a message.`)
        }
        if (!msg || typeof msg !== "object") return me.stop("Invalid Code Mode relay message.")
        if (typeof msg.ready === "string") (clearInterval(timer), settle.resolve(msg.ready))
        else if (typeof msg.open === "number") open(msg.open, String(msg.project))
        else if (typeof msg.close === "number") {
          const mcp = connections.get(msg.close)
          connections.delete(msg.close)
          mcp?.kill()
        } else if (typeof msg.id === "number" && typeof msg.line === "string") connections.get(msg.id)?.stdin!.write(`${msg.line}\n`)
      },
      tooLong: () => me.stop(`The Code Mode relay on ${machine.where} sent too long a message.`),
    })
    let left = relayTiming.start
    const timer = setInterval(() => {
      if (machine.reach().status === "up" && (left -= 100) <= 0) me.stop(`The Code Mode relay on ${machine.where} did not start in time.`)
    }, 100)
    let said = ""
    child.stderr.on("data", (d: Buffer) => void (said = (said + d).slice(-500)))
    child.stdout.on("data", (d: Buffer) => lines.push(d))
    child.stdin.on("error", () => undefined)
    // Requests were lost, and which is not known: all that wait are failed.
    child.onGap?.(() => me.stop(`Some of what the agent asked on ${machine.where} was lost.`))
    void child.exited.then((e) => me.stop(`The Code Mode relay on ${machine.where} ended: ${e.error?.message ?? (said.trim() || e.signal || `exit ${e.code}`)}`))
    return me
  }

  return {
    async forProject(cwd: string) {
      const [server] = await local.forProject(cwd)
      if (!server || closed) return []
      let project = projects.get(cwd)
      if (!project) {
        project = { handle: randomUUID(), args: server.args }
        projects.set(cwd, project)
      }
      const address = await (relay ??= start()).ready
      const [command, ...args] = machine.helperCommand("mcp", address, project.handle)
      return [{ name: server.name, command: command!, args, env: [] }]
    },
    close() {
      closed = true
      relay?.stop("Code Mode was closed.")
      local.close()
    },
  }
}
