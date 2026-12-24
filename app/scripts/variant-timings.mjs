// Prints how long the last /variants notes took (src/main/variant-timing.ts), newest last.
//
//   node scripts/variant-timings.mjs [--json]
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const config = process.platform === "darwin" ? path.join(os.homedir(), "Library/Application Support")
  : process.platform === "win32" ? process.env.APPDATA : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")
const file = path.join(process.env.BICYCLE42_DATA || path.join(config, "bicycle42"), "variant-timings.jsonl")

let text
try {
  text = fs.readFileSync(file, "utf8")
} catch (err) {
  if (err.code !== "ENOENT") throw err
  console.error(`No /variants note has been timed yet (${file}).`)
  process.exit(1)
}
if (process.argv.includes("--json")) process.stdout.write(text)
else {
  const s = (ms) => (ms === undefined ? "–" : `${(ms / 1000).toFixed(1)} s`)
  console.table(text.split("\n").filter(Boolean).map((l) => JSON.parse(l)).map((t) => ({
    at: t.at.slice(0, 19).replace("T", " "),
    agent: t.agent,
    hmr: t.hmr,
    sent: s(t.sent),
    "first visible": s(t.firstVisible),
    "all five": s(t.allAvailable),
    validated: s(t.validated),
    done: s(t.done),
    outcome: t.outcome,
    variants: t.variants,
    reloads: t.reloads,
    flags: t.flags.join(" "),
  })))
}
