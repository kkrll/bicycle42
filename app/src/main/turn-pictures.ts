// The page before and after a turn, and the settled picture a note's own "after" shares with it.
//
// Beside a note's own area: the whole page as it was shown when the turn the note ran in began,
// and once that turn had ended and the page had settled, at the same size and scroll, for the
// window to compare (a line to scrub, a fade, what changed). Taken of the page under review only,
// while it is on the site of the conversation, not mid-note (the layer could not be hidden), and
// not while the board is open (the page is hidden then). Only a turn that carries a note is
// pictured as it begins: a turn of chat alone costs no picture. A turn the agent is handed right
// after another begins with the picture the last one ended with: the page is not settled the
// moment the next message goes. Kept once per turn for every note that finished in it
// (shots.ts: saveTurn), so it outlives a restart and goes with the last of those notes.
import type { Frame } from "./images"
import type { Page } from "./page"
import type { Review } from "./review"
import type { Shots } from "./shots"

/** Asks the overlay for a frame (core's pageFrame): resolves with the page's width in CSS px once
 *  drawn, undefined when it did not answer. */
export type AskFrame = (p: Page, ask?: { hold?: boolean; scroll?: [number, number] }) => Promise<number | undefined>

/** The waits before a settled picture (ms), in one place so the tests can shorten them. */
export const pictureTiming = {
  /** After a turn or a note is done: the dev server's rebuild and the reload that follows (page.ts waits 400 ms). */
  wait: 1200,
  /** After the page has loaded: fonts, pictures, an entrance animation. */
  settle: 700,
}
const AFTER_TRIES = 40
/** The widest a turn's picture is kept, image px: a retina page is twice what a window shows. */
const TURN_WIDEST = 1440

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export const samePage = (a: string, b: string) => {
  try {
    const x = new URL(a)
    const y = new URL(b)
    return x.origin === y.origin && x.pathname === y.pathname
  } catch {
    return false
  }
}

/** The page as it is shown now, with the layer hidden for the two frames it takes: scrolled to
 *  `scroll` when given (and given back after), and only at `width` when given. Undefined when it
 *  can't be taken: mid-note, loading, another width, or the overlay did not answer. The caller
 *  holds the page's frames. */
export async function captureNow(p: Page, frame: AskFrame, at: { scroll?: [number, number]; width?: number } = {}): Promise<{ frame: Frame; width: number } | undefined> {
  if (p.state().loading || (await p.busy())) return undefined
  let shot: Frame | undefined
  let width: number | undefined
  try {
    // Without an answer nothing says the layer is hidden and the page in place: no picture then.
    width = await frame(p, { hold: true, ...(at.scroll ? { scroll: at.scroll } : {}) })
    if (width !== undefined && (at.width === undefined || width === at.width)) shot = await p.capture()
  } finally {
    // Given back in any case: the overlay may have done it and only its answer was lost.
    void frame(p, { hold: false })
  }
  return shot && width !== undefined && shot.getSize().width >= 1 ? { frame: shot, width } : undefined
}

/** The page once changes have reached it (the rebuild, the reload, settled), pictured at `scroll`
 *  and only at `width`, while `stillHere` holds. The page's frames are held throughout: it waits
 *  on them (two, with the layer hidden), in a hidden window too. */
export async function settledCapture(p: Page, frame: AskFrame, opts: { scroll?: [number, number]; width?: number; stillHere: () => boolean }): Promise<Frame | undefined> {
  const { stillHere } = opts
  const frames = p.holdFrames()
  try {
    await sleep(pictureTiming.wait)
    for (let i = 0; i < AFTER_TRIES && stillHere() && (p.state().loading || (await p.busy())); i++) await sleep(500)
    if (!stillHere() || p.state().loading) return undefined
    await sleep(pictureTiming.settle)
    // Asked without holding first: at another width the page is not scrolled for nothing.
    if (!stillHere() || (opts.width !== undefined && (await frame(p)) !== opts.width)) return undefined
    if (!stillHere()) return undefined
    return (await captureNow(p, frame, opts))?.frame
  } finally {
    frames()
  }
}

type Site = { origin: string; review: Review }
type Edge = "start" | "next" | "end"
type PageShot = { uri: string; scroll: [number, number]; width: number; url: string }

export type TurnPictures = {
  /** A turn's edge (core's turnEdge): `finished`, the notes that ran in the turn it ends. */
  edge(s: Site, session: string, edge: Edge, finished: string[]): void
}

export function createTurnPictures(deps: {
  page(): Page | undefined
  site(): Site | undefined
  boardOpen(): boolean
  shots: Shots
  frame: AskFrame
  /** One at a time with the notes' own pictures: each scrolls the page. */
  serial<T>(job: () => Promise<T>): Promise<T>
  /** The conversation was deleted: its notes keep no pictures. */
  deleted(session: string): boolean
  changed(s: Site): void
  log(level: "warn", msg: string, data?: unknown): void
}): TurnPictures {
  const { page, site, boardOpen, shots, frame, serial, deleted, changed, log } = deps
  /** By conversation: the picture its turn under way began with (one being taken, maybe). */
  const begun = new Map<string, Promise<PageShot | undefined>>()

  /** The page as it is shown now: encoded at once (a quarter of a megabyte, kept for the turn,
   *  instead of the raw pixels). */
  async function now(p: Page): Promise<PageShot | undefined> {
    if (boardOpen()) return undefined
    const frames = p.holdFrames()
    try {
      const where = await p.scrolled()
      const scroll: [number, number] = where ? [where.x, where.y] : [0, 0]
      const got = await captureNow(p, frame)
      return got && { uri: await turnJpeg(got.frame), scroll, width: got.width, url: p.state().url }
    } catch (err) {
      log("warn", "no picture of the page at a turn's edge", String(err))
      return undefined
    } finally {
      frames()
    }
  }

  /** The page once a turn's changes have reached it, where `before` was. */
  async function settled(s: Site, before: PageShot): Promise<PageShot | undefined> {
    const p = page()
    if (!p) return undefined
    const stillHere = () => page() === p && site() === s && !boardOpen() && samePage(p.state().url, before.url)
    try {
      const got = await settledCapture(p, frame, { scroll: before.scroll, width: before.width, stillHere })
      return got && { ...before, uri: await turnJpeg(got) }
    } catch (err) {
      log("warn", "no picture of the page at a turn's edge", String(err))
      return undefined
    }
  }

  /** Whether the turn beginning now in `session` carries a note: one there that is queued or under
   *  way, or one being sent (which conversation it goes to is not said until it is accepted). */
  const carries = (s: Site, session: string) =>
    s.review.rows().some((r) => r.status === "sending" || ((r.status === "queued" || r.status === "working") && r.session === session))

  async function keep(s: Site, session: string, finished: string[], before: PageShot, after: PageShot) {
    const ids = finished.filter((id) => s.review.note(id))
    if (!ids.length || deleted(session) || !(await shots.saveTurn(ids, before.uri, after.uri))) return
    let marked = false
    for (const id of ids) {
      // Removed, or its conversation deleted, while the pair was written: it lets go of it again.
      if (deleted(session) || !s.review.note(id)) void shots.drop(id)
      else marked = s.review.mark(id, { compare: true }) || marked
    }
    if (marked) changed(s)
  }

  return {
    edge(s, session, edge, finished) {
      const was = begun.get(session)
      if (edge === "start" && was) return
      let after: Promise<PageShot | undefined> | undefined
      if (was && edge !== "start") {
        after = was.then((before) => (before && finished.length ? serial(() => settled(s, before)).catch(() => undefined) : undefined))
        void Promise.all([was, after]).then(([before, done]) => before && done && keep(s, session, finished, before, done))
      }
      begun.delete(session)
      if (edge === "end" || !carries(s, session)) return
      // The next turn begins where the last one ended, once that is settled; a first one, now.
      const p = page()
      const here = () => !!p && page() === p && site() === s
      const start = after ? after.then((x) => x ?? (here() ? now(p!) : undefined)) : here() ? now(p!) : Promise.resolve(undefined)
      begun.set(session, start)
    },
  }
}

/** Lets the event loop run before the next slow step (as images.ts: this is the main thread). */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

/** The picture as it is kept: at most TURN_WIDEST wide, its shape kept, never made larger. */
export async function turnJpeg(f: Frame): Promise<string> {
  const { width, height } = f.getSize()
  let small = f
  if (width > TURN_WIDEST) {
    await tick()
    small = f.resize({ width: TURN_WIDEST, height: Math.max(1, Math.round((height * TURN_WIDEST) / width)) })
  }
  await tick()
  return `data:image/jpeg;base64,${small.toJPEG(82).toString("base64")}`
}
