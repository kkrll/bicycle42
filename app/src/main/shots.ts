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
//
// A picture is kept for SHOT_KEEP_DAYS: `sweep` (at start) removes the older ones, and those of
// notes that are no more.
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { createQueue } from "./queue"

/** How long a note's pictures are kept, and what it sends (outbox.ts). */
export const SHOT_KEEP_DAYS = 7
export const SHOT_KEEP_MS = SHOT_KEEP_DAYS * 86_400_000

/** What a sweep goes by. `keepIds`: every note there is; without it, only age counts. `now`: when
 *  `keepIds` was collected. A file written after that may be of a note it does not have yet, so it
 *  is never taken for a lost one's. */
export type SweepOptions = { keepIds?: ReadonlySet<string>; maxAgeMs?: number; now?: number }
/** `removedFiles`: the notes' own files (pictures, and links to a turn's pair); `removedTurns`:
 *  the pairs. `freedBytes` counts both. */
export type SweptShots = { removedFiles: number; removedTurns: number; freedBytes: number }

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
  /** Removes what is older than `maxAgeMs` (SHOT_KEEP_DAYS), what is of no note in `keepIds`, and
   *  the turns' pairs no note points to. A file or a pair at a time, each in turn with the saves
   *  and drops of the same note, so the rest of the app is never held up for the whole of it. */
  sweep(opts?: SweepOptions): Promise<SweptShots>
  /** Resolves when everything asked so far is done. */
  idle(): Promise<void>
}

const PREFIX = "data:image/jpeg;base64,"

export function createShots(dir: string, log: (level: "warn", msg: string, data?: unknown) => void = () => undefined): Shots {
  const folder = path.join(dir, "shots")
  const hash = (id: string) => crypto.createHash("sha1").update(id).digest("hex")
  const file = (id: string, which: Which | "page-before" | "page-after") => path.join(folder, `${hash(id)}-${which}.jpg`)
  // (By the hash from here on: a sweep knows no ids, only the names on disk.)
  const link = (name: string) => path.join(folder, `${name}-turn`)
  const turns = path.join(folder, "turns")
  /** One at a time per note, under its hash. */
  const queue = createQueue()
  /** Every turn's pair is written, read and dropped under this one key: a pair is shared. */
  const TURNS = "\0turns"
  const statOf = (at: string) => fs.promises.stat(at).catch(() => undefined)
  /** Removes a file, and counts it when a sweep asks. */
  const remove = async (at: string, swept?: SweptShots) => {
    const size = swept && (await statOf(at))?.size
    const gone = await fs.promises.rm(at, { force: true }).then(() => true, () => false)
    if (swept && gone && size !== undefined) (swept.removedFiles++, (swept.freedBytes += size))
  }
  const removePair = async (pair: string, swept?: SweptShots) => {
    const sizes = swept ? await Promise.all(["before.jpg", "after.jpg"].map((f) => statOf(path.join(pair, f)))) : []
    const gone = await fs.promises.rm(pair, { recursive: true, force: true }).then(() => true, () => false)
    if (swept && gone) (swept.removedTurns++, (swept.freedBytes += sizes.reduce((n, x) => n + (x?.size ?? 0), 0)))
  }
  /** The pair a note points to (its folder), if any. */
  const pairOf = async (name: string) => {
    const turn = (await fs.promises.readFile(link(name), "utf8").catch(() => "")).trim()
    return /^[0-9a-f]{32}$/.test(turn) ? path.join(turns, turn) : undefined
  }
  /** The note no longer points to its pair; the pair goes when no note does. Under TURNS. */
  const unlink = async (name: string, swept?: SweptShots) => {
    const pair = await pairOf(name)
    await remove(link(name), swept)
    if (!pair || !(await statOf(pair))) return
    await fs.promises.rm(path.join(pair, "notes", name), { force: true }).catch(() => undefined)
    const left = await fs.promises.readdir(path.join(pair, "notes")).catch(() => [])
    if (!left.length) await removePair(pair, swept)
  }
  return {
    save(id, which, uri) {
      if (!uri.startsWith(PREFIX)) return Promise.resolve(false)
      const bytes = Buffer.from(uri.slice(PREFIX.length), "base64")
      return queue.run(hash(id), async () => {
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
            await unlink(hash(id))
            await fs.promises.writeFile(path.join(pair, "notes", hash(id)), "")
            await fs.promises.writeFile(link(hash(id)), name)
          }
          return true
        } catch (err) {
          log("warn", "can't save the page's pictures of a turn", String(err))
          for (const id of ids) await unlink(hash(id))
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
      if (!page) return queue.run(hash(id), () => read((which) => file(id, which)))
      return queue.run(TURNS, async () => {
        const pair = await pairOf(hash(id))
        return read((which) => (pair ? path.join(pair, `${which}.jpg`) : file(id, `page-${which}`)))
      })
    },
    bytes(id, which) {
      return queue.run(hash(id), () => fs.promises.readFile(file(id, which)).catch(() => undefined))
    },
    async drop(id) {
      await Promise.all([
        queue.run(hash(id), async () => {
          for (const which of ["before", "after", "page-before", "page-after"] as const) await fs.promises.rm(file(id, which), { force: true }).catch(() => undefined)
        }),
        queue.run(TURNS, () => unlink(hash(id))),
      ])
    },
    async sweep({ keepIds, maxAgeMs = SHOT_KEEP_MS, now = Date.now() } = {}) {
      const swept: SweptShots = { removedFiles: 0, removedTurns: 0, freedBytes: 0 }
      const keep = keepIds && new Set([...keepIds].map(hash))
      const old = (mtime: number) => mtime < now - maxAgeMs
      const lost = (name: string, mtime: number) => !!keep && !keep.has(name) && Math.floor(mtime) <= now
      for (const f of await fs.promises.readdir(folder).catch(() => [])) {
        const [, name, kind] = /^([0-9a-f]{40})-(turn$|(?:page-)?(?:before|after)\.jpg$)/.exec(f) ?? []
        if (!name) continue
        const at = path.join(folder, f)
        await queue.run(kind === "turn" ? TURNS : name, async () => {
          const stat = await statOf(at)
          if (!stat) return
          const goes = old(stat.mtimeMs) || lost(name, stat.mtimeMs)
          if (kind !== "turn") return void (goes && (await remove(at, swept)))
          // A link to a pair that is gone goes too.
          const pair = goes ? undefined : await pairOf(name)
          if (goes || !pair || !(await statOf(pair))) await unlink(name, swept)
        })
      }
      for (const turn of await fs.promises.readdir(turns).catch(() => [])) {
        if (!/^[0-9a-f]{32}$/.test(turn)) continue
        const pair = path.join(turns, turn)
        await queue.run(TURNS, async () => {
          const made = (await Promise.all(["before.jpg", "after.jpg"].map((f) => statOf(path.join(pair, f))))).flatMap((x) => x?.mtimeMs ?? [])
          const at = made.length ? Math.max(...made) : (await statOf(pair))?.mtimeMs
          if (at === undefined) return
          const pointing: string[] = []
          for (const name of await fs.promises.readdir(path.join(pair, "notes")).catch(() => [])) {
            // An entry whose note points elsewhere, or nowhere, holds nothing.
            if ((await pairOf(name)) === pair) pointing.push(name)
            else await fs.promises.rm(path.join(pair, "notes", name), { force: true }).catch(() => undefined)
          }
          if (pointing.length && !old(at)) return
          for (const name of pointing) await remove(link(name), swept)
          await removePair(pair, swept)
        })
      }
      return swept
    },
    idle: () => queue.idle(),
  }
}
