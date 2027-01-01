// Both the sandbox and the app check the same small set of commands. Keep
// this module independent of the worker and its WebAssembly runtime.
// (shared/flow.ts is as independent.)
import { readFlow, type Flow } from "../shared/flow"

export type VariantCommand = { op: string; group?: string; key?: string; value?: boolean | string | number; map?: Flow }

const MAX_NAME = 200
/** Bytes of JSON a flow's map may be: under what one command may (variant-bridge.ts). */
const MAX_MAP = 200 * 1024
const dimension = (n: unknown) => typeof n === "number" && Number.isInteger(n) && n >= 240 && n <= 3840
const NEEDS: Record<string, { key?: true | "optional"; value?: true | "knob" | "css"; map?: true }> = {
  groups: {},
  list: {},
  show: { key: true },
  star: { key: true, value: true },
  remove: { key: true },
  restore: { key: true },
  undo: {},
  inspect: { key: true },
  compare: { value: true },
  "states.groups": {},
  "states.list": {},
  "states.show": { key: true },
  "states.inspect": { key: true },
  "knobs.groups": {},
  "knobs.list": {},
  "knobs.set": { key: true, value: "knob" },
  "knobs.reset": {},
  "viewport.current": {},
  "viewport.set": { key: true },
  "viewport.reset": {},
  "viewport.compare": { value: true },
  "audit.run": { key: "optional" },
  "tokens.list": { key: "optional" },
  "tokens.set": { key: true, value: "css" },
  "tokens.diff": { key: "optional" },
  "tokens.reset": { key: "optional" },
  "motion.list": {},
  "motion.set": { key: true },
  "motion.diff": {},
  "motion.play": { key: "optional" },
  "motion.reset": { key: "optional" },
  "canvas.selection": {},
  "canvas.measure": {},
  "canvas.set": { key: true, value: "css" },
  "canvas.diff": {},
  "canvas.reset": {},
  "canvas.styles": { key: "optional" },
  "flow.get": {},
  "flow.set": { map: true },
}

/** What the script asked for, checked and copied field by field: the sandbox's word is not taken. */
export function readCommand(body: string): VariantCommand {
  const raw = JSON.parse(body) as Record<string, unknown>
  const op = raw.op
  if (typeof op !== "string" || !Object.hasOwn(NEEDS, op)) throw new Error("There is no such command.")
  const needs = NEEDS[op]!
  const method = op.includes(".") ? op : `variants.${op}`
  const name = (field: "key" | "group" | "value") => {
    const v = raw[field]
    if (typeof v !== "string" || !v || v.length > MAX_NAME)
      throw new Error(`b42.${method}: ${field} must be a text of 1 to ${MAX_NAME} characters.`)
    return v
  }
  const command: VariantCommand = { op }
  if (needs.map) {
    command.map = readFlow(raw.map)
    if (Buffer.byteLength(JSON.stringify(command.map)) > MAX_MAP) throw new Error("The flow was not taken: it is too large. Say less in each step.")
  }
  if (needs.key === true || (needs.key === "optional" && raw.key !== undefined)) command.key = name("key")
  if (op === "viewport.set") {
    if (!/^\d{3,4}$/.test(command.key!) || !dimension(Number(command.key)) || (raw.value !== undefined && !dimension(raw.value)))
      throw new Error("b42.viewport.set: use whole pixel dimensions from 240 to 3840.")
    if (typeof raw.value === "number") command.value = raw.value
  } else if (op === "audit.run") {
    if (command.key !== undefined && command.key !== "page" && command.key !== "selection")
      throw new Error('b42.audit.run: use "page" or "selection".')
  } else if (op === "motion.set") {
    command.group = name("group")
    if (command.group === "easing") command.value = name("value")
    else if ((command.group === "duration" || command.group === "delay") && typeof raw.value === "number" && Number.isFinite(raw.value))
      command.value = raw.value
    else throw new Error("b42.motion.set: use duration or delay in milliseconds, or easing as text.")
  } else if (needs.value === "css") command.value = name("value")
  else if (needs.value === "knob") {
    const v = raw.value
    if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= MAX_NAME))
      command.value = v
    else throw new Error("b42.knobs.set: expected a number, boolean or short string.")
  } else if (needs.value) {
    if (typeof raw.value !== "boolean") throw new Error(`b42.${method}: value must be true or false.`)
    command.value = raw.value
  }
  if (/^(variants|states|knobs)\./.test(method) && !method.endsWith(".groups") && raw.group !== undefined)
    command.group = name("group")
  return command
}
