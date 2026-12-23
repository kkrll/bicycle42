// A local ACP agent can start a stdio server per conversation. Give the
// servers for one project a private unix socket and close it with the agent.
import fs from "node:fs"
import net from "node:net"
import path from "node:path"
import type { VariantCommand } from "./code-mode"

const operations = new Set(["groups", "list", "inspect", "show", "star", "remove", "restore", "undo", "compare"])

function readCommand(line: string): VariantCommand {
  const { op, group, key, value } = JSON.parse(line)
  if (!operations.has(op) || (group !== undefined && typeof group !== "string") ||
      (key !== undefined && typeof key !== "string") || (value !== undefined && typeof value !== "boolean"))
    throw new Error("Invalid variant command")
  return { op, group, key, value }
}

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
      socket.setTimeout(5000, () => socket.destroy())
      socket.setEncoding("utf8")
      let data = ""
      function receive(chunk: string) {
        data += chunk
        if (data.length > 4096) return socket.destroy()
        if (!data.includes("\n")) return
        socket.off("data", receive)
        void Promise.resolve().then(() => run(cwd, readCommand(data))).then(
          result => socket.end(JSON.stringify({ result })),
          error => socket.end(JSON.stringify({ error: String(error) })),
        )
      }
      socket.on("data", receive)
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
