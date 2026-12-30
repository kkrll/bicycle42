// A local ACP agent can start a stdio server per conversation. Give the
// servers for one project a private unix socket and close it with the agent.
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import { lineReader } from "../shared/wire"
import { readCommand, type VariantCommand } from "./code-command"

/** Bytes of JSON one command may be. */
const COMMAND_MAX = 256 * 1024
/** How long a connection may be open with nothing asked, in ms. */
const IDLE_MS = 5000

export function variantBridge(run: (cwd: string, command: VariantCommand) => Promise<unknown>) {
  let folder: string | undefined
  const servers = new Map<string, { server: net.Server; ready: Promise<string> }>()
  const connections = new Set<net.Socket>()
  let closed = false

  function start(cwd: string) {
    // Short enough for macOS's 104-byte socket path limit. mkdtemp creates mode 0700.
    folder ??= fs.mkdtempSync("/tmp/b42-")
    const address = path.join(folder, String(servers.size))
    const server = net.createServer(socket => {
      connections.add(socket)
      socket.on("close", () => connections.delete(socket))
      socket.on("error", () => socket.destroy())
      // One command per line, carried out and answered in order, a line each. A command with
      // `keep` leaves the connection open for more; after one without it, it ends (a client that
      // reads to the end). It never ends with a command under way or unanswered, unless the bridge
      // is closed: a client whose command meets the end may send it again (variant-mcp.ts).
      socket.setTimeout(IDLE_MS, () => socket.destroy())
      const waiting: string[] = []
      let busy = false
      async function work() {
        if (busy) return
        busy = true
        socket.setTimeout(0)
        let keep = false
        for (let line; !socket.destroyed && (line = waiting.shift()) !== undefined;) {
          let reply: string
          try {
            keep = (JSON.parse(line) as { keep?: unknown } | null)?.keep === true
            reply = JSON.stringify({ result: await run(cwd, readCommand(line)) })
          } catch (error) {
            reply = JSON.stringify({ error: String(error) })
          }
          if (!socket.destroyed) socket.write(reply + "\n")
        }
        busy = false
        if (socket.destroyed) return
        if (keep) return void socket.setTimeout(IDLE_MS)
        lines.stop()
        socket.end()
      }
      const lines = lineReader({
        max: COMMAND_MAX,
        line: text => void waiting.push(text),
        tooLong: () => socket.destroy(),
      })
      socket.on("data", (chunk: Buffer) => {
        lines.push(chunk)
        if (waiting.length) void work()
      })
    })
    const ready = new Promise<string>((resolve, reject) => {
      server.on("error", reject)
      server.listen(address, () => resolve(address))
    })
    servers.set(cwd, { server, ready })
    return ready
  }

  return {
    async forProject(cwd: string) {
      if (closed) return []
      // External Node processes cannot read inside Electron's asar.
      const here = __dirname.replace(/app\.asar([/\\])/, "app.asar.unpacked$1")
      const script = path.join(here, path.basename(here) === "test" ? "../variant-mcp.cjs" : "variant-mcp.cjs")
      const socket = await (servers.get(cwd)?.ready ?? start(cwd))
      return [{ name: "bicycle42", command: "node", args: [script, socket], env: [] }]
    },
    close() {
      closed = true
      for (const socket of connections) socket.destroy()
      for (const { server } of servers.values()) server.close()
      servers.clear()
      if (folder) fs.rmSync(folder, { force: true, recursive: true })
      folder = undefined
    },
  }
}
