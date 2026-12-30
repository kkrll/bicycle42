// How long a /variants note takes, as the reviewer sees it: from the moment the app has the note
// to the first new variant on screen, to all five on the page, to the agent's live check of them.
//
// Every time is from one monotonic clock, this process's. The page and Code Mode's sandbox are on
// this computer also when the agent works over ssh, so no other computer's clock is in it.
//
// The page is asked what it has (LOOK, a fixed script in the overlay's world) every `every` ms
// while a note is under way, and nothing is kept in it: a full reload loses nothing. What is
// seen must be there at two looks running, and is dated at the first: the options of a new group
// are all drawn for a frame before the overlay hides them.
//
// Whose a group is: the prompt has the agent write the note's id on it (data-b42-round). One
// without the mark is the note's when the page did not have it as the note went.
//
// Kept on this computer only, in <data folder>/variant-timings.jsonl: one line per note, the last
// KEEP. Numbers and fixed words; never the note, an address, a group's name or a label.
// What could not be measured is left out, and what makes a time mean something else is flagged.
import fs from "node:fs"
import path from "node:path"
import { createQueue } from "./queue"

export const TIMINGS_FILE = "variant-timings.jsonl"
const KEEP = 200
/** /variants asks for five beside the original ("0"). */
const NEW_KEYS = ["1", "2", "3", "4", "5"]
/** After the agent is done, how long its last change has to reach the page (a page with no hot
 *  reload is reloaded only then). */
const SETTLE_MS = 10_000

/** Asked in the overlay's world. An option counts once there is something in it; `shown` is drawn
 *  with a size, `seen` is that within the window. Not /show-states groups. */
export const LOOK = `(() => ({
  place: location.origin + location.pathname,
  hidden: document.hidden,
  groups: [...document.querySelectorAll("[data-b42-variants]")].slice(0, 100).filter((g) => g.getAttribute("data-b42-kind") !== "states").map((g) => ({
    id: g.getAttribute("data-b42-variants") || "",
    round: g.getAttribute("data-b42-round") || "",
    options: [...g.children].filter((o) => o.hasAttribute("data-b42-variant")).slice(0, 50).map((o) => {
      const boxes = (getComputedStyle(o).display === "contents" ? [...o.children] : [o])
        .filter((b) => b.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
        .map((b) => b.getBoundingClientRect()).filter((r) => r.width > 0 && r.height > 0)
      return {
        key: o.getAttribute("data-b42-variant") || "",
        filled: !!o.firstChild || boxes.length > 0,
        shown: boxes.length > 0,
        seen: boxes.some((r) => r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight),
      }
    }),
  })),
}))()`

type Option = { key: string; filled: boolean; shown: boolean; seen: boolean }
type Look = { place: string; hidden: boolean; groups: { id: string; round: string; options: Option[] }[] }

/** The page's answer, checked: its attributes are the site's to write. */
function readLook(raw: unknown): Look | undefined {
  const r = raw as Look | undefined
  if (!r || typeof r.place !== "string" || !Array.isArray(r.groups)) return undefined
  const groups = r.groups.filter((g) => g && typeof g.id === "string" && g.id && Array.isArray(g.options))
  return { place: r.place, hidden: r.hidden === true, groups }
}

/** The page an address is of: a hash or a query is the same one. */
const placeOf = (url: string) => {
  try {
    const u = new URL(url)
    return u.origin + u.pathname
  } catch {
    return ""
  }
}

export type Flag =
  /** Another /variants note ran on the site at once: only a group with the note's mark is dated. */
  | "overlapped"
  /** The page could not be asked what it had as the note went: the same. */
  | "no-baseline"
  /** The page was at another address, or not on screen, before all was seen: it may have been seen late. */
  | "away"
  | "hidden"
  /** The agent waited for an answer of the reviewer's. */
  | "asked"
  /** The reviewer had closed Compare as the agent checked: hidden options can't be measured. */
  | "compare-closed"
  /** The agent's computer was out of reach for a while. */
  | "disconnected"
  /** This computer slept (the clock here does not count that), or its time was set. */
  | "slept"

export type VariantTiming = {
  v: 1
  /** When the note was made. */
  at: string
  agent: "local" | "ssh"
  lane: "main" | "bg"
  /** The page had a dev server's hot reload when the note was made. */
  hmr: boolean
  /** "gone": the note was removed, or another agent chosen. */
  outcome: "done" | "failed" | "stopped" | "gone" | "app-closed"
  /** All in ms from the note. `sent`: it went to the agent (before that it waited its turn). */
  sent?: number
  /** A new variant was drawn, perhaps out of the window; and one was within it. */
  firstRendered?: number
  firstVisible?: number
  /** All five were on the page, in one document. */
  allAvailable?: number
  /** The agent's last whole check: a list with all five, then each measured while it was drawn. */
  validated?: number
  /** The agent's turn was over. */
  done?: number
  /** The most new variants that were on the page at once. */
  variants: number
  /** Documents the page loaded after the note was sent. */
  reloads: number
  flags: Flag[]
}

/** What the controller knows of a note now. */
export type NoteNow = { status: "waiting" | "done" | "failed" | "stopped"; asking: boolean; online: boolean }

type Milestone = "firstRendered" | "firstVisible" | "allAvailable"
type Run = {
  id: string
  site: string
  place: string
  start: number
  wall: number
  line: VariantTiming
  /** The groups the page had as the note went; undefined until it has said. */
  before?: Set<string>
  /** The name of the group the note made. */
  group?: string
  /** Since when each has been so, seen once. */
  since: Partial<Record<Milestone, number>>
  /** The check under way: the options it has to measure, less those it has. */
  toCheck?: Set<string>
}

export function createVariantTimings(opts: {
  dir: string
  /** The page's answer to LOOK, or undefined when there is none. */
  look(): Promise<unknown>
  /** Undefined: the note is gone. */
  note(id: string): NoteNow | undefined
  log(level: "info" | "warn", msg: string, data?: unknown): void
  now?(): number
  wall?(): number
  /** Between two looks, in ms: a time is good to about this. 0: only `tick` looks (the tests). */
  every?: number
}) {
  const now = opts.now ?? (() => performance.now())
  const wall = opts.wall ?? (() => Date.now())
  const every = opts.every ?? 250
  const file = path.join(opts.dir, TIMINGS_FILE)
  const queue = createQueue()
  const runs = new Map<string, Run>()
  let timer: ReturnType<typeof setTimeout> | undefined

  const since = (run: Run, at = now()) => Math.round(at - run.start)
  const flag = (run: Run, f: Flag) => void (run.line.flags.includes(f) || run.line.flags.push(f))
  /** A group without a mark that is new to the page can only be this note's. */
  const alone = (run: Run) => !!run.before && !run.line.flags.includes("overlapped")

  function schedule() {
    if (!every || timer || !runs.size) return
    timer = setTimeout(() => void tick().finally(() => ((timer = undefined), schedule())), every)
    timer.unref?.()
  }

  function finish(run: Run, outcome: VariantTiming["outcome"]) {
    if (!runs.delete(run.id)) return
    run.line.outcome = outcome
    const { v: _v, ...said } = run.line
    opts.log("info", "variants: timings (ms)", said)
    const text = JSON.stringify(run.line)
    void queue.run(file, async () => {
      try {
        const had = await fs.promises.readFile(file, "utf8").catch((err: NodeJS.ErrnoException) => {
          if (err.code === "ENOENT") return ""
          throw err
        })
        const lines = [...had.split("\n").filter(Boolean), text].slice(-KEEP)
        await fs.promises.mkdir(opts.dir, { recursive: true })
        await fs.promises.writeFile(`${file}.tmp`, lines.join("\n") + "\n", { mode: 0o600 })
        await fs.promises.rename(`${file}.tmp`, file)
      } catch (err) {
        opts.log("warn", "can't save the timings of a /variants note", String(err))
      }
    })
  }

  /** A milestone, once it holds at two looks running: dated at the first. */
  function holds(run: Run, what: Milestone, yes: boolean, at: number) {
    if (run.line[what] !== undefined) return
    const from = run.since[what]
    if (!yes) delete run.since[what]
    else if (from === undefined) run.since[what] = at
    else run.line[what] = since(run, from)
  }

  function see(run: Run, look: Look | undefined, at: number) {
    const { firstVisible, allAvailable } = run.line
    if (look?.place !== run.place) {
      if (look && (firstVisible === undefined || allAvailable === undefined)) flag(run, "away")
      run.since = {}
      return
    }
    if (look.hidden && firstVisible === undefined) flag(run, "hidden")
    const fresh = alone(run) ? look.groups.filter((g) => !g.round && !run.before!.has(g.id)) : []
    const group = look.groups.find((g) => g.round === run.id) ?? fresh.find((g) => g.id === run.group) ?? fresh[0]
    if (group) run.group = group.id
    const made = (group?.options ?? []).filter((o) => o.key !== "0" && o.filled)
    run.line.variants = Math.max(run.line.variants, new Set(made.map((o) => o.key)).size)
    holds(run, "firstRendered", made.some((o) => o.shown), at)
    holds(run, "firstVisible", !look.hidden && made.some((o) => o.seen), at)
    holds(run, "allAvailable", NEW_KEYS.every((k) => made.some((o) => o.key === k)), at)
  }

  /** One look at the page and the notes. Runs by itself while a note is under way. */
  async function tick() {
    const look = [...runs.values()].some((r) => r.line.sent !== undefined) ? readLook(await opts.look().catch(() => undefined)) : undefined
    const at = now()
    for (const run of [...runs.values()]) {
      const { line } = run
      if (Math.abs(wall() - run.wall - (at - run.start)) > 2000) flag(run, "slept")
      if (line.sent !== undefined) see(run, look, at)
      const note = opts.note(run.id)
      if (!note) finish(run, "gone")
      else if (note.status === "failed" || note.status === "stopped") finish(run, note.status)
      else if (note.status === "done") {
        line.done ??= since(run, at)
        const missing = line.sent !== undefined && (line.firstVisible === undefined || line.allAvailable === undefined)
        if (!missing || since(run, at) - line.done >= SETTLE_MS) finish(run, "done")
      } else {
        if (note.asking) flag(run, "asked")
        if (!note.online) flag(run, "disconnected")
      }
    }
  }

  return {
    tick,
    /** The app has a /variants note from the page. */
    submitted(id: string, about: { site: string; url: string; agent: "local" | "ssh"; lane: "main" | "bg"; hmr: boolean }) {
      const at = wall()
      runs.set(id, {
        id,
        site: about.site,
        place: placeOf(about.url),
        start: now(),
        wall: at,
        since: {},
        line: { v: 1, at: new Date(at).toISOString(), agent: about.agent, lane: about.lane, hmr: about.hmr, outcome: "done", variants: 0, reloads: 0, flags: [] },
      })
      schedule()
    },
    /** The note goes to the agent now (not one sent again: that is not from its making). The page
     *  says what it has before the agent can have changed it; the note does not wait for that. */
    sending(id: string) {
      const run = runs.get(id)
      if (!run || run.line.sent !== undefined) return
      for (const other of [...runs.values()]) {
        if (other === run || other.site !== run.site || other.line.sent === undefined) continue
        // One only waiting for its last change to show is over; one at work is not.
        if (other.line.done !== undefined || opts.note(other.id)?.status === "done") {
          other.line.done ??= since(other)
          finish(other, "done")
        } else {
          flag(other, "overlapped")
          flag(run, "overlapped")
        }
      }
      run.line.sent = since(run)
      void opts.look().catch(() => undefined).then((raw) => {
        const look = readLook(raw)
        if (look?.place === run.place) run.before = new Set(look.groups.map((g) => g.id))
        else flag(run, "no-baseline")
      })
    },
    /** The page loaded another document: what was half seen or half checked starts over. */
    document(site: string, url: string) {
      for (const run of runs.values()) {
        if (run.site !== site || run.line.sent === undefined || run.place !== placeOf(url)) continue
        run.line.reloads++
        run.since = {}
        run.toCheck = undefined
      }
    },
    /** A Code Mode command was carried out on the page: only what it answered counts. */
    command(site: string, op: string, result: unknown) {
      if (op !== "list" && op !== "inspect" && op !== "compare") return
      const answers = (Array.isArray(result) ? result : [result]) as { group?: unknown; key?: unknown; removed?: unknown; rendered?: unknown; closed?: unknown }[]
      const group = answers[0]?.group
      if (typeof group !== "string") return
      for (const run of runs.values()) {
        // (Not looked at yet, a new group is told apart as `see` does.)
        if (run.site !== site || group !== (run.group ?? (alone(run) && !run.before!.has(group) ? group : undefined))) continue
        if (op === "compare") {
          if (answers[0]!.closed === true) flag(run, "compare-closed")
        } else if (op === "list") {
          const keys = new Set(answers.map((o) => String(o.key)))
          run.toCheck = undefined
          if (!NEW_KEYS.every((k) => keys.has(k))) continue
          run.toCheck = new Set(answers.filter((o) => o.key !== "0" && !o.removed).map((o) => String(o.key)))
        } else if (run.toCheck && answers[0]!.rendered === true) {
          run.toCheck.delete(String(answers[0]!.key))
          // (One measured again after a fix, the rest checked already: the check ends then.)
          if (!run.toCheck.size) run.line.validated = since(run)
        }
      }
    },
    /** What is under way is written as it is. Resolves once all is on disk. */
    async dispose() {
      clearTimeout(timer)
      for (const run of [...runs.values()]) finish(run, "app-closed")
      await queue.idle()
    },
  }
}
