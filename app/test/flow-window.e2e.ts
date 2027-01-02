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
  // (One that is in view, once the map has come to the step that was added.)
  await sleep(350)
  const inView = await js<string>(`[...document.querySelectorAll(".flow-step:not(.on)")].find((e) => { const r = e.querySelector("h2").getBoundingClientRect(); return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) })?.dataset.id`)
  p = await at(`.flow-step[data-id="${inView}"] h2`)
  mouse("mouseDown", p.x, p.y)
  mouse("mouseUp", p.x, p.y)
  check("…and so does a press on a step, which is then the selected one", await until(`!${POP} && ${ON}?.dataset.id === ${JSON.stringify(inView)}`), inView)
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

  // ── what is drawn stays the same elements as the steps move ──
  await open()
  const pickStep = async (id: string) => {
    await js(`document.querySelector('.flow-step[data-id="${id}"]').focus()`)
    key("Return")
    await until(`${ON}?.dataset.id === "${id}"`)
    await sleep(350)
  }
  // (A second branch out of one step, which the mock's flow has none of; choosing a step sends the state.)
  await mockFlow(`f.flow.links.push({ from: "armed", to: "too-old", label: "too late" })`)
  await pickStep("armed")
  await until(`document.querySelectorAll(".flow-cap").length > 8 && /too late/.test(document.querySelector(".flow-plane").textContent)`)
  await js(`(() => {
    window.__redrawn = []
    new MutationObserver((all) => { for (const m of all) for (const n of [...m.addedNodes, ...m.removedNodes]) window.__redrawn.push(n.className?.baseVal ?? n.className ?? n.nodeName) })
      .observe(document.querySelector(".flow-plane"), { childList: true, subtree: true })
    window.__paths = [...document.querySelectorAll(".flow-lines path")]
  })()`)
  const redrawn = () => js<string[]>(`[...new Set(window.__redrawn)]`)
  const ways = () => js<string>(`window.__paths.map((p) => p.getAttribute("d")).join()`)
  const way0 = await ways()
  await js(`${ON}.querySelector(".flow-chip").focus()`)
  await js(`${ON}.querySelector(".flow-body").style.paddingBottom = "60px"`)
  await sleep(120)
  const grown = [(await ways()) !== way0, await focus(), await redrawn()] as const
  // Caught 2027-01-02: each new height made every line, dot and way out again, and the keyboard was nowhere.
  check("a card that grows moves the lines, and the way out that has the keyboard keeps it", grown[0] && grown[1] === "flow-chip" && !grown[2].length, grown)
  const armed = `.flow-step[data-id="armed"]`
  p = await at(`${armed} h2`)
  const way1 = await ways()
  mouse("mouseDown", p.x, p.y)
  for (let i = 1; i <= 6; i++) (mouse("mouseMove", p.x + i * 8, p.y + i * 4), await sleep(16))
  const way2 = await ways()
  mouse("mouseUp", p.x + 48, p.y + 24)
  await until(`window.__mock.state.flow.flow.steps.find((s) => s.id === "armed").at`)
  await sleep(60)
  check("a drag moves the lines, and makes none of them again", way2 !== way1 && !(await redrawn()).length, await redrawn())

  // Caught 2027-01-02: for a quarter of a second after a drop the card was held there, whatever the map said.
  await js(`${ON}.focus()`)
  key("z", ["control"])
  await until(`!window.__mock.state.flow.flow.steps.find((s) => s.id === "armed").at`)
  await sleep(40)
  const undone = await at(`${armed} h2`)
  check("a drop taken back at once puts the card back at once", Math.abs(undone.x - p.x) < 2 && Math.abs(undone.y - p.y) < 2, [p, undone])

  // ── two branches of one step, one of them the selected one's ──
  await js(`window.__redrawn.length = 0`)
  await pickStep("stuck")
  const branch = await js<{ last: boolean[]; hot: number[]; dots: boolean[]; same: boolean }>(`(() => {
    const layers = [...document.querySelectorAll("svg.flow-lines")].map((s) => [...s.querySelectorAll("path")])
    return {
      last: layers.map((l) => l.at(-1).classList.contains("hot")),
      hot: layers.map((l) => l.filter((p) => p.classList.contains("hot")).length),
      dots: [...document.querySelectorAll('${armed} .flow-port')].map((d) => d.classList.contains("hot")).sort(),
      same: layers.flat().length === window.__paths.length && layers.flat().every((p) => window.__paths.includes(p)),
    }
  })()`)
  // Caught 2027-01-02: a grey branch, and its dot, were painted over the selected one's.
  check("the selected step's line is painted last, over the branch beside it", branch.last.every(Boolean) && branch.hot.join() === "1,1", branch)
  check("…with one dot for both branches, in its colour, and the same lines as before", branch.dots.join() === "false,true" && branch.same, branch)

  // ── nearer and further with the pills ──
  const plane = () => js<[boolean, string]>(`(() => { const e = document.querySelector(".flow-plane"); return [e.classList.contains("pills"), e.style.transform] })()`)
  const pinch = (sel: string, deltaY: number) =>
    js(`(() => { const e = document.querySelector(${JSON.stringify(sel)}), r = e.getBoundingClientRect(); e.dispatchEvent(new WheelEvent("wheel", { deltaY: ${deltaY}, ctrlKey: true, bubbles: true, cancelable: true, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 })) })()`)
  await js(`${FIT}.click()`)
  await sleep(100)
  const pilled = await plane()
  await pinch(".flow-room", 100)
  await js(`document.querySelector('[aria-label="Zoom out"]').click()`)
  await pinch(".flow-room", -6)
  await sleep(60)
  const still = await plane()
  check("nothing is further out than the pills: they keep their size", pilled[0] && still.join() === pilled.join() && (await js<boolean>(`document.querySelector('[aria-label="Zoom out"]').disabled`)), [pilled, still])
  p = await at(`${armed} h2`)
  mouse("mouseDown", p.x, p.y)
  await until(`document.querySelector('${armed}').matches(":active")`)
  const held = await js<[boolean, string]>(`[document.querySelector('${armed}').matches(":active"), getComputedStyle(document.querySelector('${armed}')).cursor]`)
  mouse("mouseMove", p.x + 20, p.y)
  mouse("mouseUp", p.x + 20, p.y)
  check("a pill that is pressed is not shown as one to drag", held[0] && held[1] === "pointer", held)
  await sleep(220)
  await pinch(armed, -100)
  await pinch(armed, -100)
  await sleep(60)
  const near = await plane()
  const mid = await js<[number, number]>(`(() => { const r = document.querySelector(".flow-room").getBoundingClientRect(), b = document.querySelector('${armed}').getBoundingClientRect(); return [b.x + b.width / 2 - r.x - r.width / 2, b.y + b.height / 2 - r.y - r.height / 2] })()`)
  check("a pinch toward a pill brings its card, at full size", !near[0] && !near[1].includes("scale") && mid.every((d) => Math.abs(d) < 3), [near, mid])
  await sleep(220)
  await pinch(armed, 20)
  await sleep(60)
  check("…and the next one zooms the cards", (await plane())[1].includes("scale"), await plane())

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
