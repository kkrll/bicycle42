// A shell for the controller (src/main/core.ts) in plain Node, where src/main/index.ts is the
// Electron one: a folder, a record of what went to the window, and a page that is
// no browser, just a URL, a record of what the controller sent to the overlay, and a way for the
// test to speak as the overlay.
import type { WalkTo, Walked } from "../../src/main/flow-walk"
import { createCore, type Core, type Host } from "../../src/main/core"
import type { Frame } from "../../src/main/images"
import type { Page, PageMessage, PageState } from "../../src/main/page"
import type { Transport } from "../../src/main/acp"
import type { BoardPane, CaptureKind, PageSize, Pane, Rect } from "../../src/shared/types"

export type TestShell = {
  core: Core
  /** [stream, value] for everything the controller sent to the window. */
  sent: [string, unknown][]
  dialogs: unknown[]
  /** The Save dialog: the name each one was opened for, and what it answers (a file, or
   *  undefined as if cancelled), which the test sets before it is opened. */
  saveDialog: { asked: string[]; answer?: string | Promise<string | undefined> }
  /** With `board`: each board made (its panes and session), where it was put, how far each
   *  pane is scrolled (the test sets it), and whether it was closed. */
  boards: Array<{ panes: BoardPane[]; partition: string; scroll?: number; discover?: boolean; bounds: Array<{ moving: boolean; live: Array<Rect | null> }>; scrolls: number[]; disposed: boolean; key(): void }>
  /** With `capture`: each press of a design tool's button and each unload of its extension. */
  captures: ["press" | "unload", CaptureKind][]
  page: {
    load(url: string): void
    /** Speak as the overlay (which may say anything). */
    message(msg: unknown): void
    /** What the controller sent to the overlay, plus { type: "RELOAD" } for reloadWhenIdle(). */
    sent: { type: string; [k: string]: unknown }[]
    /** Set by a test that wants screenshots: returns the next picture. */
    capture?: () => Frame
    busy?: boolean
    /** Set by a test whose page has /variants groups: its answer to variantsSeen. */
    look?: () => unknown
    /** What the page answers a walk (Page.walk), which is noted as ["walk", to]. Without it: there,
     *  with what it is to look at. */
    walk?: (to: WalkTo, signal: AbortSignal) => Walked | Promise<Walked>
    /** …and what the overlay answers a Code Mode command. */
    answer?: (command: { op: string; key?: string }) => unknown
    /** [what, value] for each call the controller or the shell made on the page: "bounds", "load", "device", "admit", and "partition" and "touch" (when they changed). */
    calls: [string, unknown][]
    /** The session the page is in (Page.setPartition): the one the shell made it in, then each
     *  the controller moved it to. */
    partition: string
    /** Set by a test whose page has an overlay that answers "frame": the window it says it has. */
    viewport?: { w: number; h: number; dpr: number; scrollX: number; scrollY: number }
  }
}

/** Starts a controller on `dataDir` the way the shell does: the page made, laid out where it was
 *  last and hidden, loaded at the address it was last at, then `start`. */
export function testShell(dataDir: string, opts: { openZed?: Host["openZed"]; docks?: Pane[]; agent?: (command: string[]) => Transport; capture?: boolean; board?: boolean } = {}): TestShell {
  const boards: TestShell["boards"] = []
  const captures: TestShell["captures"] = []
  const sent: TestShell["sent"] = []
  const dialogs: unknown[] = []
  const saveDialog: TestShell["saveDialog"] = { asked: [] }
  const core = createCore({
    openZed: opts.openZed,
    dataDir,
    emit: (stream, value) => void sent.push([stream, value]),
    dialog: (box) => void dialogs.push(box),
    saveDialog: async (name) => {
      saveDialog.asked.push(name)
      return saveDialog.answer
    },
    ...(opts.docks ? { docks: opts.docks } : {}),
    ...(opts.agent ? { agentTransport: opts.agent } : {}),
    // With `board`: boards that are no views, only a record.
    ...(opts.board
      ? {
          board: (panes: BoardPane[], o: { partition: string; scroll?: number; discover?: boolean; onChange(): void; onKey(key: "close"): void }) => {
            const made: TestShell["boards"][number] = { panes, partition: o.partition, ...(o.discover ? { discover: true } : {}), ...(o.scroll !== undefined ? { scroll: o.scroll } : {}), bounds: [], scrolls: panes.map(() => 0), disposed: false, key: () => o.onKey("close") }
            boards.push(made)
            return {
              // (Ids by place: frames are only added at the end here.)
              panes: () => panes.map((p, i) => ({ ...p, id: `f${i}`, url: p.address, loading: false, live: false })),
              picture: () => null,
              add: (more: BoardPane[]) => void panes.push(...more),
              setBounds: (at: { moving: boolean; live: Array<Rect | null> }) => void made.bounds.push(at),
              scrollOf: async (id: string) => made.scrolls[Number(id.slice(1))] ?? 0,
              dispose: () => void (made.disposed = true),
            }
          },
        }
      : {}),
    // With `capture`: Figma's and Paper's buttons, their presses and unloads noted, not done.
    ...(opts.capture
      ? { capture: async (kind: CaptureKind) => void captures.push(["press", kind]), uncapture: (kind: CaptureKind) => void captures.push(["unload", kind]) }
      : {}),
    log: (level, msg, data) => console[level === "info" ? "log" : level](`[bicycle42] ${msg}`, data === undefined ? "" : data),
  })

  let url = ""
  let touch = false
  let viewport: PageSize | undefined
  const state = (): PageState => ({ url, loading: false, canGoBack: false, canGoForward: false, hmr: false, ...(viewport ? { viewport } : {}) })
  const stub: TestShell["page"] = {
    load: (next) => page.load(next),
    message: (msg) => core.pageEvents.onMessage(msg as PageMessage),
    sent: [],
    calls: [],
    // As the shell makes it: in the session of the saved agent's computer.
    partition: core.partition(),
  }
  const page: Page = {
    state,
    load(next) {
      stub.calls.push(["load", next])
      url = next
      core.pageEvents.onChange()
    },
    reload() {},
    back() {},
    forward() {},
    setBounds: (bounds) => void stub.calls.push(["bounds", bounds]),
    setDevice: (device, phone) => void stub.calls.push(["device", device], ...(device === "phone" ? [["phone", phone.id] as [string, string]] : [])),
    setZoom: () => undefined,
    setRoom() {},
    async setViewport(size) {
      stub.calls.push(["viewport", size])
      viewport = size ?? undefined
      core.pageEvents.onChange()
      return page.viewport()
    },
    viewport: async () => viewport ?? { width: 1000, height: 700 },
    setTouch(on) {
      if (on === touch) return
      touch = on
      stub.calls.push(["touch", on])
    },
    setSurround: () => undefined,
    admitNote: () => void stub.calls.push(["admit", null]),
    send(msg) {
      stub.sent.push(msg)
      // The overlay answers a "frame" a moment later, as it does two frames on.
      const viewport = stub.viewport
      if (msg.type === "frame" && viewport) setImmediate(() => core.pageEvents.onMessage({ type: "frame-shown", id: msg.id, viewport }))
    },
    // No pixels here: the controller sends the note without a screenshot, unless the test gives one.
    capture: () => (stub.capture ? Promise.resolve(stub.capture()) : Promise.reject(new Error("no screenshots in this test"))),
    async walk(to, signal) {
      stub.calls.push(["walk", to])
      if (to.url) ((url = to.url), core.pageEvents.onChange())
      return stub.walk ? stub.walk(to, signal) : to.look ? { look: { x: 0, y: 0, width: 10, height: 10 } } : {}
    },
    reloadWhenIdle: () => void stub.sent.push({ type: "RELOAD" }),
    // The overlay is never mid-note here.
    busy: async () => !!stub.busy,
    holdFrames: () => () => {},
    scrolled: async () => (stub.viewport ? { x: stub.viewport.scrollX, y: stub.viewport.scrollY, fraction: 0.5 } : undefined),
    scrollToFraction: (fraction) => void stub.calls.push(["scroll", fraction]),
    focus: () => void stub.calls.push(["focus", null]),
    openDevTools() {},
    setPartition(name) {
      if (name === stub.partition) return false
      stub.partition = name
      stub.calls.push(["partition", name])
      // A page made again: nothing loaded in it yet.
      url = ""
      core.pageEvents.onChange()
      return true
    },
    variantCommand: async (command) => {
      stub.calls.push(["variant", command])
      return stub.answer ? stub.answer(command) : stub.calls.length
    },
    variantsSeen: async () => stub.look?.(),
    dispose() {},
  }
  core.attach(page)
  const last = core.lastPageBounds()
  if (last) page.setBounds(last)
  page.setBounds(null)
  page.load(core.lastUrl())
  core.start()
  return { core, sent, dialogs, saveDialog, captures, boards, page: stub }
}
