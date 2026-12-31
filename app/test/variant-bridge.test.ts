import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { variantBridge } from "../src/main/variant-bridge"

test("the bundled MCP server runs a script against just its own project's variant commands", async () => {
  const calls: unknown[] = []
  const bridge = variantBridge(async (directory, command) => {
    calls.push([directory, command.op, command.key])
    if (command.op === "list") return [{ key: "1", starred: true }, { key: "2", starred: false }]
    if (command.op === "show") throw new Error("No such option")
    return true
  })
  const client = new Client({ name: "test", version: "1" })
  const [server] = await bridge.forProject("/design")
  assert.ok(server)
  try {
    assert.deepEqual(await bridge.forProject("/design"), [server])
    assert.notDeepEqual(await bridge.forProject("/another"), [server])
    await client.connect(new StdioClientTransport({ command: server.command, args: server.args }))
    assert.deepEqual((await client.listTools()).tools.map(t => t.name), ["execute"])
    const run = (code: string) => client.callTool({ name: "execute", arguments: { code } })
    const response = await run(`
      const options = await b42.variants.list()
      for (const option of options) if (!option.starred) await b42.variants.remove(option.key)
      return options.length
    `)
    assert.deepEqual(response.content, [{ type: "text", text: "2" }])
    assert.deepEqual(calls, [["/design", "list", undefined], ["/design", "remove", "2"]])
    const error = await run("return await b42.variants.show('99')")
    assert.equal(error.isError, true)
    assert.match(JSON.stringify(error.content), /No such option/)
  } finally {
    await client.close()
    bridge.close()
  }
  assert.equal(fs.existsSync(server.args[1]!), false)
})

/** Code Mode's server against an app played here. `hear` gets each command, with its connection. */
async function withApp(hear: (op: string, socket: net.Socket, connection: number) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "b42-app-"))
  let connections = 0
  const app = net.createServer((socket) => {
    const connection = ++connections
    let data = ""
    socket.on("error", () => undefined)
    socket.on("data", (chunk) => {
      const lines = (data += chunk).split("\n")
      data = lines.pop()!
      for (const line of lines) hear((JSON.parse(line) as { op: string }).op, socket, connection)
    })
  })
  const address = path.join(dir, "s")
  await new Promise<void>((r) => app.listen(address, r))
  const client = new Client({ name: "test", version: "1" })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, "../variant-mcp.cjs"), address] }))
  return {
    connections: () => connections,
    run: async (code: string) => (await client.callTool({ name: "execute", arguments: { code } }) as { content: { text: string }[] }).content[0]!.text,
    /** How long the server took to end once the agent had closed its stdin. */
    async close() {
      const from = performance.now()
      await client.close()
      app.close()
      fs.rmSync(dir, { recursive: true, force: true })
      return performance.now() - from
    },
  }
}
const say = (socket: net.Socket, result: unknown) => void socket.write(JSON.stringify({ result }) + "\n")

test("scripts share one connection, in order; one the app ended is replaced, and a command that crossed with its end is sent once more", async () => {
  const heard: string[] = []
  const t = await withApp((op, socket, connection) => {
    heard.push(`${connection} ${op}`)
    if (op === "undo" && connection === 1) return void socket.destroy()
    // (The first is answered last: the second must wait for it all the same.)
    setTimeout(() => say(socket, op), op === "groups" ? 50 : 0)
  })
  try {
    const code = "return await Promise.all([b42.variants.groups(), b42.variants.list()])"
    assert.deepEqual(await Promise.all([t.run(code), t.run(code)]), ['["groups","list"]', '["groups","list"]'])
    assert.equal(t.connections(), 1)
    heard.length = 0
    assert.equal(await t.run("return await b42.variants.undo()"), '"undo"')
    assert.deepEqual(heard, ["1 undo", "2 undo"])
    await t.run("await b42.variants.list()")
    assert.equal(t.connections(), 2)
  } finally {
    // The SDK ends one that does not leave by itself after 2 s.
    assert.ok((await t.close()) < 1_500, "an idle connection or a spare worker holds the server up")
  }
})

test("a command a script leaves behind when it fails is not sent: neither from behind another script's, nor again after the app ended the connection", async () => {
  const heard: string[] = []
  const held = new Map<string, (socket: net.Socket) => void>()
  /** The connection the next `op` comes in on; that one is not answered. */
  const hold = (op: string) => new Promise<net.Socket>((r) => held.set(op, r))
  const t = await withApp((op, socket) => {
    heard.push(op)
    const take = held.get(op)
    if (!take) return say(socket, op)
    held.delete(op)
    take(socket)
  })
  try {
    const groups = hold("groups")
    const a = t.run("return await b42.variants.groups()")
    const socket = await groups
    assert.match(await t.run('b42.variants.remove("2"); throw new Error("failed")'), /failed/)
    say(socket, "groups")
    assert.equal(await a, '"groups"')
    // Behind the removal in the queue: once it is answered, the removal has had its turn.
    assert.equal(await t.run("return await b42.variants.list()"), '"list"')
    assert.deepEqual(heard, ["groups", "list"])

    const undo = hold("undo")
    assert.match(await t.run('b42.variants.undo(); throw new Error("failed")'), /failed/)
    ;(await undo).destroy()
    assert.equal(await t.run("return await b42.variants.list()"), '"list"')
    assert.deepEqual(heard, ["groups", "list", "undo", "list"])
    assert.equal(t.connections(), 2)
  } finally {
    await t.close()
  }
})

test("what takes longer than the 5 s a command or an idle connection has", { concurrency: true }, async (t) => {
  await Promise.all([
    t.test("a late answer is not taken for the next command's, and the late command is not sent again", async () => {
      const heard: string[] = []
      const app = await withApp((op, socket) => {
        heard.push(op)
        setTimeout(() => say(socket, op), op === "undo" ? 5_300 : 500)
      })
      try {
        assert.equal(await app.run(`
          let error
          try { await b42.variants.undo() } catch (e) { error = e.message }
          return [error, await b42.variants.list()]`), '["Bicycle42 did not respond","list"]')
        assert.deepEqual(heard, ["undo", "list"])
      } finally {
        await app.close()
      }
    }),
    t.test("the bridge keeps a connection with a command under way, and ends an idle one", async () => {
      const bridge = variantBridge(async (_cwd, { op }) => {
        if (op === "undo") await new Promise((r) => setTimeout(r, 5_500))
        return op
      })
      try {
        const [server] = await bridge.forProject("/slow")
        const socket = net.connect(server!.args[1]!)
        let said = ""
        socket.on("data", (d) => (said += d))
        socket.write('{"op":"undo","keep":true}\n{"op":"nope","keep":true}\n{"op":"li')
        socket.write('st","keep":true}\n')
        await new Promise((r) => socket.on("close", r))
        assert.deepEqual(said.trim().split("\n").map((l) => JSON.parse(l)), [{ result: "undo" }, { error: "Error: There is no such command." }, { result: "list" }])
      } finally {
        bridge.close()
      }
    }),
  ])
})

test("a client that sends one line and reads to the end has its answer at once", async () => {
  const bridge = variantBridge(async (_cwd, { op }) => op)
  try {
    const [server] = await bridge.forProject("/one")
    const from = performance.now()
    let said = ""
    for await (const d of net.connect(server!.args[1]!).on("connect", function (this: net.Socket) { this.write('{"op":"list"}\n') })) said += d
    assert.deepEqual(JSON.parse(said), { result: "list" })
    assert.ok(performance.now() - from < 2_000)
  } finally {
    bridge.close()
  }
})
