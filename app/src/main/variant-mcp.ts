// Separate stdio process launched by the agent, or by the app for one on another computer
// (remote-mcp.ts). Only individual variant commands
// cross into Electron. The script and its QuickJS runtime stay in this process.
import net from "node:net"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"
import { CODE_MODE_HELP, executeCode, type VariantCommand } from "./code-mode"

function invoke(command: VariantCommand) {
  return new Promise<unknown>((resolve, reject) => {
    const socket = net.createConnection(process.argv[2]!)
    socket.setTimeout(5000, () => socket.destroy(new Error("Bicycle42 did not respond")))
    socket.on("error", reject)
    socket.on("connect", () => socket.write(JSON.stringify(command) + "\n"))
    let data = ""
    socket.setEncoding("utf8")
    socket.on("data", chunk => data += chunk)
    socket.on("end", () => {
      try {
        const { result, error } = JSON.parse(data)
        if (error) reject(new Error(error))
        else resolve(result)
      } catch {
        reject(new Error("Bicycle42 disconnected"))
      }
    })
  })
}

const server = new McpServer({ name: "bicycle42", version: "1.0.0" })
server.registerTool("execute", {
  description: CODE_MODE_HELP,
  inputSchema: { code: z.string().max(64 * 1024) },
}, async ({ code }, { signal }) => {
  try {
    const result = await executeCode(code, (command) => {
      // Given up by the agent: nothing more of it reaches the page.
      signal.throwIfAborted()
      return invoke(command)
    })
    return { content: [{ type: "text", text: JSON.stringify(result ?? null) }] }
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: String(error) }] }
  }
})
void server.connect(new StdioServerTransport())
