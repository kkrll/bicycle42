// A note's pictures on disk: the area as it was when the note was made ("before") and the same
// area once the agent was done ("after"). They are not in the review file, which is read whole
// and written on every change; a picture is read when the note is looked at.
//
//   <dir>/shots/<hash of the note's id>-before.jpg | -after.jpg
//
// And the whole page before and after the turn a note finished in, written once for every note
// that finished in that turn: each note points to the pair, and the pair goes with the last note
// that points to it.
//
//   <dir>/shots/turns/<turn>/before.jpg | after.jpg | notes/<hash of a note's id>
//   <dir>/shots/<hash of the note's id>-turn    (the pair's name)
//
// Notes from before that kept their own copy (-page-before.jpg, -page-after.jpg) are still read.
//
// The id is the page's own word, so it never becomes a file name itself. Writes go off the main
// thread, one at a time per note, so a picture dropped while it is being written stays dropped.
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { createQueue } from "./queue"

/** The note's area (before, after). */
export type Which = "before" | "after"
export type Shots = {
  /** `uri` is a JPEG data URI. Resolves false when it could not be written. */
  save(id: string, which: Which, uri: string): Promise<boolean>
  /** The whole page before and after a turn (JPEG data URIs), written once for all of `ids`, the
   *  notes that finished in it. Resolves false when it could not be written. */
  saveTurn(ids: string[], before: string, after: string): Promise<boolean>
  /** Data URIs of the pictures there are: the area's, or with `page` the whole page's. */
  read(id: string, page?: "page"): Promise<{ before?: string; after?: string }>
  /** One picture's JPEG bytes, or undefined when there is none. */
  bytes(id: string, which: Which): Promise<Buffer | undefined>
  /** The note's pictures, and its turn's pair once no other note points to it. */
  drop(id: string): Promise<void>
  /** Resolves when everything asked so far is done. */
  idle(): Promise<void>
}

const PREFIX = "data:image/jpeg;base64,"

export function createShots(dir: string, log: (level: "warn", msg: string, data?: unknown) => void = () => undefined): Shots {
  const folder = path.join(dir, "shots")
  const hash = (id: string) => crypto.createHash("sha1").update(id).digest("hex")
  const file = (id: string, which: Which | "page-before" | "page-after") => path.join(folder, `${hash(id)}-${which}.jpg`)
  const link = (id: string) => path.join(folder, `${hash(id)}-turn`)
  const turns = path.join(folder, "turns")
  const queue = createQueue()
  /** Every turn's pair is written, read and dropped under this one key: a pair is shared. */
  const TURNS = "\0turns"
  /** The pair a note points to (its folder), if any. */
  const pairOf = async (id: string) => {
    const name = (await fs.promises.readFile(link(id), "utf8").catch(() => "")).trim()
    return /^[0-9a-f]{32}$/.test(name) ? path.join(turns, name) : undefined
  }
  /** The note no longer points to its pair; the pair goes when no note does. Under TURNS. */
  const unlink = async (id: string) => {
    const pair = await pairOf(id)
    await fs.promises.rm(link(id), { force: true }).catch(() => undefined)
    if (!pair) return
    await fs.promises.rm(path.join(pair, "notes", hash(id)), { force: true }).catch(() => undefined)
    const left = await fs.promises.readdir(path.join(pair, "notes")).catch(() => [])
    if (!left.length) await fs.promises.rm(pair, { recursive: true, force: true }).catch(() => undefined)
  }
  return {
    save(id, which, uri) {
      if (!uri.startsWith(PREFIX)) return Promise.resolve(false)
      const bytes = Buffer.from(uri.slice(PREFIX.length), "base64")
      return queue.run(id, async () => {
        try {
          await fs.promises.mkdir(folder, { recursive: true })
          await fs.promises.writeFile(file(id, which), bytes)
          return true
        } catch (err) {
          log("warn", "can't save a note's picture", String(err))
          return false
        }
      })
    },
    saveTurn(ids, before, after) {
      if (!ids.length || !before.startsWith(PREFIX) || !after.startsWith(PREFIX)) return Promise.resolve(false)
      const bytes = { before: Buffer.from(before.slice(PREFIX.length), "base64"), after: Buffer.from(after.slice(PREFIX.length), "base64") }
      return queue.run(TURNS, async () => {
        const name = crypto.randomBytes(16).toString("hex")
        const pair = path.join(turns, name)
        try {
          await fs.promises.mkdir(path.join(pair, "notes"), { recursive: true })
          await fs.promises.writeFile(path.join(pair, "before.jpg"), bytes.before)
          await fs.promises.writeFile(path.join(pair, "after.jpg"), bytes.after)
          for (const id of ids) {
            // A note points to one pair: one it pointed to before lets go of it.
            await unlink(id)
            await fs.promises.writeFile(path.join(pair, "notes", hash(id)), "")
            await fs.promises.writeFile(link(id), name)
          }
          return true
        } catch (err) {
          log("warn", "can't save the page's pictures of a turn", String(err))
          for (const id of ids) await unlink(id)
          await fs.promises.rm(pair, { recursive: true, force: true }).catch(() => undefined)
          return false
        }
      })
    },
    read(id, page) {
      const read = async (at: (which: Which) => string | undefined) => {
        const out: { before?: string; after?: string } = {}
        for (const which of ["before", "after"] as const) {
          // None taken, when it is not there.
          const where = at(which)
          const bytes = where && (await fs.promises.readFile(where).catch(() => undefined))
          if (bytes) out[which] = PREFIX + bytes.toString("base64")
        }
        return out
      }
      if (!page) return queue.run(id, () => read((which) => file(id, which)))
      return queue.run(TURNS, async () => {
        const pair = await pairOf(id)
        return read((which) => (pair ? path.join(pair, `${which}.jpg`) : file(id, `page-${which}`)))
      })
    },
    bytes(id, which) {
      return queue.run(id, () => fs.promises.readFile(file(id, which)).catch(() => undefined))
    },
    async drop(id) {
      await Promise.all([
        queue.run(id, async () => {
          for (const which of ["before", "after", "page-before", "page-after"] as const) await fs.promises.rm(file(id, which), { force: true }).catch(() => undefined)
        }),
        queue.run(TURNS, () => unlink(id)),
      ])
    },
    idle: () => queue.idle(),
  }
}
