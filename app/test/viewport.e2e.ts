// A page laid out at a size of its own (Page.setViewport in src/main/page.ts) in real Electron,
// headless: the width a media query, the document and a resize handler see once `setViewport`
// has resolved; the page as it was after; what ends it (a new document, another path, another
// device); and that it works while the page is hidden.
//
//   node scripts/build.mjs --tests
//   node_modules/.bin/electron --ozone-platform=headless --disable-gpu dist/test/viewport.e2e.cjs
//
// Exits 0 when every check passes.
import { app, BrowserWindow } from "electron"
import http from "node:http"
import path from "node:path"
import { createPage, pageTiming } from "../src/main/page"
import { PHONE, type PageSize } from "../src/shared/types"
import { heavyLock } from "../scripts/heavy-lock.mjs"

const results: boolean[] = []
const check = (name: string, ok: boolean, detail: unknown = "") => {
  results.push(ok)
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : `  (${typeof detail === "string" ? detail : JSON.stringify(detail)})`}`)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until<T>(fn: () => T | Promise<T>, ms = 5000): Promise<T> {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(30)) {
    const v = await fn()
    if (v) return v
  }
  return fn()
}
const fails = (p: Promise<unknown>) => p.then(() => "", (e: Error) => e.message)

const PAGE = `<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>v</title>
<style>body { margin: 0 } #wide { width: 700px; height: 20px } #tall { height: 3000px }</style><div id="wide"></div><div id="tall"></div>
<script>window.heard = []; addEventListener("resize", () => heard.push(innerWidth))</script>`

async function main() {
  await heavyLock("viewport e2e")
  const server = http.createServer((_req, res) => void res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(PAGE))
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  const win = new BrowserWindow({ width: 1200, height: 800, show: false })
  const page = await createPage(win, {
    preload: path.join(__dirname, "../page-preload.cjs"),
    partition: "viewport-e2e",
    onMessage: () => {},
    onChange: () => {},
    onShortcut: () => {},
    log: (level, msg, data) => level !== "info" && console.log(`  [${level}] ${msg}`, data ?? ""),
  })
  const js = (code: string) => page.view.webContents.executeJavaScript(code)
  // (In a window never shown, a view's renderer may never hear of its new size.)
  win.showInactive()
  let nudge = 0
  const relay = () => win.setSize(1200 + (++nudge % 2), 800)
  const pane = { x: 10, y: 20, width: 1000, height: 700 }
  page.setBounds(pane)
  relay()
  check("with no page, a size is refused", /No page is ready/.test(await fails(page.setViewport({ width: 390, height: 844 }))))
  const open = async (at: string) => {
    page.load(base + at)
    await until(() => page.state().url === base + at && !page.state().loading && js("document.readyState === 'complete' && location.pathname === " + JSON.stringify(at)).catch(() => false))
  }
  await open("/a")
  const usual = await until(async () => ((await page.viewport()).width === 1000 ? page.viewport() : undefined))
  check("the page is as large as its pane", usual?.width === 1000 && usual.height === 700, usual)

  const seen = () => js(`({ w: innerWidth, h: innerHeight, css: document.documentElement.clientWidth, over: document.documentElement.scrollWidth, heard: heard.at(-1) })`)
  for (const [width, height] of [[320, 640], [1440, 900], [3840, 2160], [240, 3840]] as const) {
    const t0 = Date.now()
    const got = await page.setViewport({ width, height })
    const s = await seen()
    const box = page.view.getBounds()
    check(`${width} × ${height}: laid out so, and the page has heard, once set has resolved`, got.width === width && got.height === height && s.w === width && s.h === height && s.heard === width, { got, s, ms: Date.now() - t0 })
    if (width <= 600) check("…its whole width is the page's, and what is wider overflows", s.css === width && s.over === 700, s)
    check("…drawn whole in its pane", box.x >= pane.x && box.y >= pane.y && box.x + box.width <= pane.x + pane.width && box.y + box.height <= pane.y + pane.height, box)
  }
  const back = async (what: string, size: PageSize) => {
    relay()
    const got = await until(async () => {
      const v = await page.viewport().catch(() => undefined)
      return v?.width === size.width && v.height === size.height ? v : undefined
    })
    check(what, !!got && !page.state().viewport, { now: got ?? (await page.viewport().catch(String)), box: page.view.getBounds() })
  }
  await page.setViewport({ width: 390, height: 844 })
  const reset = await page.setViewport(null)
  check("reset resolves with the page at its pane's size", reset.width === 1000 && reset.height === 700, reset)
  await back("reset: the page as it was, in all of its pane", { width: 1000, height: 700 })
  check("reset again changes nothing", (await page.setViewport(null)).width === 1000)

  // ── hidden (the board over it, a dialog) ──
  page.setBounds(null)
  const t0 = Date.now()
  const hidden = await page.setViewport({ width: 390, height: 844 }).catch(String)
  check("a hidden page takes a size too", typeof hidden !== "string" && hidden.width === 390, { hidden, ms: Date.now() - t0 })
  check("…and stays hidden", !page.view.getVisible())
  page.setBounds(pane)
  check("shown again, it still has it", (await page.viewport()).width === 390 && page.view.getBounds().width < 400, page.view.getBounds())

  // ── what ends it ──
  await js("history.replaceState(null, '', '/a?q=1#x')")
  await sleep(100)
  check("a query or a hash is the same page: it stays", page.state().viewport?.width === 390)
  await js("history.pushState(null, '', '/b')")
  await until(() => !page.state().viewport)
  await back("another path within the page ends it", { width: 1000, height: 700 })
  await page.setViewport({ width: 390, height: 844 })
  await open("/c")
  await back("a new document ends it", { width: 1000, height: 700 })
  await page.setViewport({ width: 390, height: 844 })
  page.setDevice("phone", PHONE)
  relay()
  await until(async () => (await page.viewport()).width === PHONE.width)
  check("the reviewer's Phone ends it", !page.state().viewport && (await page.viewport()).width === PHONE.width, await page.viewport())
  page.setDevice("desktop", PHONE)

  // ── at least so wide, in a narrower pane (beside a flow's map) ──
  await open("/a")
  const half = { ...pane, width: 560 }
  page.setBounds(half)
  page.setRoom(1120)
  await back("a page given room is laid out at that width in a narrower pane", { width: 1120, height: 1400 })
  check("…and fills the pane", page.view.getBounds().width === 560 && page.view.getBounds().height === 700, page.view.getBounds())
  await open("/b")
  await back("…the next document too", { width: 1120, height: 1400 })
  await page.setViewport({ width: 390, height: 844 })
  const roomy = await page.setViewport(null)
  check("…and after a check's size", roomy.width === 1120, roomy)
  page.setDevice("phone", PHONE)
  relay()
  await until(async () => (await page.viewport()).width === PHONE.width)
  check("…but a phone's page is the phone's", (await page.viewport()).width === PHONE.width)
  page.setDevice("desktop", PHONE)
  await back("…and a desktop's again has its room", { width: 1120, height: 1400 })
  page.setBounds({ ...pane, width: 1200 })
  await back("in a pane that is wide enough it is the pane's size", { width: 1200, height: 700 })
  page.setBounds(half)
  page.setRoom(0)
  await back("without it the page is as narrow as its pane", { width: 560, height: 700 })
  page.setBounds(pane)

  // ── two at once, and a page that goes meanwhile ──
  const [one, two] = await Promise.all([fails(page.setViewport({ width: 390, height: 844 })), page.setViewport({ width: 768, height: 1024 })])
  check("of two sizes at once the later stands, and the earlier says so", /changed again/.test(one) && two.width === 768, { one, two })
  const going = fails(page.setViewport({ width: 390, height: 844 }))
  page.setPartition("viewport-e2e-2")
  check("a page put in another session meanwhile: refused, nothing left of it", /elsewhere|No page/.test(await going) && !page.state().viewport, await going)

  // ── a page that never takes it is put back ──
  await open("/d")
  pageTiming.viewportWait = -1
  const real = page.view.webContents.enableDeviceEmulation
  page.view.webContents.enableDeviceEmulation = () => {}
  check("a size not taken in time is given up, the page as it was", /did not take that size/.test(await fails(page.setViewport({ width: 2000, height: 444 }))) && !page.state().viewport)
  page.view.webContents.enableDeviceEmulation = real

  page.dispose()
  server.close()
  const bad = results.filter((ok) => !ok).length
  console.log(bad ? `${bad} of ${results.length} checks failed` : `all ${results.length} checks passed`)
  app.exit(bad ? 1 : 0)
}
app.whenReady().then(main).catch((err) => {
  console.error(err)
  app.exit(1)
})
