import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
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
