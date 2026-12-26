// The conversation's pictures by address (src/main/pictures.ts): what the window's <img> gets
// for a `b42-img:` URL.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { createPictures, type PictureSource } from "../src/main/pictures"

const b64 = (text: string) => Buffer.from(text).toString("base64")
const body = async (r: Response) => Buffer.from(await r.arrayBuffer()).toString()
const folder = () => fs.mkdtempSync(path.join(os.tmpdir(), "b42-pictures-"))

test("a named picture is served from the bytes it was named with, decoded once; the type is the message's", async () => {
  const pictures = createPictures({ dir: folder() })
  const url = pictures.name({ session: "ses_1", message: "msg_A", file: 2 }, "image/jpeg", b64("area"))
  assert.equal(url, "b42-img://pic/ses_1/msg_A/2")
  for (let i = 0; i < 3; i++) {
    const r = await pictures.serve(url)
    assert.equal(r.status, 200)
    assert.equal(r.headers.get("content-type"), "image/jpeg")
    assert.match(r.headers.get("cache-control") ?? "", /immutable/)
    assert.equal(await body(r), "area")
  }
})

test("a picture named without its bytes comes from the app's own file", async () => {
  const pictures = createPictures({ dir: folder(), local: async (src: PictureSource) => (src.message === "msg_note" && src.file === 0 ? Buffer.from("from disk") : undefined) })
  const note = pictures.name({ session: "s", message: "msg_note", file: 0 }, "image/jpeg")
  assert.equal(await body(await pictures.serve(note)), "from disk")
  const unknown = pictures.name({ session: "s", message: "msg_other", file: 1 }, "image/png")
  assert.equal((await pictures.serve(unknown)).status, 404)
})

test("a picture pushed out of the memory cache is written where it is still served from, and clear() removes that folder", async () => {
  const dir = folder()
  // Room for one picture of 100 bytes (136 in base64): the next one pushes the first out.
  const pictures = createPictures({ dir, maxBytes: 200 })
  const first = pictures.name({ session: "s", message: "msg_1", file: 0 }, "image/png", b64("1".repeat(100)))
  const second = pictures.name({ session: "s", message: "msg_2", file: 0 }, "image/png", b64("2".repeat(100)))
  assert.equal(await body(await pictures.serve(second)), "2".repeat(100))
  // The folder is made when the first picture leaves, and holds it.
  assert.equal(await body(await pictures.serve(first)), "1".repeat(100))
  assert.ok(fs.existsSync(dir) && fs.readdirSync(dir).length > 0)
  pictures.clear()
  assert.equal(fs.existsSync(dir), false, "the folder goes with them")
  assert.equal((await pictures.serve(first)).status, 404)
})

test("anything not named is refused: other addresses, other hosts and schemes, a path out, a type that is not a picture", async () => {
  const pictures = createPictures({ dir: folder() })
  const ok = pictures.name({ session: "ses_1", message: "msg_A", file: 0 }, "image/jpeg", b64("x"))
  const html = pictures.name({ session: "ses_1", message: "msg_A", file: 1 }, "text/html", b64("<script>"))
  assert.equal((await pictures.serve(ok)).status, 200)
  for (const url of [
    "b42-img://pic/ses_1/msg_A/1",
    "b42-img://pic/ses_1/msg_A/3",
    "b42-img://pic/ses_2/msg_A/0",
    "b42-img://pic/ses_1/msg_A/0/..",
    "b42-img://pic/../../etc/passwd",
    "b42-img://pic/ses_1/msg_A/0?x=1",
    "b42-img://other/ses_1/msg_A/0",
    "file:///etc/passwd",
    "https://pic/ses_1/msg_A/0",
    "b42-img://pic/",
    "not a url",
    html,
  ])
    assert.ok([400, 404].includes((await pictures.serve(url)).status), url)
  pictures.clear()
  assert.equal((await pictures.serve(ok)).status, 404, "forgotten with another server")
})

test("ids with odd characters are one path segment each", async () => {
  const pictures = createPictures({ dir: folder() })
  const url = pictures.name({ session: "ses/1", message: "msg A?#", file: 0 }, "image/jpeg", b64("odd"))
  assert.equal(url, "b42-img://pic/ses%2F1/msg%20A%3F%23/0")
  assert.equal(await body(await pictures.serve(url)), "odd")
})
