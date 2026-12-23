// Code Mode: runs a short script an agent wrote against the page's variants, and gives back what
// it returns. The script runs in QuickJS (WebAssembly), which has no page, no Node, no network and
// no timers: only the language and `b42`. Each call of `b42` leaves as JSON, is checked here, and
// goes to `invoke`.
//
// QuickJS runs in a worker thread of its own, a fresh one per script. Its interrupt handler ends
// ordinary code that runs too long, but it is not asked inside a native loop
// (`[].indexOf.call({ length: 2 ** 53 })`), and very deep JSON overflows the stack of the thread
// it runs in. Ending the thread is the one stop that always works.
//
// This same file, built as dist/code-mode.cjs, is what the worker runs (the end of the file).
import fs from "node:fs"
import path from "node:path"
import { isMainThread, parentPort, Worker, workerData, type MessagePort } from "node:worker_threads"

export type VariantCommand = { op: string; group?: string; key?: string; value?: boolean }

export const CODE_MODE_HELP = `Run a short JavaScript script to look at and work the design variants on the page open in Bicycle42. The code is the body of an async function: use await, and return a JSON value.

b42.variants (all async; group may be left out when the page has one group):
  groups()                          the groups on the page
  list(group?)                      [{ key, label, starred, removed, original, selected, group }]
  show(key, group?)                 show this variant on the page
  star(key, value = true, group?)   star it, or take the star off with false
  remove(key, group?)               take it out of the choice
  restore(key, group?)              bring a removed one back
  undo(group?)                      undo the last change
  inspect(key, group?)              details of one variant
  compare(value = true, group?)     open the side-by-side view, or close it with false

Example:
  const all = await b42.variants.list()
  const left = all.filter(v => !v.removed && !v.original)
  for (const v of left) if (!v.starred) await b42.variants.remove(v.key, v.group)
  return left.filter(v => v.starred).map(v => v.label)

Await every call. A failed call throws. There is no DOM, network, files, timers, imports or console. Limits: 100 calls, 2 s of computing, 64 MB of memory, 60 s in all, 64 KB returned.`

const LIMITS = {
  code: 64 * 1024,
  calls: 100,
  /** Characters of JSON one call may give the script. */
  reply: 256 * 1024,
  /** Characters of JSON the script may return. */
  output: 64 * 1024,
  /** A name of a group or a variant. */
  name: 200,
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

const NEEDS: Record<string, { key?: true; value?: true }> = {
  groups: {},
  list: {},
  show: { key: true },
  star: { key: true, value: true },
  remove: { key: true },
  restore: { key: true },
  undo: {},
  inspect: { key: true },
  compare: { value: true },
}

/** What the script asked for, checked and copied field by field: the sandbox's word is not taken. */
function readCommand(body: string): VariantCommand {
  const raw = JSON.parse(body) as Record<string, unknown>
  const op = raw.op
  if (typeof op !== "string" || !Object.hasOwn(NEEDS, op)) throw new Error("There is no such command.")
  const needs = NEEDS[op]!
  const name = (field: "key" | "group") => {
    const v = raw[field]
    if (typeof v !== "string" || !v || v.length > LIMITS.name)
      throw new Error(`b42.variants.${op}: ${field} must be a text of 1 to ${LIMITS.name} characters.`)
    return v
  }
  const command: VariantCommand = { op }
  if (needs.key) command.key = name("key")
  if (needs.value) {
    if (typeof raw.value !== "boolean") throw new Error(`b42.variants.${op}: value must be true or false.`)
    command.value = raw.value
  }
  if (op !== "groups" && raw.group !== undefined) command.group = name("group")
  return command
}

const said = (err: unknown) => (err instanceof Error ? err.message : String(err))

/** dist/code-mode.cjs: beside the bundle this is part of, or above it for the tests. */
function workerFile() {
  const found = [path.join(__dirname, "code-mode.cjs"), path.join(__dirname, "..", "code-mode.cjs")].find((f) => fs.existsSync(f))
  if (!found) throw new Error("Code Mode's worker (code-mode.cjs) is missing from this build.")
  return found
}

/** Runs the script and gives back the JSON value it returned (undefined when it returned nothing).
 *  Commands reach `invoke` one at a time, in the order they were asked for. */
export async function executeCode(code: string, invoke: (command: VariantCommand) => Promise<unknown>): Promise<unknown> {
  if (typeof code !== "string") throw new Error("The script must be text.")
  if (code.length > LIMITS.code) throw new Error(`The script is too long (the limit is ${LIMITS.code} characters).`)
  const worker = new Worker(workerFile(), {
    workerData: { b42: "code-mode" },
    env: {},
    execArgv: [],
    // A stray write there would go into the MCP server's stdout, which is its protocol.
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 16 },
  })

  let over = false
  let calls = 0
  let running = 0
  let queue: Promise<void> = Promise.resolve()
  let watchdog: NodeJS.Timeout | undefined
  let deadline: NodeJS.Timeout | undefined

  try {
    return await new Promise<unknown>((resolve, reject) => {
      const fail = (message: string) => reject(new Error(message))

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
          reply = JSON.stringify(await invoke(readCommand(body))) ?? "null"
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
    })
  } finally {
    over = true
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
  const call = (op, key, value, group) => new Promise((resolve, reject) => {
    const body = stringify({ op, key, value, group })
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
  Object.defineProperty(globalThis, "b42", { value: Object.freeze({ variants }), enumerable: true })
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
