// The flow's map in the built window (flow.tsx), against the mock (mock.ts), in real Electron,
// headless: pressed, dragged and typed as a reviewer does. The mock answers as main does, a
// command's reply first and then the state it made, which is where most of these were caught.
//
//   node scripts/build.mjs --tests
//   node_modules/.bin/electron --ozone-platform=headless --disable-gpu dist/test/flow-window.e2e.cjs
import { app, BrowserWindow } from "electron"
import path from "node:path"
import { heavyLock } from "../scripts/heavy-lock.mjs"

const results: boolean[] = []
const check = (name: string, ok: boolean, detail: unknown = "") => {
  results.push(ok)
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : `  (${JSON.stringify(detail)})`}`)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function main() {
  await heavyLock("flow window e2e")
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: { offscreen: true } })
  win.setContentSize(1440, 900)
  const wc = win.webContents
  const errors: string[] = []
  wc.on("console-message", (e) => e.level === "error" && errors.push(e.message))
  const js = <T>(code: string): Promise<T> => wc.executeJavaScript(code)
  const open = async () => {
    await wc.session.clearStorageData({ storages: ["localstorage"] })
    await wc.loadFile(path.join(__dirname, "../renderer/index.html"), { search: "mock=flow" })
    await until(`document.querySelectorAll(".flow-step").length > 5`)
    await sleep(250)
  }
  const until = async (code: string, ms = 2500) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(25)) if (await js(`!!(${code})`)) return true
    return false
  }
  const key = (keyCode: string, modifiers: ("control" | "shift" | "isautorepeat")[] = []) => {
    wc.sendInputEvent({ type: "keyDown", keyCode, modifiers })
    wc.sendInputEvent({ type: "keyUp", keyCode, modifiers })
  }
  const mouse = (type: "mouseDown" | "mouseMove" | "mouseUp", x: number, y: number) => wc.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: "left", clickCount: 1, ...(type === "mouseMove" ? { modifiers: ["leftbuttondown"] } : {}) })
  const at = (sel: string) => js<{ x: number; y: number }>(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
  const count = () => js<number>(`document.querySelectorAll(".flow-step").length`)
  const ON = `document.querySelector(".flow-step.on")`
  const foot = () => js<string>(`document.querySelector(".flow-foot h2").textContent`)
  const mockFlow = <T>(read: string) => js<T>(`(() => { const f = window.__mock.state.flow; return ${read} })()`)

  await wc.loadURL("about:blank")
  wc.debugger.attach()
  await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true })

  // ── a step made by hand ──
  await open()
  const before = await count()
  await js(`document.querySelector(".flow-step.on .flow-add").click()`)
  await until(`document.querySelector(".flow-rename")`)
  await sleep(120)
  // Caught 2027-01-01: the reply came before the step, and the selection went back to another one.
  check("a step that is added is the one selected, its name ready to be typed", (await count()) === before + 1 && (await foot()) === "New step" && (await js(`document.activeElement.className`)) === "flow-rename", await foot())
  await wc.insertText("Confirm email")
  key("Return")
  await until(`document.querySelector(".flow-foot h2").textContent === "Confirm email"`)
  const changes = await mockFlow<string[]>("f.changes")
  check("…named, Build is not told “New step” of it", changes.some((c) => c.includes("Confirm email")) && !changes.some((c) => c.includes("New step")), changes)
  check("…and the step keeps its outline", await js(`!!${ON}`))

  // ── keys on a card ──
  const steps = await count()
  await js(`${ON}.focus()`)
  key("Delete")
  await until(`document.querySelectorAll(".flow-step").length === ${steps - 1}`)
  await sleep(60)
  for (let i = 0; i < 3; i++) key("Delete", ["isautorepeat"])
  await sleep(120)
  check("Delete held down takes out one step", (await count()) === steps - 1, [steps, await count()])
  const all = await js<[number, number]>(`[document.querySelectorAll(".flow-step button").length, document.querySelectorAll(".flow-step button[tabindex='0']").length]`)
  check("Tab goes through the selected step's buttons only", all[1] < all[0] && all[1] === (await js(`${ON}.querySelectorAll("button").length`)), all)
  await js(`${ON}.focus()`)
  await js(`window.dispatchEvent(Object.assign(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, cancelable: true }), {})) `)
  await until(`document.querySelectorAll(".flow-step").length === ${steps}`)
  check("mod+Z takes the edit back", (await count()) === steps)

  // ── a click on a map that is zoomed out, and a drag ──
  for (let i = 0; i < 6; i++) await js(`document.querySelector(".flow-zoom button").click()`)
  await sleep(350)
  const id = await js<string>(`[...document.querySelectorAll(".flow-step")].find((e) => !e.classList.contains("on") && e.getBoundingClientRect().top > document.querySelector(".flow-room").getBoundingClientRect().top + 5).dataset.id`)
  const card = `.flow-step[data-id="${id}"]`
  let p = await at(`${card} h2`)
  mouse("mouseDown", p.x, p.y)
  mouse("mouseMove", p.x + 2, p.y + 1)
  mouse("mouseUp", p.x + 2, p.y + 1)
  await until(`document.querySelector(${JSON.stringify(card)}).classList.contains("on")`)
  const of = (read: string) => mockFlow<unknown>(`f.flow.steps.find((s) => s.id === ${JSON.stringify(id)})${read}`)
  check("a click with a shake of the hand is a click, however far out the map is", (await js<boolean>(`document.querySelector(${JSON.stringify(card)}).classList.contains("on")`)) && !(await of(".at")), await of(".at"))
  p = await at(`${card} h2`)
  mouse("mouseDown", p.x, p.y)
  for (let i = 1; i <= 8; i++) (mouse("mouseMove", p.x + i * 10, p.y), await sleep(16))
  mouse("mouseUp", p.x + 80, p.y)
  const trail: number[] = []
  for (let i = 0; i < 12; i++) (trail.push((await at(`${card} h2`)).x), await sleep(30))
  check("a dragged step stays where it is dropped", !!(await of(".at")) && trail.every((x) => Math.abs(x - p.x - 80) < 2), trail.map(Math.round))

  // ── the whole map: every step in view, its words no smaller ──
  const FIT = `document.querySelector(".flow-zoom .text-btn")`
  const inRoom = () => js<boolean>(`(() => { const r = document.querySelector(".flow-room").getBoundingClientRect(); return [...document.querySelectorAll(".flow-step")].every((e) => { const b = e.getBoundingClientRect(); return b.left >= r.left && b.right <= r.right && b.top >= r.top && b.bottom <= r.bottom }) })()`)
  const inkH = () => js<number>(`Math.round(${ON}.querySelector(".flow-title").getBoundingClientRect().height)`)
  await js(`${FIT}.click()`)
  await sleep(100)
  const whole = [await inRoom(), await inkH(), await js(`${FIT}.textContent`)]
  check("Fit has every step in view as a pill, as large as its title always is", whole[0] === true && whole[1] === 28 && whole[2] === "Cards", whole)
  const putAt = JSON.stringify(await of(".at"))
  p = await at(`${card} h2`)
  mouse("mouseDown", p.x, p.y)
  for (let i = 1; i <= 4; i++) (mouse("mouseMove", p.x + i * 10, p.y), await sleep(16))
  mouse("mouseUp", p.x + 40, p.y)
  await sleep(200)
  check("…a pill dragged stays, and its card's own place is kept", JSON.stringify(await of(".at")) === putAt && Math.abs((await at(`${card} h2`)).x - p.x) < 1)
  await js(`${FIT}.click()`)
  await sleep(350)
  const back = await js<[boolean, boolean]>(`(() => { const r = document.querySelector(".flow-room").getBoundingClientRect(), b = ${ON}.getBoundingClientRect(); return [b.top < r.bottom && b.bottom > r.top && b.left < r.right && b.right > r.left, ${ON}.querySelector(".flow-body").offsetHeight > 0] })()`)
  check("…and Cards goes back to the selected step's card", back.every(Boolean), back)
  // Caught Jan 1 2027: the dot a line leaves from was drawn over the button, and hid half of its plus.
  const over = await js<string[]>(`(() => { const all = document.createElement("style"); all.textContent = ".flow-plane * { pointer-events: auto !important }"; document.head.append(all); const a = ${ON}.querySelector(".flow-add"), r = a.getBoundingClientRect(), x = r.left + r.width / 2, hits = []; for (let y = r.top + 2; y < r.bottom - 1; y++) { const e = document.elementFromPoint(x, y); hits.push(a.contains(e) ? "plus" : String(e?.getAttribute("class"))) } all.remove(); return [...new Set(hits)] })()`)
  check("nothing lies over the button that adds a step", over.join() === "plus", over)

  // ── Build and More ──
  const POP = `document.querySelector(".flow-pop:popover-open")`
  const focus = () => js<string>(`document.activeElement?.className ?? ""`)
  await js(`document.querySelector(".flow-step.on .flow-add").click()`)
  await until(`document.querySelector(".flow-build") && document.querySelector(".flow-rename")`)
  await wc.insertText("Warn")
  key("Return")
  check("a step that says nothing yet has an empty field, not its name again", (await js(`document.querySelector(".flow-what").value`)) === "")
  await js(`(document.querySelector(".flow-build").focus(), document.activeElement.click())`)
  await until(POP)
  check("Build opens with the keyboard on its answer", await until(`document.activeElement.textContent === "Build changes"`))
  key("Escape")
  check("Escape closes it, back on the button that opened it", (await until(`!${POP}`)) && /flow-build/.test(await focus()), await focus())
  await js(`document.querySelector(".flow-build").click()`)
  await until(POP)
  p = await at(`${card} h2`)
  mouse("mouseDown", p.x, p.y)
  mouse("mouseUp", p.x, p.y)
  check("…and so does a press on a step", await until(`!${POP}`))
  await js(`document.querySelector(".flow-more").click()`)
  await until(POP)
  await js(`(document.querySelector(".flow-pop-item.bad").click(), document.querySelector(".flow-pop-confirm .flow-btn-bad").click())`)
  // Caught 2027-01-01: the second click of a double-click on "Throw away" was the yes to it.
  check("a double-click on Throw away throws nothing away", (await until(`document.activeElement.textContent === "Keep it"`)) && (await count()) > 5)
  await sleep(520)
  key("Escape")
  await until(`!${POP}`)

  // ── what had the keyboard goes away ──
  await js(`${ON}.focus()`)
  const n = await count()
  key("Delete")
  await until(`document.querySelectorAll(".flow-step").length === ${n - 1}`)
  await sleep(80)
  check("after Delete the keyboard is on the step now selected", await js(`document.activeElement === ${ON}`), await focus())
  key("z", ["control"])
  await until(`document.querySelectorAll(".flow-step").length === ${n}`)
  key("z", ["control", "shift"])
  check("mod+shift+Z takes it out again", await until(`document.querySelectorAll(".flow-step").length === ${n - 1}`))

  // ── going through the steps ──
  await js(`${ON}.focus()`)
  const from = await js<string>(`${ON}.dataset.id`)
  key("Down")
  key("Down")
  await sleep(40)
  const gone = await js<[string, string | undefined]>(`[${ON}.dataset.id, window.__mock.state.flow.shown?.step]`)
  check("arrows choose at once, and send the page nowhere on the way", gone[0] !== from && gone[1] !== gone[0], [from, ...gone])
  check("…and then to the one stopped at", await until(`window.__mock.state.flow.shown?.step === ${ON}.dataset.id`))

  // ── words that could not be sent ──
  await js(`(() => { const t = document.querySelector(".flow-ask"); t.focus(); t.value = "ask me first"; t.dispatchEvent(new Event("input", { bubbles: true })); window.__mock.failing = "sendFlow"; document.querySelector(".flow-bar .send").click() })()`)
  check("a message that was not sent is back in its field, and why is said", (await until(`document.querySelector(".flow-ask").value === "ask me first"`)) && (await until(`/could not be sent/.test(document.body.textContent)`)))

  await js(`window.__mock.failing = undefined; document.querySelector(".flow-ask").focus()`)
  key("Return")
  await until(`document.querySelector(".flow-strip .stop-btn")`)
  await js(`(() => { const t = document.querySelector(".flow-ask"); t.value = "and then"; t.dispatchEvent(new Event("input", { bubbles: true })) })()`)
  check("while the agent works the next words can be written, and not sent", (await focus()).includes("flow-ask") && (await js(`document.querySelector(".flow-bar .send").disabled`)))
  const tops = await js<number>(`document.querySelector(".flow-room").getBoundingClientRect().height`)
  await js(`document.querySelector(".flow-strip .stop-btn").click()`)
  check("Stop is on the map, and the map keeps its size as the work ends", (await until(`!document.querySelector(".flow-strip")`)) && (await js(`document.querySelector(".flow-room").getBoundingClientRect().height`)) === tops)

  // Caught 2027-01-01: after a second Undo in a row of edits that take out no step, the keyboard was nowhere.
  await open()
  for (const t of ["One", "Two", "Three"]) {
    await js(`${ON}.focus()`)
    key("F2")
    await until(`document.activeElement.className === "flow-rename"`)
    await wc.insertText(t)
    key("Return")
    await until(`${ON}.querySelector("h2")?.textContent === ${JSON.stringify(t)}`)
  }
  const undoKey = `[...document.querySelectorAll(".flow-head-top .text-btn")].find((b) => b.textContent === "Undo")`
  for (let i = 0; i < 3; i++) (await js(`(${undoKey}.focus(), ${undoKey}.click())`), await sleep(220))
  check("the last Undo leaves the keyboard on the step", await js(`document.activeElement === ${ON}`), await focus())
  // The page stays where it is once the reviewer has gone to the chat.
  await js(`${ON}.focus()`)
  const at0 = await mockFlow<string>("f.shown?.step")
  key("Down")
  await js(`document.querySelector(".panel-tab").click()`)
  await sleep(260)
  check("an arrow just before going to the chat sends the page nowhere", (await mockFlow<string>("f.shown?.step")) === at0)

  // ── the Build dialog in the narrowest panel, and with the panel put away ──
  await open()
  await js(`document.querySelector(".flow-step.on .flow-add").click()`)
  await until(`document.querySelector(".flow-build")`)
  await js(`document.querySelector(".resizer").dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }))`)
  await sleep(150)
  await js(`document.querySelector(".flow-build").click()`)
  await until(POP)
  const box = await js<[number, number, number]>(`(() => { const r = ${POP}.getBoundingClientRect(); return [r.left, r.right, document.querySelector(".flow").getBoundingClientRect().right] })()`)
  check("the Build dialog fits beside a narrow panel's edge", box[0] >= 0 && box[1] <= box[2], box)
  await js(`window.__mock.shortcut("toggle-panel")`)
  check("…and closes with the panel", await until(`!${POP}`))

  // ── from the map to the chat ──
  for (let i = 0; i < 4; i++) {
    await open()
    await js(`${ON}.focus()`)
    key("k", ["control"])
    if (!(await until(`document.activeElement?.matches(".composer textarea")`))) {
      check("mod+K: the message box has the cursor", false, await js(`document.activeElement?.className`))
      break
    }
    if (i === 3) check("mod+K: the message box has the cursor, each time", true)
  }
  await open()
  key("K", ["control", "shift"])
  check("mod+shift+K: the conversations, on screen", await until(`document.querySelector(".convo > .menu")?.checkVisibility()`))

  // ── mod+Z with the panel put away ──
  await open()
  await js(`document.querySelector(".flow-step.on .flow-add").click()`)
  await until(`window.__mock.state.flow.undo && document.querySelector(".flow-rename")`)
  key("Escape")
  await until(`!document.querySelector(".flow-rename")`)
  await js(`window.__mock.shortcut("toggle-panel")`)
  check("(the panel is put away)", await until(`!document.querySelector(".flow").checkVisibility()`))
  await js(`document.activeElement?.blur()`)
  key("z", ["control"])
  await sleep(150)
  check("mod+Z takes back no edit of a map that is not on screen", (await mockFlow("f.undo")) === true)

  check("nothing went wrong in the window", errors.length === 0, errors)
  const bad = results.filter((ok) => !ok).length
  console.log(bad ? `${bad} of ${results.length} checks failed` : `all ${results.length} checks passed`)
  app.exit(bad ? 1 : 0)
}

app.whenReady().then(main).catch((err) => {
  console.error(err)
  app.exit(1)
})
