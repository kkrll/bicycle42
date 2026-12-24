// The times of a /variants note against a real page: Vite's dev server and its hot reload, the
// overlay hiding and comparing the variants, and Code Mode's own server running the check. The
// agent is played: its edits are written to the page's source here.
//   electron --ozone-platform=headless --disable-gpu dist/test/variant-timing.e2e.cjs
import { app, BrowserWindow } from "electron"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { spawn } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { heavyLock } from "../scripts/heavy-lock.mjs"
import { createPage } from "../src/main/page"
import { variantBridge } from "../src/main/variant-bridge"
import { createVariantTimings, TIMINGS_FILE, type NoteNow, type VariantTiming } from "../src/main/variant-timing"

const root = path.join(__dirname, "../..")
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "b42-timing-e2e-"))
app.setPath("userData", path.join(dir, "data"))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(what: () => unknown, ms = 15_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await what()) return true
  return false
}
let failed = 0
const check = (name: string, ok: unknown, info?: unknown) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || info === undefined ? "" : `  ${JSON.stringify(info)}`}`)
  if (!ok) failed++
}

const site = path.join(dir, "site")
/** The page's source with this many new variants, taken in by hot reload. */
const write = (id: string, count: number, round = "") => {
  const options = Array.from({ length: count + 1 }, (_, n) => `<button data-b42-variant="${n}" data-b42-label="v${n}">Option ${n}</button>`).join("")
  const file = path.join(site, "main.js")
  fs.writeFileSync(`${file}.tmp`, `document.querySelector("#app").innerHTML = ${JSON.stringify(count ? `<div data-b42-variants="${id}"${round ? ` data-b42-round="${round}"` : ""}>${options}</div>` : "<button>Option 0</button>")}\nimport.meta.hot.accept()\n`)
  fs.renameSync(`${file}.tmp`, file)
}

async function main() {
  await heavyLock("variant timing e2e")
  fs.mkdirSync(site, { recursive: true })
  const html = `<!doctype html><title>t</title><div id="app"></div><script type="module" src="/main.js"></script>`
  fs.writeFileSync(path.join(site, "index.html"), html)
  write("", 0)
  const vite = spawn(process.execPath, [path.join(root, "node_modules/vite/bin/vite.js"), site, "--host", "127.0.0.1", "--port", "0", "--configLoader", "native"], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", NO_COLOR: "1", FORCE_COLOR: "0" },
  })
  app.on("quit", () => vite.kill())
  let said = ""
  vite.stdout.on("data", (d) => (said += d))
  vite.stderr.on("data", (d) => (said += d))
  const address = () => /http:\/\/127\.0\.0\.1:\d+\//.exec(said)?.[0]
  if (!(await until(address))) throw new Error(`Vite did not start: ${said}`)
  const url = address()!

  const win = new BrowserWindow({ width: 1000, height: 800 }) // (shown: a hidden window's page is not visible)
  let note: NoteNow = { status: "waiting", asking: false, online: true }
  let ready = 0
  const log = (level: string, msg: string, data?: unknown) => console.log(`  [log ${level}] ${msg}`, data ?? "")
  const page = await createPage(win, {
    preload: path.join(__dirname, "../page-preload.cjs"),
    partition: "timing-e2e",
    onMessage(msg) {
      if (msg.type !== "ready") return
      ready++
      page.send({ type: "state", enabled: true, draft: null, pins: [], templates: [] })
      timings.document("site", page.state().url)
    },
    onChange: () => undefined,
    onShortcut: () => undefined,
    log,
  })
  const timings = createVariantTimings({ dir, log, look: () => page.variantsSeen!(), note: () => note })
  const bridge = variantBridge(async (_cwd, command) => {
    const result = await page.variantCommand!(command)
    timings.command("site", command.op, result)
    return result
  })
  const [mcp] = await bridge.forProject("/site")
  const client = new Client({ name: "timing", version: "1" })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: mcp!.args, env: { ELECTRON_RUN_AS_NODE: "1" } }))
  const execute = (code: string) => client.callTool({ name: "execute", arguments: { code } })
  page.setBounds({ x: 0, y: 0, width: 1000, height: 700 })
  win.setSize(1001, 800)
  page.load(url)
  const js = (code: string) => page.view.webContents.executeJavaScript(code).catch(() => undefined)
  check("the page is up, with Vite's hot reload", (await until(() => js("!!document.querySelector('#app button')"))) && (await until(() => page.state().hmr)))

  const started = (id: string) => {
    note = { status: "waiting", asking: false, online: true }
    timings.submitted(id, { site: "site", url, agent: "local", lane: "main", hmr: page.state().hmr })
    timings.sending(id)
  }
  const lines = (): VariantTiming[] => (fs.existsSync(path.join(dir, TIMINGS_FILE)) ? fs.readFileSync(path.join(dir, TIMINGS_FILE), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [])
  const CHECK = `await b42.variants.compare(true, "ID")
    const all = await b42.variants.list("ID")
    for (const o of all) await b42.variants.inspect(o.key, "ID")
    return all.length`

  // One by one, by hot reload.
  await js("window.kept = true")
  started("one")
  await sleep(400)
  write("cta", 1)
  await until(() => js("document.querySelectorAll('[data-b42-variant]').length === 2"))
  await sleep(500)
  // In the page, and hidden by the overlay until it is compared or chosen.
  await execute(`await b42.variants.compare(true, "cta")`)
  await sleep(500)
  write("cta", 5)
  await until(() => js("document.querySelectorAll('[data-b42-variant]').length === 6"))
  await sleep(300)
  const answer = await execute(CHECK.replaceAll("ID", "cta"))
  check("the check ran", !answer.isError, answer.content)
  note.status = "done"
  await until(() => lines().length === 1)
  const [one] = lines()
  check("hot reload: no document was loaded", one?.reloads === 0 && (await js("window.kept")) === true, one)
  check("a variant the overlay hid is not visible until it is compared", (one?.firstVisible ?? 0) >= 850, one)
  check("in order: the first, all five, the check, the end", one && one.firstVisible! < one.allAvailable! && one.allAvailable! < one.validated! && one.validated! <= one.done!, one)
  check("nothing is flagged", one?.variants === 5 && one.flags.length === 0, one)

  // All at once, by a reload of the whole page.
  started("two")
  await sleep(200)
  const before = ready
  write("cta", 5, "two") // (the name of the last one: told apart by the mark)
  fs.writeFileSync(path.join(site, "index.html"), `${html}<p>More</p>`) // (Vite reloads the page for this)
  await until(() => ready > before && js("document.querySelectorAll('[data-b42-round=two] > *').length === 6"))
  await sleep(300)
  await execute(CHECK.replaceAll("ID", "cta"))
  note.status = "done"
  await until(() => lines().length === 2)
  const two = lines()[1]
  check("a full reload: counted, and all is still dated", two && two.reloads >= 1 && two.firstVisible! > 0 && two.allAvailable! > 0 && two.validated! >= two.allAvailable!, two)
  check("nothing of the page is in the file", !/127\.0|cta|two|Option|v\d"/.test(fs.readFileSync(path.join(dir, TIMINGS_FILE), "utf8")))

  // Restore a requested round as after a reload. No Code Mode call opens the first preview.
  const previous = ready
  await js(`sessionStorage.setItem("b42-variant-rounds", JSON.stringify([{ note: "three", group: "", state: "waiting" }])); location.reload()`)
  check("the overlay restored the session", await until(() => ready > previous))
  started("three")
  write("offer", 1, "three")
  check("the first option appears in place before validation", await until(() => js(
    `document.querySelectorAll('[data-b42-round="three"] > [data-b42-variant]').length === 2 &&
     document.querySelector('[data-b42-round="three"] > [data-b42-variant="1"]').checkVisibility() &&
     !document.querySelector('[data-b42-round="three"] > [data-b42-variant="0"]').checkVisibility()`
  )))
  await sleep(400)
  await execute('await b42.variants.star("1", true, "offer")')
  write("offer", 5, "three")
  await until(() => js("document.querySelectorAll('[data-b42-round=three] > *').length === 6"))
  await sleep(300)
  const options = await page.variantCommand!({ op: "list", group: "offer" }) as { key: string; starred: boolean }[]
  check("the first star survived the second save", options.some(o => o.key === "1" && o.starred))
  await execute('for (const v of await b42.variants.list("offer")) await b42.variants.inspect(v.key, "offer")')
  check("the final check leaves the selected option alone", await js(`document.querySelector('[data-b42-variant="1"]').checkVisibility() && !document.documentElement.hasAttribute("data-b42-comparing")`))
  note.status = "done"
  await until(() => lines().length === 3)
  const three = lines()[2]
  check("the first option was timed and hidden options were not counted as validated", three && three.firstVisible! < three.allAvailable! && three.validated === undefined && !three.flags.length, three)

  await client.close()
  bridge.close()
  await timings.dispose()
  vite.kill()
}

void app.whenReady().then(main).catch((err) => (console.error(err), failed++)).finally(() => {
  fs.rmSync(dir, { recursive: true, force: true })
  console.log(failed ? `${failed} failed` : "all passed")
  app.exit(failed ? 1 : 0)
})
