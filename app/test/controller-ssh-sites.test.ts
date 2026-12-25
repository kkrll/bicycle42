// The controller with an ACP agent on another computer over ssh (as controller-ssh.test.ts): the
// computers and their connections, the sites there opened here, Code Mode, Zed, and rounds of variants.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import http from "node:http"
import type net from "node:net"
import path from "node:path"
import { test } from "node:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { sleep, until } from "./ssh-fixture"
import { SITE, boot } from "./controller-ssh-harness"

test("Connect pressed for the computer of the agent in use while it can't be reached: its connection is tried again, the agent and its note go on", async () => {
  const t = boot()
  try {
    await t.ready()
    t.note("SLOW 1500 then done")
    await until(() => t.notes() === "1:working")
    t.h.drop()
    await until(() => t.snap().connection.status === "offline")
    t.h.up()
    const there = (await t.cmd("connectSsh", "dev-box")) as { host: string; agents: unknown[] }
    assert.equal(there.host, "dev-box")
    assert.ok(there.agents.length)
    await until(() => t.snap().connection.status === "online")
    await until(() => t.notes() === "1:done")
  } finally {
    await t.close()
  }
})

test("a computer connected to only to list its agents is let go when the connect screen closes; the one the agent in use is on is kept", async () => {
  const t = boot()
  try {
    await t.ready()
    await until(() => t.attached() === 1)
    await t.cmd("connectSsh", "k@dev-box")
    await until(() => t.attached() === 2)
    await t.cmd("leaveSsh")
    await until(() => t.attached() === 1)
    t.note("still here")
    await until(() => t.notes() === "1:done")
  } finally {
    await t.close()
  }
})

test("the site the agent starts there opens here on 127.0.0.1; after a restart the same port there is forwarded to the same one here before the page opens; when that can't be, it is said and this computer's own site never shows", async () => {
  // The other computer is this one: its site's port is taken here too, so it opens at another.
  const site = http.createServer((_, res) => res.end("from there"))
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r))
  const port = (site.address() as net.AddressInfo).port
  process.env.B42_FAKE_SITE = `http://localhost:${port}/`
  const t = boot()
  let mine: http.Server | undefined
  try {
    await t.ready({ page: false })
    await t.cmd("startSite")
    const loads = () => t.shell().page.calls.filter(([k]) => k === "load").map(([, v]) => String(v))
    await until(() => loads().some((u) => /^http:\/\/127\.0\.0\.1:\d+\/$/.test(u)))
    const opened = loads().find((u) => /^http:\/\/127\.0\.0\.1:\d+\/$/.test(u))!
    const local = Number(new URL(opened).port)
    assert.notEqual(local, port)
    assert.equal(await (await fetch(opened)).text(), "from there")
    // Quit and start again: the page waits for the forward, then opens the same address.
    await t.restart()
    assert.equal(loads()[0], "", "nothing opened before the forward is there")
    await until(() => loads().includes(opened))
    assert.equal(await (await fetch(opened)).text(), "from there")
    // Again, with that port taken here meanwhile by a site of this computer's.
    await t.shell().core.dispose()
    await until(() => fetch(opened).then(() => false, () => true))
    mine = http.createServer((_, res) => res.end("this computer's own"))
    await new Promise<void>((r) => mine!.listen(local, "127.0.0.1", r))
    await t.restart()
    await until(() => /can't be opened here/.test(t.snap().page.error ?? ""))
    assert.match(t.snap().page.error ?? "", /dev-box.*taken on this computer/)
    assert.equal(t.snap().page.url, opened)
    assert.ok(!loads().includes(opened), "this computer's site at that address never opened")
  } finally {
    delete process.env.B42_FAKE_SITE
    mine?.close()
    site.close()
    await t.close()
  }
})

test("an address the agent there says its site is at that is not on that computer is offered, never opened by itself; Open it here opens it", async () => {
  // A name that resolves to 127.0.0.1 on this computer: it would load this computer's own site.
  process.env.B42_FAKE_SITE = "http://localtest.me:3000/"
  const t = boot()
  try {
    await t.ready({ page: false })
    await t.cmd("startSite")
    await until(() => !!t.snap().page.elsewhere)
    const loads = () => t.shell().page.calls.filter(([k]) => k === "load").map(([, v]) => String(v))
    assert.deepEqual(t.snap().page.elsewhere, { url: "http://localtest.me:3000/", computer: "dev-box" })
    assert.equal(t.snap().page.url, "")
    assert.ok(!loads().some((u) => u.includes("localtest.me")), "not opened by itself")
    assert.ok(!loads().some((u) => u.includes("127.0.0.1")), "nothing forwarded for it")
    await t.cmd("navigate", "http://localtest.me:3000/")
    assert.equal(loads().at(-1), "http://localtest.me:3000/")
    assert.equal(t.snap().page.elsewhere, undefined)
  } finally {
    delete process.env.B42_FAKE_SITE
    await t.close()
  }
})

test("each computer's sites are in a session of their own: the page moves to another computer's before anything of it loads, and back to this computer's (the one sites were always in)", async () => {
  const t = boot()
  try {
    const page = () => t.shell().page
    assert.equal(page().partition, "persist:review", "this computer's, before any agent")
    await t.ready()
    const box = page().partition
    assert.match(box, /^persist:review-[0-9a-f]{16}$/)
    // Moved before the address of the agent's computer loads (the test's page load comes after).
    const calls = page().calls.map(([k, v]) => `${k} ${String(v)}`)
    assert.ok(calls.indexOf(`partition ${box}`) >= 0 && calls.indexOf(`partition ${box}`) < calls.lastIndexOf(`load ${SITE}/`), calls.join(", "))
    // Started again: the page is made in that computer's session from the first, and not moved.
    await t.restart()
    assert.equal(page().partition, box)
    await until(() => t.snap().connection.status === "online")
    assert.ok(!page().calls.some(([k]) => k === "partition"), "not moved")
    // The same computer by another name is another session (the host as typed).
    await t.cmd("connectSsh", "k@dev-box")
    await t.cmd("connectAgent", { id: "custom", command: `"${process.execPath}" "${path.join(__dirname, "acp-agent.cjs")}" "${path.join(t.h.root, "fake-agent.json")}"`, host: "k@dev-box" })
    await until(() => page().partition !== box)
    assert.match(page().partition, /^persist:review-[0-9a-f]{16}$/)
    // No agent: this computer's again.
    await t.cmd("disconnect")
    assert.equal(page().partition, "persist:review")
  } finally {
    await t.close()
  }
})

test("the agent's own loopback however it is written (IPv4-mapped IPv6) is that computer's: forwarded from there, never this computer's", async () => {
  const site = http.createServer((_, res) => res.end("from there"))
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r))
  const port = (site.address() as net.AddressInfo).port
  process.env.B42_FAKE_SITE = `http://[::ffff:127.0.0.1]:${port}/`
  const t = boot()
  try {
    await t.ready({ page: false })
    await t.cmd("startSite")
    const loads = () => t.shell().page.calls.filter(([k]) => k === "load").map(([, v]) => String(v))
    await until(() => loads().some((u) => /^http:\/\/127\.0\.0\.1:\d+\/$/.test(u)))
    const opened = loads().find((u) => /^http:\/\/127\.0\.0\.1:\d+\/$/.test(u))!
    assert.notEqual(Number(new URL(opened).port), port)
    assert.equal(await (await fetch(opened)).text(), "from there")
    assert.ok(!loads().some((u) => u.includes("::ffff")), "the address as said never opened")
  } finally {
    delete process.env.B42_FAKE_SITE
    site.close()
    await t.close()
  }
})

test("Open in Zed resolves a file on the selected SSH computer and invokes the local launcher", async () => {
  const t = boot()
  try {
    // The project is a folder inside a git repo (a monorepo's package), made so before it opens:
    // changing the folder mid-test left the new folder's start in flight when the test ended,
    // and the file never exited on GitHub's runner.
    const top = path.dirname(t.repo)
    execFileSync("git", ["init", "-q", top])
    await t.ready()
    const file = path.join(t.repo, "Offer.tsx")
    fs.writeFileSync(file, "export function Offer() {}")
    await t.cmd("openInZed")
    await t.cmd("openInZed", { file: "Offer.tsx", line: 1, column: 8 })
    assert.deepEqual(t.opened, [[t.repo, "dev-box", undefined, undefined, undefined], [t.repo, "dev-box", fs.realpathSync(file), 1, 8]])
    await assert.rejects(t.cmd("openInZed", { file: "../elsewhere" }), /outside/)
    assert.equal(await t.cmd("openInZed", { sources: [{ file: "generated.css" }] }), false)
    assert.equal(t.opened.length, 2)
    assert.equal(await t.cmd("openInZed", { sources: [{ file: "missing" }, { file: "Offer.tsx", line: 8 }] }), true)
    assert.equal(t.opened.at(-1)?.[3], 8)
    // Paths from the repo's top are read from there, and must still land in the project.
    await t.cmd("openInZed", { file: `${path.basename(t.repo)}/Offer.tsx`, repo: true })
    assert.equal(t.opened.at(-1)?.[2], fs.realpathSync(file))
    fs.writeFileSync(path.join(top, "Offer.tsx"), "")
    await assert.rejects(t.cmd("openInZed", { file: "Offer.tsx", repo: true }), /outside/)
  } finally {
    await t.close()
  }
})

test("the agent there is given Code Mode, which works the page open here; it goes when the app quits", async () => {
  const t = boot()
  const client = new Client({ name: "agent", version: "1" })
  try {
    await t.ready()
    const file = path.join(t.h.root, "mcp.json")
    t.note(`MCP ${file} please`)
    await until(() => fs.existsSync(file) && fs.readFileSync(file, "utf8") !== "")
    const [server] = JSON.parse(fs.readFileSync(file, "utf8")) as { name: string; command: string; args: string[] }[]
    assert.equal(server!.name, "bicycle42")
    await client.connect(new StdioClientTransport({ command: server!.command, args: server!.args }))
    const res = await client.callTool({ name: "execute", arguments: { code: "await b42.variants.undo(); return 'ok'" } })
    assert.deepEqual(res.content, [{ type: "text", text: '"ok"' }])
    assert.deepEqual(t.shell().page.calls.filter((c) => c[0] === "variant").map((c) => (c[1] as { op: string }).op), ["undo"])
    await t.shell().core.dispose()
    await until(() => !fs.existsSync(server!.args[2]!))
  } finally {
    await client.close().catch(() => undefined)
    await t.close()
  }
})

test("a /variants note over ssh is timed by this computer's clock, its check through the relay with it", async () => {
  const t = boot()
  const client = new Client({ name: "agent", version: "1" })
  try {
    await t.ready()
    const page = t.shell().page
    const url = t.snap().page.url
    const keys = ["0", "1", "2", "3", "4", "5"]
    let groups: unknown[] = []
    page.look = () => ({ place: url, hidden: false, groups })
    page.answer = ({ op, key }) => (op === "list" ? keys.map((k) => ({ group: "cta", key: k, removed: false })) : op === "inspect" ? { group: "cta", key, rendered: true } : { group: "cta", comparing: true })
    const file = path.join(t.h.root, "mcp.json")
    page.message({ type: "note", note: { id: "v1", text: `MCP ${file} please`, template: "variants", url, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }, targets: [], area: null, strokes: [], bounds: null } })
    await until(() => fs.existsSync(file) && fs.readFileSync(file, "utf8") !== "")
    const [server] = JSON.parse(fs.readFileSync(file, "utf8")) as { command: string; args: string[] }[]
    await client.connect(new StdioClientTransport({ command: server!.command, args: server!.args }))
    const res = await client.callTool({ name: "execute", arguments: { code: 'await b42.variants.compare(true); for (const v of await b42.variants.list()) await b42.variants.inspect(v.key); return "ok"' } })
    assert.deepEqual(res.content, [{ type: "text", text: '"ok"' }])
    groups = [{ id: "cta", round: "v1", options: keys.map((key) => ({ key, filled: true, shown: true, seen: true })) }]
    const out = path.join(t.h.data, "variant-timings.jsonl")
    await until(() => fs.existsSync(out))
    const line = JSON.parse(fs.readFileSync(out, "utf8"))
    assert.deepEqual([line.agent, line.outcome, line.variants], ["ssh", "done", 5])
    assert.ok(line.sent >= 0 && line.validated > line.sent && line.firstVisible > 0, JSON.stringify(line))
  } finally {
    await client.close().catch(() => undefined)
    await t.close()
  }
})

test("a /keep takes the place of a round under way on another computer; with the link down it waits, and goes once the round has ended there", async () => {
  const t = boot()
  const send = (id: string, text: string, template: string, supersedesVariant?: string) =>
    t.shell().page.message({ type: "note", note: { id, text, template, ...(supersedesVariant ? { supersedesVariant } : {}), url: `${SITE}/`, viewport: { w: 800, h: 600, dpr: 1, scrollX: 0, scrollY: 0 }, targets: [], area: null, strokes: [], bounds: null } })
  try {
    await t.ready()
    const file = path.join(t.repo, "page.txt")
    fs.writeFileSync(file, "one")
    send("v1", "HANG", "variants")
    await until(() => t.notes() === "1:working")
    send("k1", `EDIT ${file} one two`, "keep", "v1")
    await until(() => t.notes() === "1:failed 2:done")
    assert.equal(fs.readFileSync(file, "utf8"), "two")

    send("v2", "HANG", "variant-round")
    await until(() => t.notes() === "1:failed 2:done 3:working")
    t.h.drop()
    await until(() => t.snap().connection.status === "offline")
    send("k2", `EDIT ${file} two three`, "keep", "v2")
    await sleep(500)
    assert.equal(t.notes(), "1:failed 2:done 3:working 4:queued")
    assert.equal(fs.readFileSync(file, "utf8"), "two")
    t.h.up()
    await t.cmd("reconnect")
    await until(() => t.notes() === "1:failed 2:done 3:failed 4:done")
    assert.equal(fs.readFileSync(file, "utf8"), "three")
  } finally {
    await t.close()
  }
})
