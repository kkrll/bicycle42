// Both the sandbox and the app check the same small set of commands. Keep
// this module independent of the worker and its WebAssembly runtime.
export type VariantCommand = { op: string; group?: string; key?: string; value?: boolean | string | number }

const MAX_NAME = 200
const NEEDS: Record<string, { key?: true | "optional"; value?: true | "knob" | "css" }> = {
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
  "canvas.selection": {},
  "canvas.measure": {},
  "canvas.set": { key: true, value: "css" },
  "canvas.diff": {},
  "canvas.reset": {},
  "canvas.styles": { key: "optional" },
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
  if (needs.key === true || (needs.key === "optional" && raw.key !== undefined)) command.key = name("key")
  if (needs.value === "css") command.value = name("value")
  else if (needs.value === "knob") {
    const v = raw.value
    if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= MAX_NAME))
      command.value = v
    else throw new Error("b42.knobs.set: expected a number, boolean or short string.")
  } else if (needs.value) {
    if (typeof raw.value !== "boolean") throw new Error(`b42.${method}: value must be true or false.`)
    command.value = raw.value
  }
  if (!method.endsWith(".groups") && !method.startsWith("canvas.") && raw.group !== undefined) command.group = name("group")
  return command
}
