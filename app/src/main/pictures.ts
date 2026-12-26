// The pictures of a conversation, served to the window by address instead of carried in it.
//
// A message's screenshots arrive from the server as base64 inside the message list. Sent on to
// the window as data URLs they made every re-read of a conversation tens of megabytes to clone
// (150 notes: 49 MB, 84–100 ms), and the window kept them all. Now each picture is named by an
// address, `b42-img://pic/<conversation>/<message>/<file>`, and the window's <img> asks for it
// here (`protocol.handle` in index.ts, the app window's session only: the page under review
// cannot reach it). The bytes come from the note's own picture on disk when the app has it, else
// from the base64 the message list brought, decoded once and kept in a bounded cache. What that
// cache pushes out is written to a folder of the app's own and served from there, so a picture
// scrolled back to long after it came is still there. The folder goes with clear(): another agent
// (its conversations are not these), or the app's end.
//
// No electron: the handler takes a URL and answers a Response, so it is tested in plain Node.
import fs from "node:fs"
import path from "node:path"

export const SCHEME = "b42-img"
const HOST = "pic"

/** Where a picture is: the conversation, the message (or queued item), and the file's place in
 *  the message's list of files. */
export type PictureSource = { session: string; message: string; file: number }

/** Names a message's picture for the window (`Pictures.name`). Without one, a picture goes to
 *  the window as a data URL. */
export type NamePicture = (src: PictureSource, mime: string, data?: string) => string

export type Pictures = {
  /** The address the window shows the picture by. `data` (base64), when given, is kept a while,
   *  so showing it needs no trip to the disk. */
  name(src: PictureSource, mime: string, data?: string): string
  /** The answer to a request for an address; anything not named here is refused. */
  serve(url: string): Promise<Response>
  /** Forgets everything, and removes the folder what left memory was written in. */
  clear(): void
}

type Options = {
  /** Where the pictures that leave memory are written: a folder for nothing else, made when the
   *  first one leaves. (Not in the system's tmp, which on many a Linux is memory as well.) */
  dir: string
  /** The picture from the app's own files, when it has it. */
  local?(src: PictureSource): Promise<Buffer | undefined>
  /** Bytes of pictures kept in memory, decoded or not. What leaves goes to `dir`. */
  maxBytes?: number
  /** Addresses remembered. Each is a few dozen bytes; the oldest are forgotten first. */
  maxKnown?: number
}

const IMAGE_MIME = /^image\/(png|jpeg|webp|gif)$/

const keyOf = (src: PictureSource) => `${encodeURIComponent(src.session)}/${encodeURIComponent(src.message)}/${src.file}`

export function createPictures(opts: Options): Pictures {
  const maxBytes = opts.maxBytes ?? 64 * 1024 * 1024
  const maxKnown = opts.maxKnown ?? 20_000
  /** Every address handed out, oldest first: what it is and its type. */
  const known = new Map<string, { src: PictureSource; mime: string }>()
  /** The bytes, least recently used first: base64 until first shown, then decoded. */
  const cache = new Map<string, string | Buffer>()
  let bytes = 0
  /** Requests under way, so two looks at one picture do one read. */
  const loading = new Map<string, Promise<Buffer | undefined>>()
  /** What left memory, by address: its file in `dir`, named by this app's own counter. */
  const spilled = new Map<string, string>()
  let made = false
  let files = 0

  const size = (v: string | Buffer) => v.length

  /** A picture leaving memory is written whole before it is forgotten, so a look at it meanwhile
   *  finds it, here or in the cache. */
  function spill(key: string, value: string | Buffer) {
    // Read back from its file, and leaving again: a picture never changes.
    if (spilled.has(key)) return
    try {
      if (!made) {
        // What a run that ended badly left there goes first.
        fs.rmSync(opts.dir, { recursive: true, force: true })
        fs.mkdirSync(opts.dir, { recursive: true, mode: 0o700 })
        made = true
      }
      const file = path.join(opts.dir, `p${++files}`)
      fs.writeFileSync(file, typeof value === "string" ? Buffer.from(value, "base64") : value, { mode: 0o600 })
      spilled.set(key, file)
    } catch {
      // No folder to write in: the picture is the conversation's again on its next read.
    }
  }

  function forget(key: string) {
    const old = cache.get(key)
    if (old !== undefined) (bytes -= size(old)), cache.delete(key)
    const file = spilled.get(key)
    if (file !== undefined) {
      spilled.delete(key)
      fs.rmSync(file, { force: true })
    }
  }

  function keep(key: string, value: string | Buffer) {
    const old = cache.get(key)
    if (old !== undefined) (bytes -= size(old)), cache.delete(key)
    if (size(value) > maxBytes) return
    cache.set(key, value)
    bytes += size(value)
    for (const [k, v] of cache) {
      if (bytes <= maxBytes) break
      cache.delete(k)
      bytes -= size(v)
      spill(k, v)
    }
  }

  /** What left memory, read back from the folder and kept again. */
  function fromDisk(key: string): Buffer | undefined {
    const file = spilled.get(key)
    if (file === undefined) return undefined
    try {
      const value = fs.readFileSync(file)
      keep(key, value)
      return value
    } catch {
      spilled.delete(key)
      return undefined
    }
  }

  async function load(src: PictureSource): Promise<Buffer | undefined> {
    return opts.local?.(src).catch(() => undefined)
  }

  const refuse = (status: number) => new Response(null, { status })

  return {
    name(src, mime, data) {
      const key = keyOf(src)
      known.delete(key)
      known.set(key, { src, mime })
      for (const k of known.keys()) {
        if (known.size <= maxKnown) break
        known.delete(k)
        forget(k)
      }
      if (data !== undefined && !cache.has(key)) keep(key, data)
      return `${SCHEME}://${HOST}/${key}`
    },

    async serve(url) {
      let key: string
      try {
        const u = new URL(url)
        if (u.protocol !== `${SCHEME}:` || u.host !== HOST || u.search || u.hash) return refuse(404)
        key = u.pathname.slice(1)
      } catch {
        return refuse(400)
      }
      const entry = known.get(key)
      if (!entry || !IMAGE_MIME.test(entry.mime)) return refuse(404)
      let value = cache.get(key)
      if (typeof value === "string") {
        // Decoded once, on the first look; what is kept from then on is the bytes.
        value = Buffer.from(value, "base64")
        keep(key, value)
      } else if (value) keep(key, value)
      else if (!(value = fromDisk(key))) {
        let pending = loading.get(key)
        if (!pending) {
          pending = load(entry.src).finally(() => loading.delete(key))
          loading.set(key, pending)
        }
        value = await pending
      }
      if (!value) return refuse(404)
      return new Response(new Uint8Array(value), {
        headers: {
          "Content-Type": entry.mime,
          "Content-Length": String(value.length),
          // A message's files never change: the same address is always the same picture.
          "Cache-Control": "private, max-age=31536000, immutable",
        },
      })
    },

    clear() {
      known.clear()
      cache.clear()
      spilled.clear()
      bytes = 0
      if (!made) return
      made = false
      try {
        fs.rmSync(opts.dir, { recursive: true, force: true })
      } catch {
        // The next run's first picture to leave memory clears it away.
      }
    },
  }
}
