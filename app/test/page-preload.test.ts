// The page's preload (src/page-preload.ts) holds the overlay's places in line before the page's
// first script, by a list of its own: the overlay's code is not there yet to say them.
//
//   node scripts/build.mjs --unit && node --test dist/test/page-preload.test.cjs
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"

const read = (file: string) => fs.readFileSync(path.join(__dirname, "../../..", file), "utf8")
/** The strings in the list `name` is given in a file. */
function list(file: string, name: string) {
  const body = new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(read(file))?.[1]
  assert.ok(body, `${name} is in ${file}`)
  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]!)
}

test("every event the overlay has to hear before the page has its place held by the preload", () => {
  const first = list("app/src/page-preload.ts", "FIRST")
  const needed = [...list("overlay/src/input.js", "TYPED_IN_OURS"), ...list("overlay/src/hover.js", "KEPT")]
  for (const file of ["overlay/src/page.js", "overlay/src/motion/source.js"]) needed.push(/^window\.addEventListener\(\s*"([^"]+)"/m.exec(read(file))![1]!)
  assert.deepEqual([...first].sort(), needed.sort())
})
