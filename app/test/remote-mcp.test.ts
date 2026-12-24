// Code Mode for an agent on another computer (src/main/remote-mcp.ts, src/helper/mcp.ts), over the
// fake ssh: the MCP server the agent starts there reaches the sandbox and the page here, each
// project its own; and a connection that drops, a relay that dies and a call that ran out of time
// never run a script twice.
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { test } from "node:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { remoteVariantBridge } from "../src/main/remote-mcp"
import { connectSsh, sshTiming } from "../src/main/ssh"
import type { VariantCommand } from "../src/main/code-mode"
import { fakeHost, sleep, until } from "./ssh-fixture"

sshTiming.retryMin = 100
sshTiming.retryMax = 300

async function setup(run: (directory: string, command: VariantCommand) => Promise<unknown>) {
  const h = fakeHost()
  const machine = await connectSsh({ host: "dev-box", dataDir: h.data })
  const bridge = remoteVariantBridge(machine, run)
  const clients: Client[] = []
  return {
    h,
    machine,
    bridge,
    /** What the agent there does with the server it is given. */
    async agent(directory: string, env: Record<string, string> = {}) {
      const [server] = await bridge.forProject(directory)
      assert.ok(server)
      const client = new Client({ name: "agent", version: "1" })
      clients.push(client)
      await client.connect(new StdioClientTransport({ command: server.command, args: server.args, env: { HOME: h.home, ...env } }))
      return { client, server, run: (code: string) => client.callTool({ name: "execute", arguments: { code } }) }
    },
    async close() {
      for (const c of clients) await c.close().catch(() => undefined)
      bridge.close()
      await machine.close()
      await h.end()
    },
  }
}
const textOf = (r: unknown) => (r as { content: { text: string }[] }).content[0]!.text

test("an agent there runs a script here, against its own project only; two at once keep apart; closing leaves nothing", async () => {
  const calls: unknown[] = []
  const t = await setup(async (directory, command) => {
    calls.push([directory, command.op, command.key])
    if (command.op === "show") throw new Error("No such option")
    return command.op === "list" ? [{ key: directory, label: "é日本" }] : true
  })
  try {
    const [a, b] = await Promise.all([t.agent("/a"), t.agent("/b")])
    assert.deepEqual((await a.client.listTools()).tools.map((x) => x.name), ["execute"])
    assert.deepEqual(await t.bridge.forProject("/a"), [a.server])
    const code = "const [v] = await b42.variants.list(); await b42.variants.star(v.key); return v"
    const [ra, rb] = await Promise.all([a.run(code), b.run(code)])
    assert.deepEqual([JSON.parse(textOf(ra)), JSON.parse(textOf(rb))], [{ key: "/a", label: "é日本" }, { key: "/b", label: "é日本" }])
    assert.deepEqual([...calls].sort(), [["/a", "list", undefined], ["/a", "star", "/a"], ["/b", "list", undefined], ["/b", "star", "/b"]])
    assert.notEqual(a.server.args[3], b.server.args[3])
    const changed = await a.run(`
      await b42.knobs.set("glow", false, "mesh")
      await b42.states.show("1", "feed")
      return await b42.canvas.styles("color")
    `)
    assert.equal(textOf(changed), "true")
    assert.deepEqual(calls.slice(-3), [["/a", "knobs.set", "glow"], ["/a", "states.show", "1"], ["/a", "canvas.styles", "color"]])
    const preview = await b.run('await b42.canvas.set("padding", "16px"); await b42.canvas.diff(); return await b42.canvas.reset()')
    assert.equal(textOf(preview), "true")
    assert.deepEqual(calls.slice(-3), [["/b", "canvas.set", "padding"], ["/b", "canvas.diff", undefined], ["/b", "canvas.reset", undefined]])
    const responsive = await a.run(`
      await b42.tokens.list()
      await b42.motion.list()
      try {
        await b42.viewport.set(390, 844)
        return await b42.audit.run("page")
      } finally { await b42.viewport.reset() }
    `)
    assert.equal(textOf(responsive), "true")
    assert.deepEqual(calls.slice(-5), [
      ["/a", "tokens.list", undefined], ["/a", "motion.list", undefined], ["/a", "viewport.set", "390"],
      ["/a", "audit.run", "page"], ["/a", "viewport.reset", undefined],
    ])
    const failed = await a.run("await b42.variants.show('9')")
    assert.equal(failed.isError, true)
    assert.match(textOf(failed), /No such option/)
    const socket = a.server.args[2]!
    assert.equal(path.dirname(socket), path.join(t.h.home, ".bicycle42"))
    assert.equal(fs.statSync(socket).mode & 0o077, 0)
    t.bridge.close()
    await until(() => !fs.existsSync(socket))
    await assert.rejects(a.run("return 1"))
    assert.deepEqual(await t.bridge.forProject("/a"), [])
  } finally {
    await t.close()
  }
})

test("the connection drops while a script runs, and again before one is asked for: each runs once and is answered once back", async () => {
  let calls = 0
  let release!: () => void
  const held = new Promise<void>((r) => (release = r))
  const t = await setup(async () => {
    if (++calls === 1) await held
    return calls
  })
  try {
    const a = await t.agent("/a")
    const during = a.run("return await b42.variants.undo()")
    await until(() => calls === 1)
    t.h.drop()
    await until(() => t.machine.reach().status === "down")
    release()
    const away = a.run("return await b42.variants.undo()")
    await sleep(300)
    assert.equal(calls, 1, "asked while away: not here yet")
    t.h.up()
    assert.equal(textOf(await during), "1")
    assert.equal(textOf(await away), "2")
    t.h.drop()
    await until(() => t.machine.reach().status === "down")
    t.h.up()
    await until(() => t.machine.reach().status === "up")
    assert.equal(textOf(await a.run("return 'still here'")), '"still here"')
    assert.equal(calls, 2)
  } finally {
    await t.close()
  }
})

test("a call that ran out of time while the app was away fails, and does not run once it is back", async () => {
  let calls = 0
  const t = await setup(async () => ++calls)
  try {
    const a = await t.agent("/a", { B42_MCP_ANSWER_MS: "6000" })
    t.h.drop()
    await until(() => t.machine.reach().status === "down")
    await assert.rejects(a.run("return await b42.variants.undo()"), /can't be reached now/)
    t.h.up()
    await until(() => t.machine.reach().status === "up")
    assert.equal(textOf(await a.run("return 'next'")), '"next"')
    await sleep(500)
    assert.equal(calls, 0)
  } finally {
    await t.close()
  }
})

test("the relay is lost while a script runs: the call fails, is not run again, and the next conversation gets a new one", async () => {
  let calls = 0
  const t = await setup(async () => (++calls === 1 ? new Promise(() => {}) : calls))
  try {
    const a = await t.agent("/a")
    const lost = assert.rejects(a.run("return await b42.variants.undo()"), /closed/i)
    await until(() => calls === 1)
    const socket = a.server.args[2]!
    process.kill(Number(/mcp-(\d+)$/.exec(socket)![1]), "SIGKILL")
    await lost
    await until(async () => (await t.bridge.forProject("/a"))[0]?.args[2] !== socket)
    assert.equal(calls, 1)
    assert.equal(fs.existsSync(socket), false, "its socket is cleared away")
    assert.equal(textOf(await (await t.agent("/a")).run("return await b42.variants.undo()")), "2")
  } finally {
    await t.close()
  }
})
