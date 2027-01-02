// The page walker (src/main/flow-walk.ts) in real Electron, headless: a page of a site is brought
// to a step of a flow by its labels, and what must not be pressed is not.
//
//   node scripts/build.mjs --tests
//   node_modules/.bin/electron --ozone-platform=headless --disable-gpu dist/test/flow-walk.e2e.cjs
import { app, BrowserWindow } from "electron"
import http from "node:http"
import path from "node:path"
import { createPage } from "../src/main/page"
import { walkTiming } from "../src/main/flow-walk"
import { heavyLock } from "../scripts/heavy-lock.mjs"

let failed = 0
const check = (name: string, ok: boolean, detail: unknown = "") => {
  if (!ok) failed++
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || detail === "" ? "" : `  (${JSON.stringify(detail)})`}`)
}
walkTiming.find = 900
walkTiming.look = 500

const PAGE = `<!doctype html><title>site</title><style>body { margin: 20px } #veil { position: fixed; inset: 0; background: #0008 } [hidden] { display: none !important }</style>
<script>window.pressed = []; const log = (x) => pressed.push(x)</script>
<button onclick="log('del-more')">Delete more</button>
<button aria-label="Account" popovertarget="menu">A</button>
<div id="menu" popover><p>Ada</p>
  <button onclick="log('more'); setTimeout(() => late.hidden = false, 400)">More</button>
  <div id="late" hidden><button onclick="log('delete')">Delete account</button></div></div>
<button onpointerdown="log('down'); radix.hidden = false">Options</button><div id="radix" hidden role="menuitem" onclick="log('item')">Rename</div>
<button onclick="log('covered')" style="position: fixed; top: 300px; left: 20px">Covered</button><div style="position: fixed; top: 280px; left: 0; width: 200px; height: 80px; background: #ccc"></div>
<button disabled onclick="log('off')">Off</button><span style="position: absolute; width: 1px; height: 1px; overflow: hidden">For a reader</span>
<form onsubmit="log('sent'); return false"><input name="q"><button>Save</button></form>
<button title="Erase the whole project" onclick="log('erase')">Tidy</button>
<a href="/two#part">Next page</a> <a href="OTHER">Elsewhere</a> <a href="/logout">Profile</a>
<button onclick="log('del-child')">Delete <span>account data</span></button>
<form onsubmit="log('sent'); return false"><label for="sub">Continue</label><button id="sub" style="display: none">Go</button></form>
<button onpointerover="this.textContent = 'Delete forever'; this.onclick = () => log('swapped')" onclick="log('hover')">Hover</button>
<button style="pointer-events: none" onclick="log('none')">No pointer</button>
<button onclick="log('next'); if (pressed.length > 0) this.type = 'submit', document.forms[0].append(this)">Again</button>
<div id="host"></div><script>host.attachShadow({ mode: "open" }).innerHTML = '<button onclick="log(&quot;shadow&quot;)">Inside</button>'</script>
<div style="height: 2000px"></div><p>Far <b>down here</b></p>`

/** Each way an element has a name, and what stands in the way of reading it. */
const NAMES = `<!doctype html><meta charset="utf-8"><title>Show later</title><style>[hidden] { display: none }</style>
<script>window.pressed = []; const log = (x) => pressed.push(x)</script>
<div hidden><button onclick="log('hidden')">Show later</button></div>
<p>Show later</p><button onclick="log('split')">Show<i hidden> nothing</i>\n  <b>later</b></button>
<button onclick="log('upper')" style="text-transform: uppercase">Straße</button>
<button onclick="log('alt')"><img alt="Basket" width="20" height="20"></button>
<button onclick="log('svg')"><svg width="20" height="20"><title>Search</title></svg></button>
<button onclick="log('bin')">Tidy <svg width="20" height="20"><title>Delete all</title></svg></button>
<b id="by1" hidden>Open</b><b id="by2">settings</b><button aria-labelledby="by1 by2" onclick="log('by')">x</button>
<input type="button" value="Go back" onclick="log('value')">
<label hidden for="tick">Remember</label><input id="tick" type="checkbox" onclick="log('label')">
<span id="plain">Unfold</span>
<div id="host"></div><div id="far">Slot<b>ted</b></div>
<p id="long">Total of all</p><p id="total">Total</p><input id="mail" placeholder="Your address">
<select id="choice"><option hidden>Choose a country</option><option>Norway</option></select>
<details>Not to be seen</details>
<div id="twice"><b>First</b> <span><i hidden>First</i><b>second</b></span></div>
<script>
  plain.addEventListener("click", () => log("plain"))
  host.attachShadow({ mode: "open" }).innerHTML = '<button onclick="log(&quot;deep&quot;)"><i hidden>Not </i>In <b>here</b></button>'
  far.attachShadow({ mode: "open" }).innerHTML = "<slot></slot>"
</script>`

const watchdog = setTimeout(() => (console.error("timed out"), app.exit(1)), 60_000)
app.whenReady().then(async () => {
  await heavyLock("flow walk e2e")
  const other = http.createServer((_q, r) => void r.writeHead(200, { "content-type": "text/html" }).end("<button>Account</button>")).listen(0, "127.0.0.1")
  await new Promise((r) => other.once("listening", r))
  const elsewhere = `http://127.0.0.1:${(other.address() as { port: number }).port}/`
  let loads = 0
  const site = http.createServer((q, r) => {
    if (q.url === "/favicon.ico") return void r.writeHead(404).end()
    loads++
    r.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" })
    r.end(q.url === "/two" ? "<h1>Second</h1><button onclick=\"document.title='pressed'\">Go on</button>" : q.url === "/names" ? NAMES : PAGE.replace("OTHER", elsewhere))
  }).listen(0, "127.0.0.1")
  await new Promise((r) => site.once("listening", r))
  const url = `http://127.0.0.1:${(site.address() as { port: number }).port}/`

  const window = new BrowserWindow({ width: 1000, height: 700, show: false })
  const page = await createPage(window, { preload: path.join(__dirname, "../page-preload.cjs"), partition: "walk", onMessage() {}, onChange() {}, onShortcut() {}, log() {} })
  page.setBounds({ x: 0, y: 0, width: 1000, height: 700 })
  const wc = page.view.webContents
  const walk = (clicks: string[], look = "", more: { url?: string; origin?: string; asked?: boolean } = { url }, signal = new AbortController().signal) => page.walk({ clicks, look, ...more }, signal)
  const pressed = () => wc.executeJavaScript("window.pressed") as Promise<string[]>

  let r = await walk(["Account", "More"], "Delete account")
  check("labels are pressed in order, each once it is there; the step's element is found as it comes", !!r.look && r.look.width > 50 && !r.missing, r)
  check("…and only the one with that whole name", JSON.stringify(await pressed()) === '["more"]', await pressed())

  const before = loads
  await walk([])
  check("the same address is loaded anew", loads === before + 1 && (await pressed()).length === 0, loads - before)
  await walk([], "", { url: `${url}#part` })
  check("…also when only its #part differs", loads === before + 2, loads - before)

  r = await walk(["Options", "Rename"])
  check("a menu that opens on the way down", JSON.stringify(await pressed()) === '["down","item"]', await pressed())
  r = await walk(["Inside"])
  check("a button in a shadow root", (await pressed())[0] === "shadow", r)

  const [covered, off, none] = [await walk(["Covered"]), await walk(["Off"]), await walk(["Nowhere", "Account"])]
  check("what is covered, switched off or not there is missing", covered.missing === "Covered" && off.missing === "Off" && none.missing === "Nowhere", [covered, off, none])

  const [form, named] = [await walk(["Save", "More"]), await walk(["Tidy"])]
  check("what sends a form, or is risky by another name of its own, is not pressed", form.stopped === 0 && named.stopped === 0 && (await pressed()).length === 0, [form, named])
  await walk(["Tidy"], "", { asked: true })
  check("…until the reviewer says so, and then from the page as it is", JSON.stringify(await pressed()) === '["erase"]', await pressed())

  r = await walk([], "down here")
  check("what a step is about is brought into view", !!r.look && r.look.y > 0 && r.look.y < 700, r)
  const [unsaid, hidden] = [await walk([], "No such words"), await walk([], "For a reader")]
  check("…and is absent when it is not on the page, or there for a screen reader alone", !unsaid.look && !hidden.look, [unsaid, hidden])

  r = await walk(["Next page", "Go on"])
  check("a press that goes to another page goes on there", !r.missing && (await wc.executeJavaScript("document.title")) === "pressed", r)
  // Caught 2027-01-01, in review: each of these was pressed.
  const acts = [] as unknown[]
  for (const label of ["account data", "Continue", "Profile", "Elsewhere"]) acts.push((await walk([label])).stopped, (await pressed()).length)
  check("…nor by what acts on the press: the button around it, a label's control, a link's address", acts.every((x) => x === 0), acts)
  const swapped = await walk(["Hover"])
  check("a button that becomes another as the pointer comes is not pressed", (await pressed()).length === 0, [swapped, await pressed()])
  check("what takes no pointer is not there to be pressed", (await walk(["No pointer"])).missing === "No pointer")
  const again = await walk(["Again", "Again", "Account"])
  check("of two presses with one name, the one that is stopped at is said", again.stopped === 1, again)
  r = await walk(["Elsewhere"], "", { url, asked: true })
  check("a link to another site goes there on the reviewer's word alone", wc.getURL() === elsewhere, wc.getURL())
  check("…and nothing is pressed on it", (await walk(["Account"], "", { origin: new URL(url).origin, asked: true })).missing === "Account")

  const names = { url: `${url}names` }
  const by = [] as string[]
  const ways = { "Show later": "split", STRASSE: "upper", Basket: "alt", Search: "svg", "Open settings": "by", "go  back": "value", Remember: "label", Unfold: "plain", "In here": "deep" }
  for (const label of Object.keys(ways)) by.push((await walk([label], "", names), await pressed()).join("+"))
  check("a button is found by any name it has, before a plain element with the same one", by.join() === Object.values(ways).join(), by)
  check("…and is not pressed when a picture in it says that it is risky", (await walk(["Tidy"], "", names)).stopped === 0 && !(await pressed()).length)
  const looks = [] as unknown[]
  for (const [look, id] of [["Total", "total"], ["otal of", "long"], ["slotted", "far"], ["your address", "mail"], ["Choose a country", "choice"], ["First second", "twice"]] as const) {
    const box = (await walk([], look, names)).look
    const at = (await wc.executeJavaScript(`(({ x, y, width, height }) => ({ x, y, width, height }))(document.getElementById("${id}").getBoundingClientRect())`)) as unknown
    if (!box || JSON.stringify(box) !== JSON.stringify(at)) looks.push([look, box, at])
  }
  check("what a step is about is the element with that whole name, or else with it in one", !looks.length, looks)
  check("…and not what a closed part of the page has", !(await walk([], "Not to be seen", names)).look)

  const world = wc.executeJavaScriptInIsolatedWorld
  let [asked, sent] = [0, 0]
  wc.executeJavaScriptInIsolatedWorld = (id, sources) => (asked++, /const PRESS =/.test(sources[0]!.code) && sent++, world.call(wc, id, sources))
  await walk(["Next page", "Nowhere"])
  wc.executeJavaScriptInIsolatedWorld = world
  check("each document is sent the walker once, however often it is asked", sent === 2 && asked > 8, [sent, asked])

  const stop = new AbortController()
  const t0 = Date.now()
  setTimeout(() => stop.abort(new Error("another step")), 150)
  const why = await walk(["Nowhere"], "", { url }, stop.signal).catch((e: Error) => e.message)
  check("a walk that is called off ends at once", why === "another step" && Date.now() - t0 < 700, [why, Date.now() - t0])
  other.close()
  other.closeAllConnections()
  const refused = await walk([], "", { url: elsewhere }).catch((e: Error) => e.message)
  check("an address that does not answer is said", typeof refused === "string" && /did not load/.test(refused), refused)

  clearTimeout(watchdog)
  console.log(failed ? `${failed} FAILED` : "all passed")
  app.exit(failed ? 1 : 0)
}).catch((err) => (console.error(err), app.exit(1)))
