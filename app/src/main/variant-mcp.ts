// Separate stdio process launched by the agent, or by the app for one on another computer
// (remote-mcp.ts). Only individual variant commands
// cross into Electron, over one connection. The script and its QuickJS runtime stay in this process.
import net from "node:net"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod"
import { lineReader } from "../shared/wire"
import { CODE_MODE_HELP, executeCode, type VariantCommand } from "./code-mode"

/** How long the app has for one command, in ms. */
const ANSWER_MS = 5000

type Connection = { socket: net.Socket; used: boolean; answer?(line: string): void; lost?(err: Error): void }
/** The way to the app, kept from one command to the next. The app ends it once it is idle. */
let open: Connection | undefined

function connect() {
  const socket = net.createConnection(process.argv[2]!)
  const me: Connection = { socket, used: false }
  const gone = (err: Error) => {
    if (open === me) open = undefined
    socket.destroy()
    me.lost?.(err)
  }
  const ended = () => gone(new Error("Bicycle42 disconnected"))
  const lines = lineReader({ max: Infinity, line: (text) => me.answer?.(text), tooLong: () => undefined })
  socket.on("data", (chunk: Buffer) => lines.push(chunk))
  socket.on("error", gone)
  socket.on("end", ended)
  socket.on("close", ended)
  return (open = me)
}

/** Sends one command and waits for its answer: only one is under way at a time (`invoke`). */
async function ask(line: string, signal: AbortSignal): Promise<string> {
  // Given up by the agent, or its script has ended: nothing more of it reaches the page, neither
  // from the queue nor sent again (below).
  signal.throwIfAborted()
  const me = open ?? connect()
  const { socket } = me
  let timer: NodeJS.Timeout | undefined
  let late = false
  try {
    const answer = await new Promise<string>((resolve, reject) => {
      me.answer = resolve
      me.lost = reject
      timer = setTimeout(() => {
        late = true
        // Not used again: its answer may still come, and would pass for the next command's.
        socket.destroy(new Error("Bicycle42 did not respond"))
      }, ANSWER_MS)
      // The connection holds this process up only while an answer is waited for.
      socket.ref()
      socket.write(line)
    })
    me.used = true
    return answer
  } catch (err) {
    // The app ends a connection only when nothing is under way on it, or when it closes for good
    // (then there is nothing to connect to). So on one that has worked, the command crossed with
    // that end and was not carried out: it is sent again, on a new one.
    if (late || !me.used) throw err
  } finally {
    clearTimeout(timer)
    me.answer = me.lost = undefined
    socket.unref()
  }
  return ask(line, signal)
}

let queue: Promise<unknown> = Promise.resolve()
/** One at a time, in order, also those of two scripts at once. */
function invoke(command: VariantCommand, signal: AbortSignal) {
  const answered = queue.then(async () => {
    const { result, error } = JSON.parse(await ask(JSON.stringify({ ...command, keep: true }) + "\n", signal)) as { result?: unknown; error?: string }
    if (error) throw new Error(error)
    return result
  })
  queue = answered.catch(() => undefined)
  return answered
}

const server = new McpServer({ name: "bicycle42", version: "1.0.0" })
server.registerTool("execute", {
  description: CODE_MODE_HELP,
  inputSchema: { code: z.string().max(64 * 1024) },
}, async ({ code }, { signal }) => {
  // A script that fails or runs out of time may leave a command in the queue, behind another
  // script's: it goes with the script.
  const ended = new AbortController()
  const runSignal = AbortSignal.any([signal, ended.signal])
  try {
    const result = await executeCode(code, (command) => invoke(command, runSignal))
    return { content: [{ type: "text", text: JSON.stringify(result ?? null) }] }
  } catch (error) {
    return { isError: true, content: [{ type: "text", text: String(error) }] }
  } finally {
    ended.abort()
  }
})
void server.connect(new StdioServerTransport())
