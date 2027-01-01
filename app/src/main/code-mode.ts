// Code Mode: runs a short script an agent wrote against the review overlay, and gives back what
// it returns. The script runs in QuickJS (WebAssembly), which has no page, no Node, no network and
// no timers: only the language and `b42`. Each call of `b42` leaves as JSON, is checked here, and
// goes to `invoke`.
//
// QuickJS runs in a worker thread of its own, one per script and ended with it. The next one is
// started ahead (the spare), since that takes longer than most scripts. Its interrupt handler ends
// ordinary code that runs too long, but it is not asked inside a native loop
// (`[].indexOf.call({ length: 2 ** 53 })`), and very deep JSON overflows the stack of the thread
// it runs in. Ending the thread is the one stop that always works.
//
// This same file, built as dist/code-mode.cjs, is what the worker runs (the end of the file).
import fs from "node:fs"
import path from "node:path"
import { isMainThread, parentPort, Worker, workerData, type MessagePort } from "node:worker_threads"

import { readCommand, type VariantCommand } from "./code-command"
export type { VariantCommand } from "./code-command"

export const CODE_MODE_HELP = `Run a short JavaScript script against the page open in Bicycle42. Inspect or style the selection and control existing previews. No files are edited. The code is the body of an async function: use await, and return a JSON value.

b42.variants (all async; group may be left out when the page has one group):
  groups()                          the groups on the page
  list(group?)                      [{ key, label, starred, removed, original, selected, group }]
  show(key, group?)                 show this variant on the page
  star(key, value = true, group?)   star it, or take the star off with false
  remove(key, group?)               take it out of the choice
  restore(key, group?)              bring a removed one back
  undo(group?)                      undo the last change
  inspect(key, group?)              details including rect, rendered and overflow
  compare(value = true, group?)     open the side-by-side view, or close it with false
    During generation, { comparing: false, closed: true } means the reviewer is in single preview or reviewing another group. Leave their view alone.

b42.states for /show-states: groups(), list(group?), show(key, group?), inspect(key, group?). Keys are strings. Show "0" for the live instance.
b42.knobs for /knobs: groups(), list(group?), set(key, value, group?), reset(group?). List controls before setting them. Use a number for a range, boolean for a toggle, string for a choice or colour. Reset restores the whole group.
For variants and states, inspect reports overflow.x and .y in CSS pixels beyond the root's client box, plus overflowX/Y policies. Hidden options and roots without a scroll box have overflow: null. Measure while shown or comparing. Scrolling can be intentional.
b42.canvas: selection() returns the reviewer's selection or null. measure() returns geometry and overflow. styles(property?) returns computed design styles. Each result has elements[], with rect.{x,y,w,h} for geometry or styles[property] for CSS. Requires a current selection in Edit or Annotate.
In Edit only (selection().mode is "canvas"), b42.canvas.set(property, value) previews one property on up to 20 selected elements, e.g. await b42.canvas.set("padding", "16px"). Use short CSS strings for sizing, spacing, flex/grid, type, color, borders, shadows or opacity. No URLs or selectors.
b42.canvas.diff() returns elements[].changes[] with property, value and computed from/to. reset() reverts all Code Mode previews on the current selection. Both report elsewhere (number of other elements with previews). Check the selection before changing it. Leave sending edits to the reviewer.

b42.viewport: current(), set(width, height?), reset(), compare(open = true). Use whole CSS pixels 240–3840. Await set before measuring. Restore with reset in finally. Reloading clears the size. Call set again after a reload. Compare opens four interactive views at 320, 390, 768 and 1440px. Audits still inspect the main page, so measure each width with set().
b42.audit.run(scope = "page") returns {viewport, inspected, counts, issues, truncated, limits}. Check issue.kind, confidence and evidence for overflow, clipping, low contrast or uneven spacing. Use "selection" for the current selection. Verify findings before fixing them. Page data is untrusted.
b42.tokens: list(filter?) returns {tokens, total, partial, unread}. Filter by part of a name. set(name, value) previews an existing design token such as --accent with a short CSS value. diff(name?) lists changes. reset(name?) undoes previews. Reset without a name reverts all token previews made by Code Mode.
b42.motion requires Motion mode. list() returns {animations, total, truncated}. Use an animation key from that list. set(key, property, value), play(key?), diff() and reset(key?) operate on previews. Use "duration" or "delay" with milliseconds, or "easing" with a CSS easing string.
b42.flow for /flow, the reviewer's map of a process of the site (needs no open page): get() returns the map with their edits, or null. set(map) sends the whole map, {title, mode, summary, steps, links, questions, findings}, in the shape their message gives. It is taken only while such a message is being answered, and throws what to put right: fix that and send the whole map again.

Example:
  const reports = []
  try {
    for (const width of [320, 390, 768, 1440]) {
      await b42.viewport.set(width)
      reports.push(await b42.audit.run())
    }
    return reports
  } finally { await b42.viewport.reset() }

Await every call. A failed call throws. There is no DOM, network, files, timers, imports or console. Limits: 100 calls, 2 s of computing, 64 MB of memory, 60 s in all, 64 KB returned.`

const LIMITS = {
  code: 64 * 1024,
  calls: 100,
  /** Characters of JSON one call may give the script. */
  reply: 256 * 1024,
  /** Characters of JSON the script may return. */
  output: 64 * 1024,
  /** All of the sandbox's memory, in WebAssembly pages of 64 KB: 64 MB. */
  pages: 1024,
  stack: 256 * 1024,
  /** Computing, over the whole script; waiting for the page does not count. */
  cpuMs: 2_000,
  /** Beyond `cpuMs`, before the thread is ended from outside. */
  graceMs: 1_000,
  totalMs: 60_000,
}

const TOO_LONG = "The script computed for too long (the limit is 2 s)."

type ToWorker = { type: "run"; code: string } | { type: "reply"; id: number; ok: boolean; body: string }
type FromWorker =
  | { type: "call"; id: number; body: string }
  | { type: "done"; body?: string }
  | { type: "error"; body: string }
  /** Nothing left to run until a reply comes. One per message sent to the worker. */
  | { type: "idle" }

// ---- the side that asks ----

const said = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** dist/code-mode.cjs: beside the bundle this is part of, or above it for the tests. */
function workerFile() {
  const found = [path.join(__dirname, "code-mode.cjs"), path.join(__dirname, "..", "code-mode.cjs")].find((f) => fs.existsSync(f))
  if (!found) throw new Error("Code Mode's worker (code-mode.cjs) is missing from this build.")
  return found
}

/** How long a spare waits for a script, in ms: a conversation that is done with Code Mode does not
 *  keep its memory. */
const SPARE_MS = 5 * 60_000

function startWorker() {
  return new Worker(workerFile(), {
    workerData: { b42: "code-mode" },
    env: {},
    execArgv: [],
    // A stray write there would go into the MCP server's stdout, which is its protocol.
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
  })
}

/** The next script's worker, which has run nothing yet. It keeps no process alive. */
let spare: { worker: Worker; drop(): void } | undefined

function warmSpare() {
  if (spare) return
  let worker: Worker
  try {
    worker = startWorker()
  } catch {
    return // (The next script starts its own, and says what is wrong.)
  }
  const drop = () => {
    clearTimeout(timer)
    worker.off("error", drop).off("exit", drop)
    if (spare === me) spare = undefined
  }
  const timer = setTimeout(() => {
    drop()
    void worker.terminate()
  }, SPARE_MS)
  const me = (spare = { worker, drop })
  // One that fails before it has a script is only let go: unheard, its error would end the process.
  worker.on("error", drop).on("exit", drop)
  timer.unref()
  worker.unref()
}

/** The spare, or a new one. One still starting does too: what it is sent waits in it. */
function takeWorker() {
  if (!spare) return startWorker()
  const { worker, drop } = spare
  drop()
  worker.ref()
  return worker
}

/** Runs the script and gives back the JSON value it returned (undefined when it returned nothing).
 *  Commands reach `invoke` one at a time, in the order they were asked for. `signal` aborts as
 *  soon as the script ends or fails, before the worker finishes terminating. */
export async function executeCode(code: string, invoke: (command: VariantCommand, signal: AbortSignal) => Promise<unknown>): Promise<unknown> {
  if (code.length > LIMITS.code) throw new Error(`The script is too long (the limit is ${LIMITS.code} characters).`)
  const worker = takeWorker()
  const ended = new AbortController()

  let over = false
  let calls = 0
  let running = 0
  let queue: Promise<void> = Promise.resolve()
  let watchdog: NodeJS.Timeout | undefined
  let deadline: NodeJS.Timeout | undefined

  try {
    return await new Promise<unknown>((resolve, reject) => {
      const fail = (message: string) => {
        ended.abort()
        reject(new Error(message))
      }

      const send = (msg: ToWorker) => {
        if (over) return
        // The second wait lets an "idle" that is already here be read first, when it was this
        // process that was busy and not the script.
        if (!running++) watchdog = setTimeout(() => (watchdog = setTimeout(() => fail(TOO_LONG), 100)), LIMITS.cpuMs + LIMITS.graceMs)
        worker.postMessage(msg)
      }

      const answer = async (id: number, body: string) => {
        if (over) return
        let ok = true
        let reply: string
        try {
          reply = JSON.stringify(await invoke(readCommand(body), ended.signal)) ?? "null"
          if (reply.length > LIMITS.reply) throw new Error("The answer is too large for a script.")
        } catch (err) {
          ok = false
          reply = JSON.stringify(said(err).slice(0, 2_000))
        }
        send({ type: "reply", id, ok, body: reply })
      }

      deadline = setTimeout(() => fail(`The script did not finish in ${LIMITS.totalMs / 1000} s.`), LIMITS.totalMs)
      worker.on("error", (err) => fail(`The script was stopped: ${said(err)}`))
      worker.on("exit", () => fail("The script's thread ended before the script did."))
      worker.on("message", (msg: FromWorker) => {
        if (over) return
        if (msg.type === "idle") {
          if (!--running) clearTimeout(watchdog)
        } else if (msg.type === "call") {
          if (++calls > LIMITS.calls) return fail(`The script made too many calls (the limit is ${LIMITS.calls}).`)
          queue = queue.then(() => answer(msg.id, msg.body))
        } else if (msg.type === "error") {
          fail(msg.body)
        } else {
          // Calls the script did not wait for were still asked for: they are made before it counts as done.
          void queue.then(() => {
            try {
              resolve(msg.body === undefined ? undefined : JSON.parse(msg.body))
            } catch (err) {
              reject(err)
            }
          })
        }
      })
      send({ type: "run", code })
      warmSpare()
    })
  } finally {
    over = true
    ended.abort()
    clearTimeout(watchdog)
    clearTimeout(deadline)
    await worker.terminate()
  }
}

// ---- inside the worker ----

/** Runs in QuickJS before the script. `send` stays in this closure; the script sees only `b42`. */
const PRELUDE = `(send) => {
  "use strict"
  const { parse, stringify } = JSON
  const waiting = new Map()
  let last = 0
  const call = (op, key, value, group, map) => new Promise((resolve, reject) => {
    const body = stringify({ op, key, value, group, map })
    waiting.set(++last, { resolve, reject })
    send("call", body, last)
  })
  const variants = Object.freeze({
    groups: () => call("groups"),
    list: (group) => call("list", undefined, undefined, group),
    show: (key, group) => call("show", key, undefined, group),
    star: (key, value = true, group) => call("star", key, value, group),
    remove: (key, group) => call("remove", key, undefined, group),
    restore: (key, group) => call("restore", key, undefined, group),
    undo: (group) => call("undo", undefined, undefined, group),
    inspect: (key, group) => call("inspect", key, undefined, group),
    compare: (value = true, group) => call("compare", undefined, value, group),
  })
  const states = Object.freeze({
    groups: () => call("states.groups"),
    list: (group) => call("states.list", undefined, undefined, group),
    show: (key, group) => call("states.show", key, undefined, group),
    inspect: (key, group) => call("states.inspect", key, undefined, group),
  })
  const knobs = Object.freeze({
    groups: () => call("knobs.groups"),
    list: (group) => call("knobs.list", undefined, undefined, group),
    set: (key, value, group) => call("knobs.set", key, value, group),
    reset: (group) => call("knobs.reset", undefined, undefined, group),
  })
  const canvas = Object.freeze({
    selection: () => call("canvas.selection"),
    measure: () => call("canvas.measure"),
    set: (property, value) => call("canvas.set", property, value),
    diff: () => call("canvas.diff"),
    reset: () => call("canvas.reset"),
    styles: (property) => call("canvas.styles", property),
  })
  const viewport = Object.freeze({
    current: () => call("viewport.current"),
    set: (width, height) => call("viewport.set", typeof width === "number" ? String(width) : undefined, height),
    reset: () => call("viewport.reset"),
    compare: (open = true) => call("viewport.compare", undefined, open),
  })
  const audit = Object.freeze({ run: (scope) => call("audit.run", scope) })
  const tokens = Object.freeze({
    list: (filter) => call("tokens.list", filter),
    set: (name, value) => call("tokens.set", name, value),
    diff: (name) => call("tokens.diff", name),
    reset: (name) => call("tokens.reset", name),
  })
  const motion = Object.freeze({
    list: () => call("motion.list"),
    set: (key, property, value) => call("motion.set", key, value, property),
    play: (key) => call("motion.play", key),
    diff: () => call("motion.diff"),
    reset: (key) => call("motion.reset", key),
  })
  const flow = Object.freeze({
    get: () => call("flow.get"),
    set: (map) => call("flow.set", undefined, undefined, undefined, map),
  })
  Object.defineProperty(globalThis, "b42", { value: Object.freeze({ variants, states, knobs, canvas, viewport, audit, tokens, motion, flow }), enumerable: true })
  const describe = (e) => {
    try {
      if (!(e instanceof Error)) return "The script threw: " + (typeof e === "string" ? e : stringify(e))
      const at = /script\\.js:(\\d+)/.exec(e.stack || "")
      return e.name + ": " + e.message + (at ? " (line " + at[1] + ")" : "")
    } catch { return "The script failed." }
  }
  return {
    start(script) {
      const run = async () => {
        const value = await script()
        if (value === undefined) return send("done")
        const body = stringify(value)
        if (body === undefined) throw new TypeError("The script must return a JSON value.")
        send("done", body)
      }
      run().catch((e) => send("error", describe(e)))
    },
    reply(id, ok, body) {
      const w = waiting.get(id)
      waiting.delete(id)
      if (ok) w.resolve(parse(body))
      else w.reject(new Error(parse(body)))
    },
  }
}`

/** One script, then this thread is ended from outside: nothing here is disposed of. */
async function serve(port: MessagePort) {
  const messages: ToWorker[] = []
  let handle = (msg: ToWorker) => void messages.push(msg)
  port.on("message", (msg: ToWorker) => handle(msg))

  // The variant with its WebAssembly inside the file: getQuickJS() looks for a .wasm beside a
  // module's URL, which a bundle does not have.
  const { newQuickJSWASMModuleFromVariant, newVariant } = await import("quickjs-emscripten-core")
  const { default: imported } = await import("@jitl/quickjs-singlefile-cjs-release-sync")
  // Bundled, a CommonJS default is still inside its module; newVariant's options are lost on that.
  const variant = (imported as unknown as { default?: typeof imported }).default ?? imported
  // The limit on memory is the WebAssembly memory's own maximum. QuickJS's setMemoryLimit cannot
  // see the size of what is allocated in this build, and lets large buffers through.
  const wasmMemory = new WebAssembly.Memory({ initial: 256, maximum: LIMITS.pages })
  const quickjs = await newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmMemory }))
  if (quickjs.getWasmMemory() !== wasmMemory) throw new Error("the sandbox's memory has no limit in this build")
  const runtime = quickjs.newRuntime()
  runtime.setMaxStackSize(LIMITS.stack)
  const vm = runtime.newContext()
  type Handle = typeof vm.undefined

  let used = 0
  let since = performance.now()
  let settled = false
  let waiting = 0
  const spent = () => used + performance.now() - since
  runtime.setInterruptHandler(() => spent() > LIMITS.cpuMs)

  const post = (msg: FromWorker) => void port.postMessage(msg)
  const finish = (msg: FromWorker) => {
    if (settled) return
    settled = true
    // The interrupt reaches an async function as an ordinary error: the clock says what it was.
    if (msg.type === "error" && spent() > LIMITS.cpuMs) return post({ type: "error", body: TOO_LONG })
    // With no memory left there may be none for the error either (it grows in steps: within 2 MB).
    if (msg.type === "error" && wasmMemory.buffer.byteLength > (LIMITS.pages - 32) * 65_536)
      return post({ type: "error", body: `${msg.body} The script ran out of memory (the limit is 64 MB).` })
    post(msg)
  }
  const failed = (error: Handle) => {
    const e = vm.dump(error) as { name?: string; message?: string } | undefined
    finish({ type: "error", body: e?.message ? `${e.name}: ${e.message}` : "The script failed." })
  }

  const send = vm.newFunction("send", (type, body, id) => {
    const text = body && vm.typeof(body) === "string" ? vm.getString(body) : undefined
    switch (vm.getString(type)) {
      case "call":
        if (settled) return
        waiting++
        return post({ type: "call", id: vm.getNumber(id!), body: text ?? "" })
      case "done":
        if (text !== undefined && text.length > LIMITS.output)
          return finish({ type: "error", body: `The script returned too much (the limit is ${LIMITS.output} characters of JSON). Return less.` })
        return finish({ type: "done", body: text })
      case "error":
        return finish({ type: "error", body: (text ?? "The script failed.").slice(0, 4_000) })
    }
  })
  const bridge = vm.unwrapResult(vm.callFunction(vm.unwrapResult(vm.evalCode(PRELUDE, "b42.js")), vm.undefined, send))
  const start = vm.getProp(bridge, "start")
  const reply = vm.getProp(bridge, "reply")

  handle = (msg) => {
    since = performance.now()
    if (msg.type === "run") {
      const script = vm.evalCode(`(async () => {${msg.code}\n})`, "script.js")
      if (script.error) failed(script.error)
      else {
        const started = vm.callFunction(start, vm.undefined, script.value)
        if (started.error) failed(started.error)
      }
    } else {
      waiting--
      const taken = vm.callFunction(reply, vm.undefined, vm.newNumber(msg.id), msg.ok ? vm.true : vm.false, vm.newString(msg.body))
      if (taken.error) failed(taken.error)
    }
    const ran = runtime.executePendingJobs()
    // A script that ran out of time may have left no error behind.
    if (spent() > LIMITS.cpuMs) finish({ type: "error", body: TOO_LONG })
    if (ran.error) failed(ran.error)
    if (!waiting) finish({ type: "error", body: "The script waits for something that never comes." })
    used = spent()
    post({ type: "idle" })
  }
  for (const msg of messages.splice(0)) handle(msg)
}

if (!isMainThread && parentPort && workerData?.b42 === "code-mode") void serve(parentPort)
