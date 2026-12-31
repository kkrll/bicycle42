// What changed between a turn's pictures (src/renderer/changes.ts), worked out once per pair.
//
//   node scripts/build.mjs --tests && node --test dist/test/changes.test.cjs
import assert from "node:assert/strict"
import { test } from "node:test"
import { changesCache, cssSize, type Changes, type Mark } from "../src/renderer/changes"

test("Changes is worked out once per pair: a second switch to it reads and compares nothing", async () => {
  let reads = 0
  let diffs = 0
  const img = { width: 1, height: 1, data: new Uint8ClampedArray(4) } as unknown as ImageData
  const changes = changesCache<{ before: string; after: string }>(
    async () => (reads++, { before: img, after: img }),
    (): Changes => (diffs++, { share: 0.25, image: img }),
  )
  const pair = { before: "data:b", after: "data:a" }
  const red: Mark = [229, 72, 77]
  assert.equal((await changes(pair, red)).share, 0.25)
  assert.equal((await changes(pair, red)).share, 0.25)
  assert.deepEqual([reads, diffs], [1, 1])
  // Another pair is its own; another colour of the mark (the theme changed) draws again.
  await changes({ ...pair }, red)
  await changes(pair, [0, 0, 255])
  assert.deepEqual([reads, diffs], [3, 3])
})

test("a pair that could not be read is tried again", async () => {
  let reads = 0
  const changes = changesCache<object>(async () => {
    reads++
    throw new Error("The picture could not be read.")
  })
  const pair = {}
  await assert.rejects(changes(pair, [1, 2, 3]))
  await assert.rejects(changes(pair, [1, 2, 3]))
  assert.equal(reads, 2)
})

test("the difference is worked out at most 1440 px wide, and never brought down twice", () => {
  assert.deepEqual(cssSize({ width: 1440, height: 900 }), { width: 1440, height: 900 }, "a turn's picture, kept at 1440, as it is")
  assert.deepEqual(cssSize({ width: 2880, height: 1800 }), { width: 1440, height: 900 }, "an older one, kept at the screen's pixels")
  assert.deepEqual(cssSize({ width: 390, height: 844 }), { width: 390, height: 844 }, "never larger than the pictures")
})
