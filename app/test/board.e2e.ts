// End-to-end check of the board (src/main/board.ts, src/renderer/board.tsx) in real Electron,
// headless: the built app, the fake ACP agent, and a small site of its own with a dark scheme and
// a second page. It opens the board of the page four ways and checks that the panes are live
// pages at their widths and colour schemes, in the page's session, that scrolling and following a
// link in one moves the others, that a pane's head makes it the page under review, and that the
// panes' pages are gone once the board closes. With BOARD_SHOTS=<folder> it leaves pictures of
// the window there (the window and the views over it, put together).
//
//   node scripts/build.mjs --tests
//   node_modules/.bin/electron --ozone-platform=headless --disable-gpu dist/test/board.e2e.cjs
//
// Exits 0 when every check passes.
import { app, BrowserWindow, WebContentsView, type NativeImage } from "electron"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import type { AppState } from "../src/shared/types"
import type { PageView } from "../src/main/page"
import type { Transport } from "../src/main/acp"
import { playedAgent } from "./played-agent"

const results: boolean[] = []
const check = (name: string, ok: boolean, detail = "") => {
  results.push(ok)
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until<T>(fn: () => T | Promise<T>, ms = 8000): Promise<T> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const v = await fn()
    if (v) return v
    await sleep(50)
  }
  return fn()
}

const PAGE = (title: string, other: string) => `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width">
<title>${title}</title>
<style>
  :root { color-scheme: light dark; font: 16px/1.5 system-ui, sans-serif }
  body { margin: 0; background: #f6f1e7; color: #1d1b16 }
  header { padding: 32px 24px; background: #2f5d3a; color: #fff }
  h1 { margin: 0; font-size: clamp(28px, 6vw, 56px) }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 16px; padding: 24px }
  .card { height: 180px; border-radius: 12px; background: #fff; box-shadow: 0 1px 3px #0002; padding: 16px }
  a { color: inherit }
  @media (prefers-color-scheme: dark) {
    body { background: #101310; color: #e8efe6 }
    header { background: #b6e3a8; color: #0e1a0b }
    .card { background: #1b221b; box-shadow: none }
  }
</style>
<header><h1>${title}</h1><p><a id=next href="${other}">Go to ${other}</a></p></header>
<div class=grid>${Array.from({ length: 24 }, (_, i) => `<div class=card>Card ${i + 1}</div>`).join("")}</div>`

function serveSite(): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    const at = new URL(req.url ?? "/", "http://x").pathname
    if (at === "/favicon.ico") return void res.writeHead(404).end()
    res.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" }).end(at === "/two" ? PAGE("Second page", "/") : PAGE("Tandem workshop", "/two"))
  })
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)))
}

type Hook = { window(): BrowserWindow | undefined; page(): PageView | undefined; snapshot(): AppState }

/** The window as it shows: its own picture, with each visible view's drawn over it where it is. */
async function windowPicture(win: BrowserWindow): Promise<Buffer> {
  const own = await win.webContents.capturePage()
  const views = win.contentView.children.filter((v): v is WebContentsView => v instanceof WebContentsView && v.getVisible())
  const layers: Array<{ url: string; x: number; y: number; w: number; h: number }> = []
  for (const v of views) {
    const b = v.getBounds()
    const img: NativeImage = await v.webContents.capturePage()
    layers.push({ url: img.toDataURL(), x: b.x, y: b.y, w: b.width, h: b.height })
  }
  const size = win.getContentBounds()
  const paint = new BrowserWindow({ show: false, width: size.width, height: size.height, webPreferences: { offscreen: true } })
  await paint.loadURL("about:blank")
  const png = (await paint.webContents.executeJavaScript(`(async () => {
    const c = document.createElement("canvas"); c.width = ${size.width}; c.height = ${size.height}
    const g = c.getContext("2d")
    const draw = (l) => new Promise((ok) => { const i = new Image(); i.onload = () => { g.drawImage(i, l.x, l.y, l.w, l.h); ok() }; i.src = l.url })
    await draw({ url: ${JSON.stringify(own.toDataURL())}, x: 0, y: 0, w: ${size.width}, h: ${size.height} })
    for (const l of ${JSON.stringify(layers)}) await draw(l)
    return c.toDataURL("image/png")
  })()`)) as string
  paint.destroy()
  return Buffer.from(png.replace(/^data:image\/png;base64,/, ""), "base64")
}

async function main() {
  const site = await serveSite()
  const origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`
  const pageUrl = `${origin}/`
  const agent = playedAgent()
  agent.fa.models = [{ value: "anthropic/sonnet", name: "Sonnet" }]
  ;(globalThis as { __b42Agent?: (command: string[]) => Transport }).__b42Agent = () => agent.fa.connect()
  const siteDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-board-site-")))
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "bicycle42-board-e2e-"))
  fs.writeFileSync(
    path.join(profile, "settings.json"),
    JSON.stringify({ version: 1, lastUrl: pageUrl, sites: { [origin]: { directory: siteDir } }, server: { agent: "custom", command: ["fake-agent"] }, defaultModel: { providerID: "anthropic", id: "anthropic/sonnet" } }),
  )
  process.env.BICYCLE42_DATA = profile
  process.env.BICYCLE42_TEST = "1"
  const shots = process.env.BOARD_SHOTS
  require(path.join(__dirname, "..", "main.cjs"))

  const hook = (await until(() => (globalThis as { __b42Test?: Hook }).__b42Test))!
  const state = () => hook.snapshot()
  const win = (await until(() => hook.window()))!
  const page = (await until(() => hook.page()))!
  const ui = (code: string) => win.webContents.executeJavaScript(code)
  // A hidden headless window draws no frame unless a picture of it is asked for: the board's
  // places are said on a frame.
  const closed = () => win.isDestroyed()
  void (async () => {
    while (!closed()) {
      await win.webContents.capturePage().catch(() => undefined)
      await sleep(40)
    }
  })()
  await until(() => state().session && state().page.url === pageUrl && !state().page.loading, 15000)
  check("the app is up on the site", state().page.url === pageUrl, JSON.stringify([state().connection.status, state().page.url]))
  await until(() => page.view.getVisible() && page.view.getBounds().width > 100)
  win.setSize(1441, 900)
  await sleep(300)

  // ── the board, four ways ──────────────────────────────────────────────────────────────────────
  const before = win.contentView.children.length
  await ui(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "B", code: "KeyB", ctrlKey: ${process.platform !== "darwin"}, metaKey: ${process.platform === "darwin"}, shiftKey: true, bubbles: true, cancelable: true }))`)
  await until(() => state().board?.panes.length === 4)
  const panes = () => win.contentView.children.filter((v): v is WebContentsView => v instanceof WebContentsView && v !== page.view)
  check("mod+shift+B opens the board: four panes, four views of their own", state().board?.panes.length === 4 && win.contentView.children.length === before + 4, `${before} → ${win.contentView.children.length}`)
  await until(() => panes().every((v) => v.getVisible() && v.getBounds().width > 50), 8000)
  check("the page under review is hidden meanwhile, the panes are where the window put them", !page.view.getVisible() && panes().every((v) => v.getVisible()), JSON.stringify(panes().map((v) => v.getBounds())))
  win.setSize(1440, 900)
  await until(() => state().board?.panes.every((p) => !p.loading), 10000)
  await sleep(400)
  const look = (v: WebContentsView) =>
    v.webContents.executeJavaScript(`({ w: innerWidth, dark: matchMedia("(prefers-color-scheme: dark)").matches, bg: getComputedStyle(document.body).backgroundColor, url: location.href })`) as Promise<{ w: number; dark: boolean; bg: string; url: string }>
  const looks = await Promise.all(panes().map(look))
  const want = state().board!.panes
  check(
    "each pane is laid out at its width and in its colour scheme",
    looks.every((l, i) => l.w === want[i]!.width && l.dark === (want[i]!.theme === "dark")),
    JSON.stringify(looks.map((l) => [l.w, l.dark, l.bg])),
  )
  check("…and draws the page's dark colours in a dark pane", looks[2]?.bg === "rgb(16, 19, 16)" && looks[0]?.bg === "rgb(246, 241, 231)", `${looks[0]?.bg} / ${looks[2]?.bg}`)
  check("the panes are in the page's session", panes().every((v) => v.webContents.session === page.view.webContents.session))
  if (shots) fs.writeFileSync(path.join(shots, "board-live.png"), await windowPicture(win))

  // ── together ─────────────────────────────────────────────────────────────────────────────────
  const fraction = (v: WebContentsView) => v.webContents.executeJavaScript(`scrollY / Math.max(1, document.documentElement.scrollHeight - innerHeight)`) as Promise<number>
  await panes()[1]!.webContents.executeJavaScript(`scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * 0.6)`)
  const synced = await until(async () => {
    const f = await Promise.all(panes().map(fraction))
    return f.every((x) => Math.abs(x - 0.6) < 0.03) ? f : undefined
  }, 4000)
  check("scrolled in one pane, the others go to the same share of their page", !!synced, JSON.stringify(synced ?? (await Promise.all(panes().map(fraction)))))
  if (shots) fs.writeFileSync(path.join(shots, "board-scrolled.png"), await windowPicture(win))
  await panes()[0]!.webContents.executeJavaScript(`document.getElementById("next").click()`)
  const followed = await until(() => state().board?.panes.every((p) => p.url === `${origin}/two` && !p.loading), 8000)
  check("a link followed in one pane takes the others there", !!followed, JSON.stringify(state().board?.panes.map((p) => p.url)))

  // ── a pane's head makes it the page ──────────────────────────────────────────────────────────
  const boardViews = panes().map((v) => v.webContents)
  await ui(`document.querySelectorAll(".board-head")[2].click()`)
  await until(() => !state().board)
  await until(() => state().page.url === `${origin}/two` && !state().page.loading, 8000)
  check("the third pane's head: the board closes and the page is that pane's, as a phone's", !state().board && state().page.url === `${origin}/two` && state().page.device === "phone", JSON.stringify([state().page.url, state().page.device]))
  await sleep(300)
  check("the board's pages are ended and their views gone from the window", boardViews.every((w) => w.isDestroyed()) && win.contentView.children.length === before, `${win.contentView.children.length}`)
  check("the page under review is shown again", (await until(() => page.view.getVisible(), 3000)) === true)

  // Esc closes a board as it was, the page untouched.
  await ui(`window.b42.invoke("openBoard")`)
  await until(() => state().board?.panes.length === 4)
  await ui(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))`)
  check("Esc closes it", (await until(() => !state().board, 3000)) === true && state().page.url === `${origin}/two`)

  site.close()
  const failed = results.filter((ok) => !ok).length
  console.log(failed ? `\n${failed} of ${results.length} checks FAILED` : `\nall ${results.length} checks passed`)
  app.exit(failed ? 1 : 0)
}

main().catch((err) => {
  console.error(err)
  app.exit(1)
})
