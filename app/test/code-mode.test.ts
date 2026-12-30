// Tests for main/code-mode.ts: what a script can ask for, what it gets back, and that it can
// neither reach out of its sandbox nor hold up whoever runs it. The scripts run in the real
// worker (dist/code-mode.cjs).
import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { CODE_MODE_HELP, executeCode, type VariantCommand } from "../src/main/code-mode"

const nothing = async () => null

/** Runs a script and keeps the commands it made. */
async function run(code: string, answer: (c: VariantCommand) => unknown = () => null) {
  const commands: VariantCommand[] = []
  const result = await executeCode(code, async (c) => {
    commands.push(c)
    return answer(c)
  })
  return { result, commands }
}

test("a script awaits commands and returns JSON", async () => {
  const { result, commands } = await run(
    `const all = await b42.variants.list("hero")
     for (const v of all) if (v.starred) await b42.variants.show(v.key, v.group)
     return { shown: all.filter(v => v.starred).map(v => v.label) } // the last line may be a comment`,
    (c) => (c.op === "list" ? [{ key: "a", label: "Café", starred: true, group: "hero" }, { key: "b", label: "B", starred: false, group: "hero" }] : undefined),
  )
  assert.deepEqual(result, { shown: ["Café"] })
  assert.deepEqual(commands, [{ op: "list", group: "hero" }, { op: "show", key: "a", group: "hero" }])
})

test("every method makes its command, with its defaults", async () => {
  const { commands } = await run(`const v = b42.variants
    await v.groups(); await v.list(); await v.show("a"); await v.star("a"); await v.star("a", false, "g")
    await v.remove("a", "g"); await v.restore("a"); await v.undo(); await v.undo("g"); await v.inspect("a", "g")
    await v.compare(); await v.compare(false, "g")`)
  assert.deepEqual(commands, [
    { op: "groups" }, { op: "list" }, { op: "show", key: "a" },
    { op: "star", key: "a", value: true }, { op: "star", key: "a", value: false, group: "g" },
    { op: "remove", key: "a", group: "g" }, { op: "restore", key: "a" },
    { op: "undo" }, { op: "undo", group: "g" }, { op: "inspect", key: "a", group: "g" },
    { op: "compare", value: true }, { op: "compare", value: false, group: "g" },
  ])
  for (const op of new Set(commands.map((c) => c.op))) assert.match(CODE_MODE_HELP, new RegExp(`\\b${op}\\(`))
})

test("wrong arguments throw in the script and are not passed on", async () => {
  for (const call of ["show()", "show(1)", "show('')", "show('x'.repeat(201))", "star('a', 'yes')", "compare('g')", "list(null)", "list({})", "show('a', 5)", "nope()"]) {
    const { result, commands } = await run(`try { await b42.variants.${call} } catch (e) { return e.message }`)
    assert.equal(typeof result, "string", call)
    assert.deepEqual(commands, [], call)
  }
})

test("a failed command can be caught, and fails the script when it is not", async () => {
  const no = async () => { throw new Error("No such variant") }
  assert.equal(await executeCode(`try { await b42.variants.show("x") } catch (e) { return e.message }`, no), "No such variant")
  await assert.rejects(executeCode(`await b42.variants.show("x")`, no), /No such variant/)
})

test("commands go one at a time, in order, and those not awaited are still made", async () => {
  let open = 0
  const seen: string[] = []
  const result = await executeCode(`for (const k of ["a", "b", "c"]) b42.variants.show(k); return 1`, async (c) => {
    assert.equal(++open, 1)
    await new Promise((r) => setTimeout(r, 10))
    open--
    seen.push(c.key!)
  })
  assert.equal(result, 1)
  assert.deepEqual(seen, ["a", "b", "c"])
})

test("only JSON comes back", async () => {
  assert.equal(await executeCode("", nothing), undefined)
  assert.equal(await executeCode("return null", nothing), null)
  for (const code of ["return () => 1", "return 1n", "const a = {}; a.a = a; return a"]) await assert.rejects(executeCode(code, nothing), /TypeError/, code)
})

test("errors say what and where", async () => {
  await assert.rejects(executeCode("let a = 1\nnull.x", nothing), /TypeError: .*\(line 2\)/)
  await assert.rejects(executeCode("return ][", nothing), /SyntaxError/)
  await assert.rejects(executeCode("throw 'plain'", nothing), /plain/)
  await assert.rejects(executeCode("await new Promise(() => {})", nothing), /never comes/)
})

test("there is no page and no Node in there", async () => {
  const names = ["process", "require", "module", "globalThis.window", "document", "fetch", "setTimeout", "WebAssembly", "Worker", "send", "console"]
  const code = `return [${names.map((n) => `typeof ${n}`).join(",")}]`
  assert.deepEqual(await executeCode(code, nothing), names.map(() => "undefined"))
  assert.equal(await executeCode(`return b42.variants.list.constructor("return typeof process")()`, nothing), "undefined")
  await assert.rejects(executeCode(`await import("node:fs")`, nothing))
  // Nothing is kept from one script to the next.
  await executeCode("globalThis.left = 1; Object.prototype.left = 1", nothing)
  assert.equal(await executeCode("return typeof left", nothing), "undefined")
  assert.equal(({} as { left?: unknown }).left, undefined)
})

test("endless scripts are stopped and this thread stays free", { concurrency: true }, async (t) => {
  const endless = {
    loop: "while (true) {}",
    caught: "while (true) { try { while (true) {} } catch {} }",
    promises: "while (true) await null",
    "after a call": "await b42.variants.groups(); while (true) {}",
    "a native loop": "[].indexOf.call({ length: 2 ** 53 - 1 }, 1)",
    regex: `/^(a+)+$/.test("a".repeat(40) + "b")`,
  }
  let last = performance.now()
  let gap = 0
  const tick = setInterval(() => {
    gap = Math.max(gap, performance.now() - last)
    last = performance.now()
  }, 20)
  try {
    await Promise.all(Object.entries(endless).map(([name, code]) =>
      t.test(name, () => assert.rejects(executeCode(code, nothing), /computed for too long/))))
  } finally {
    clearInterval(tick)
  }
  assert.ok(gap < 1_500, `this thread was held for ${Math.round(gap)} ms`)
})

test("memory, stack, calls and sizes are limited", async () => {
  for (const what of ["new Uint8Array(1e6)", "'x'.repeat(1e6) + i"])
    await assert.rejects(executeCode(`const a = []; for (let i = 0; i < 100; i++) a.push(${what}); return a.length`, nothing), /ran out of memory/, what)
  await assert.rejects(executeCode("const a = []; while (true) a.push({})", nothing), /ran out of memory/)
  await assert.rejects(executeCode("const f = () => f() + 1; f()", nothing), /stack/i)
  await assert.rejects(executeCode(`JSON.parse("[".repeat(1e6))`, nothing))
  await assert.rejects(executeCode(`return "x".repeat(70000)`, nothing), /returned too much/)
  await assert.rejects(executeCode(" ".repeat(70_000), nothing), /too long/)
  await assert.rejects(executeCode("await b42.variants.inspect('a')", async () => "x".repeat(300_000)), /too large/)
  let made = 0
  await assert.rejects(
    executeCode("while (true) try { await b42.variants.groups() } catch {}", async () => { made++ }),
    /too many calls/,
  )
  assert.equal(made, 100)
})

test("one script can tune a knob, check the selection and switch a state", async () => {
  const { result, commands } = await run(`
    const {knobs, canvas, states} = b42
    const [group] = await knobs.groups()
    const [control] = await knobs.list(group.group)
    await knobs.set(control.key, 0, group.group)
    await knobs.set("glow", false)
    await knobs.set("ink", "#111")
    const selected = await canvas.selection()
    const box = await canvas.measure()
    await canvas.styles()
    const colour = await canvas.styles("color")
    await knobs.reset()
    await states.groups()
    const [empty] = await states.list("feed")
    await states.show(empty.key, "feed")
    return [selected.elements[0].tag, box.elements[0].rect.w, colour.elements[0].styles.color, await states.inspect(empty.key, "feed")]
  `, c => ({
    "knobs.groups": [{ group: "hero" }], "knobs.list": [{ key: "blur" }],
    "canvas.selection": { elements: [{ tag: "button" }] }, "canvas.measure": { elements: [{ rect: { w: 128 } }] },
    "canvas.styles": { elements: [{ styles: { color: "rgb(17, 17, 17)" } }] }, "states.list": [{ key: "2" }], "states.inspect": { label: "Empty" },
  } as Record<string, unknown>)[c.op])
  assert.deepEqual(result, ["button", 128, "rgb(17, 17, 17)", { label: "Empty" }])
  assert.deepEqual(commands, [
    { op: "knobs.groups" }, { op: "knobs.list", group: "hero" },
    { op: "knobs.set", key: "blur", value: 0, group: "hero" },
    { op: "knobs.set", key: "glow", value: false }, { op: "knobs.set", key: "ink", value: "#111" },
    { op: "canvas.selection" }, { op: "canvas.measure" }, { op: "canvas.styles" },
    { op: "canvas.styles", key: "color" }, { op: "knobs.reset" }, { op: "states.groups" },
    { op: "states.list", group: "feed" }, { op: "states.show", key: "2", group: "feed" },
    { op: "states.inspect", key: "2", group: "feed" },
  ])
})

test("Canvas scripts preview, inspect and reset only the current selection", async () => {
  const { result, commands } = await run(`
    await b42.canvas.set("padding", "16px", "#other")
    const changes = await b42.canvas.diff()
    await b42.canvas.reset()
    return changes
  `, c => c.op === "canvas.diff" ? { changed: true } : null)
  assert.deepEqual(result, { changed: true })
  assert.deepEqual(commands, [
    { op: "canvas.set", key: "padding", value: "16px" },
    { op: "canvas.diff" }, { op: "canvas.reset" },
  ])
})

test("bad control values and unsupported operations do not reach the overlay", async () => {
  const { result, commands } = await run(`
    const {knobs, canvas, states} = b42
    const bad = [
      () => knobs.set("x"), () => knobs.set("x", NaN), () => knobs.set("x", Infinity),
      () => knobs.set("x", {}), () => knobs.set("x", "a".repeat(201)), () => knobs.reset([]),
      () => canvas.set("padding"), () => canvas.set("padding", 2), () => canvas.set("", "8px"),
      () => canvas.set("padding", "x".repeat(201)), () => canvas.set("padding", {}),
      () => canvas.styles(null), () => canvas.styles(""), () => canvas.edit(),
      () => states.remove("1"), () => states.inspect(), () => states.show(1)
    ]
    for (const attempt of bad) {
      try { await attempt() } catch { continue }
      return false
    }
    return true
  `)
  assert.equal(result, true)
  assert.deepEqual(commands, [])
})

test("the documented audit checks each viewport and restores it even on failure", async () => {
  const example = CODE_MODE_HELP.split("Example:\n")[1]!.split("\n\n")[0]!
  let width = 1024
  const answer = (c: VariantCommand) => {
    if (c.op === "viewport.set") width = Number(c.key)
    if (c.op === "viewport.reset") width = 1024
    if (c.op === "audit.run") return { width }
  }
  const { result } = await run(example, answer)
  assert.deepEqual(result, [320, 390, 768, 1440].map(width => ({ width })))
  assert.equal(width, 1024)
  await assert.rejects(run(example, c => {
    if (width === 390 && c.op === "audit.run") throw new Error("Page closed")
    return answer(c)
  }), /Page closed/)
  assert.equal(width, 1024)
})

test("viewport, audit, token and motion arguments cross the sandbox in order", async () => {
  const { commands } = await run(`
    const { viewport, audit, tokens, motion } = b42
    await viewport.current(); await viewport.set(390, 844); await audit.run("selection")
    await viewport.reset(); await viewport.compare(); await viewport.compare(false)
    await tokens.list(); await tokens.set("--accent", "#f80"); await tokens.diff()
    await tokens.reset("--accent"); await tokens.reset()
    await motion.list(); await motion.set("a", "duration", 250); await motion.set("a", "delay", 0)
    await motion.set("a", "easing", "ease-in"); await motion.play("a"); await motion.diff()
    await motion.reset("a"); await motion.play(); await motion.reset()
  `)
  assert.deepEqual(commands, [
    { op: "viewport.current" }, { op: "viewport.set", key: "390", value: 844 }, { op: "audit.run", key: "selection" },
    { op: "viewport.reset" }, { op: "viewport.compare", value: true }, { op: "viewport.compare", value: false },
    { op: "tokens.list" }, { op: "tokens.set", key: "--accent", value: "#f80" }, { op: "tokens.diff" },
    { op: "tokens.reset", key: "--accent" }, { op: "tokens.reset" },
    { op: "motion.list" }, { op: "motion.set", key: "a", group: "duration", value: 250 },
    { op: "motion.set", key: "a", group: "delay", value: 0 }, { op: "motion.set", key: "a", group: "easing", value: "ease-in" },
    { op: "motion.play", key: "a" }, { op: "motion.diff" }, { op: "motion.reset", key: "a" },
    { op: "motion.play" }, { op: "motion.reset" },
  ])
})

test("invalid dimensions, scopes, token and motion arguments never reach the host", async () => {
  const { commands, result } = await run(`
    const { viewport, audit, tokens, motion } = b42
    for (const bad of [
      () => viewport.set(239), () => viewport.set(3841), () => viewport.set(320.1),
      () => viewport.set("320"), () => viewport.set(320, null), () => viewport.set(320, 5000),
      () => viewport.compare("true"), () => audit.run("#selector"), () => tokens.set("", "red"),
      () => tokens.set("--brand", {}), () => tokens.reset(null), () => motion.play(1),
      () => motion.set("a", "duration", "10s"), () => motion.set("a", "easing", 5),
      () => motion.set("a", "duration", Infinity), () => motion.set("a", "script", 1)
    ]) {
      try { await bad() } catch { continue }
      return false
    }
    return true
  `)
  assert.equal(result, true)
  assert.deepEqual(commands, [])
})

/** Runs a program with Code Mode's own file, on which a process must end by itself. */
function program(dir: string, code: string) {
  const file = path.join(dir, "code-mode.cjs")
  fs.copyFileSync(path.join(__dirname, "..", "code-mode.cjs"), file)
  const { status, signal, stdout, stderr } = spawnSync(process.execPath, ["-e", `const { executeCode } = require(${JSON.stringify(file)}); ${code}`], { encoding: "utf8", timeout: 20_000 })
  return { status, signal, stdout: stdout.trim(), stderr }
}

test("the spare worker keeps no process alive, and one that fails before it has a script ends nothing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "b42-spare-"))
  try {
    assert.deepEqual(program(dir, `executeCode("return 1", async () => null).then(console.log)`), { status: 0, signal: null, stdout: "1", stderr: "" })
    // Only the second worker, the first script's spare, fails as it starts.
    const failing = `
      const fs = require("node:fs"), file = ${JSON.stringify(path.join(dir, "code-mode.cjs"))}
      fs.renameSync(file, file + ".real.cjs")
      fs.writeFileSync(file, 'if (require("node:worker_threads").threadId === 2) throw new Error("no spare"); require(__filename + ".real.cjs")')
      ;(async () => {
        const first = await executeCode("return 1", async () => null)
        await new Promise((r) => setTimeout(r, 1000))
        console.log(first, await executeCode("return 2", async () => null))
      })()`
    assert.deepEqual(program(dir, failing), { status: 0, signal: null, stdout: "1 2", stderr: "" })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
