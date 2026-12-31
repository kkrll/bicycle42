// The board: a canvas of frames in the app window, each a page of the site under review, in rows
// (the open page four ways, the site's other pages, takes). What it shows is a list of frames
// (BoardPane in shared/types.ts): an address, a width to lay the page out at, a colour scheme, a
// row. The window (renderer/board.tsx) draws the canvas, pans and zooms it, and says which frames
// are to be live and where; this file makes them so.
//
// Each live frame is a whole page with a renderer of its own, so:
//   · at most BOARD_LIVE are live (a WebContentsView each, over the window), whatever the window
//     asks for (this file holds the caps). Every other frame is a picture of itself, taken when
//     it was last live, which the window draws. A view no longer wanted live, the canvas at rest,
//     has its picture taken and is hidden but kept (KEPT views at most, live ones counted, for
//     KEEP_MS): panning a frame out and back shows the same page again, not a new load;
//   · while the canvas moves the window says so (`moving`): every view is hidden at once, and
//     kept, for the window's pictures to move smoothly. At rest with no frame large enough to be
//     live is still at rest: pictures are fetched and views let go as at any rest;
//   · a view's picture is taken again only when it may have changed (a load, a scroll, input in
//     it: a press, a key, a wheel; not the pointer crossing it) or is shown larger than its last
//     picture: an unchanged board at rest takes none;
//   · a frame that has never been live loads once, out of sight, for its picture (a "scout": an
//     offscreen window at the frame's size, painting once a second while it loads and once more
//     when it has settled, which is its picture), SCOUTS at a time, and ends;
//   · no overlay: a frame is the plain page. Its preload (board-preload.ts) only says and sets
//     the page's scroll;
//   · throttled when hidden, muted, no new windows, no downloads (the session refuses a download
//     that is not the page's own view's, page.ts), nothing but the web.
// The frames are in the session of the page under review (the same partition): a site's login
// and storage are the same in every frame as in the page.
//
// A live frame's size: laid out its width in CSS pixels however wide its view is, by Chromium's
// own device emulation (as the page's phone is, page.ts), drawn at the canvas's zoom (`scale`).
// A phone's width (PHONE_WIDEST or narrower) is a phone's viewport, its meta tag counted. As
// with the page, never before the view's first navigation has committed: Chromium crashes on it
// then. A frame's colour scheme: `prefers-color-scheme` over the DevTools protocol (the system's
// theme, nativeTheme, is the whole app's), attached once the first navigation has committed and
// said again after each one.
//
// Together, frames of one row (but the rows of BOARD_APART, which are different pages): a frame's
// scroll, as a fraction of how far its document scrolls, is set in the others of its row (near
// enough the same place in pages of different heights). A frame that goes to another page (a
// link, the back button) takes the others of its row there: the same path, query and hash at
// each one's own origin. A frame the board sent somewhere does not send the others in turn.
//
// The site's other pages (`discover`): once a frame of the open page's row has loaded, the
// same-origin links on it, up to a few, become a row of their own.
import { BrowserWindow, WebContentsView, screen, type NativeImage, type WebContents } from "electron"
import { BOARD_APART, BOARD_DESKTOP, BOARD_FRAMES, BOARD_LIVE, BOARD_ROWS, BOARD_WIDE, PHONE_WIDEST, frameSize, type BoardPane, type BoardPaneState, type Rect } from "../shared/types"
import { keyOf } from "../shared/keys"

/** What the controller has of the board: nothing of Electron. */
export type Board = {
  panes(): BoardPaneState[]
  /** The canvas moving (or covered): every view hidden at once. At rest: where each frame that is
   *  to be live goes in the window (the window's own pixels, DIP), in order, null for a picture
   *  (all null: none large enough to be live; still at rest). */
  setBounds(at: { moving: boolean; live: Array<Rect | null> }): void
  /** How far down frame `id` is scrolled now, as a fraction (0 when it can't be read). */
  scrollOf(id: string): Promise<number>
  /** Frame `id`'s last picture, a JPEG's data: address. */
  picture(id: string): string | null
  /** More frames, at the end. */
  add(panes: BoardPane[]): void
  /** Ends every frame's page and takes its view out of the window. */
  dispose(): void
}

export type BoardKey = "close" | "fit" | "actual" | "move"

export type BoardOptions = {
  panes: BoardPane[]
  /** The page under review's session, by its partition's name. */
  partition: string
  /** board-preload.cjs. */
  preload: string
  /** Where the frames start, scrolled (a fraction): the page's, as the board opens. */
  scroll?: number
  /** Find the site's other pages from the open page's row (BOARD_ROWS.page). */
  discover?: boolean
  /** A frame's state changed (where it is, whether it loads, a new picture). */
  onChange(): void
  /** A key the board answers, pressed in a live frame: Esc or the board's own key again
   *  ("close"), shift+1 ("fit"), shift+0 ("actual"); or a pinch or mod+wheel over one ("move":
   *  the canvas is to zoom, the views are hidden already). */
  onKey(key: BoardKey): void
  log(level: "info" | "warn" | "error", msg: string, data?: unknown): void
}

const SAYS = "b42:board-scroll"
const TOLD = "b42:board-scroll-to"
const TYPING = "b42:board-typing"
const WEB = /^https?:/i
const IN_PAGE = /^(https?|about|data|blob):/i
const RADIUS = 6
/** Frames loaded out of sight for their pictures at once. */
const SCOUTS = 2
/** A scout's page is pictured this long after it stops loading (fonts, images, first effects),
 *  or after SCOUT_MOST however far it got. */
const SCOUT_SETTLE_MS = 700
const SCOUT_MOST_MS = 15000
/** A scout paints this often while it loads (each paint is a copy of its whole bitmap), and waits
 *  this long for the one paint asked for once it has settled. */
const SCOUT_FPS = 1
const PAINT_WAIT_MS = 1500
/** A view no longer live is kept hidden this long, KEPT views at most (the live ones counted). */
const KEEP_MS = 10000
const KEPT = BOARD_LIVE + 2
/** A live frame's picture is taken again this often while it is shown and used. */
const REFRESH_MS = 2500
/** Between the pictures of a refresh, so several frames don't stall the event loop back to back. */
const REFRESH_STAGGER_MS = 30
/** Pictures are kept no wider than this (device px): a frame that small on screen needs no more,
 *  and one larger is live. */
const PICTURE_WIDEST = BOARD_WIDE
/** The site's other pages: at most this many. */
const PAGES_MOST = 8

/** Where a frame goes when another went to `to`: the same path, query and hash at `address`'s
 *  origin. Exported for the tests. */
export function follow(address: string, to: string): string | undefined {
  try {
    const from = new URL(to)
    const at = new URL(address)
    return new URL(from.pathname + from.search + from.hash, at.origin).toString()
  } catch {
    return undefined
  }
}

/** The page as a frame `width` wide in a view `view` big: its layout's size, and how much smaller
 *  (or larger) it is drawn. Exported for the tests. */
export function fitOf(width: number, view: { width: number; height: number }) {
  const scale = view.width > 0 ? view.width / width : 1
  return { scale, layout: { width, height: Math.max(1, Math.round(view.height / scale)) } }
}

/** The site's other pages, from the links on one of them: same origin, another path, each once,
 *  `most` at most, in the order they come. Exported for the tests. */
export function otherPages(at: string, links: Array<{ href: string; text: string }>, most = PAGES_MOST): BoardPane[] {
  let here: URL
  try {
    here = new URL(at)
  } catch {
    return []
  }
  const seen = new Set([here.pathname.replace(/\/$/, "") || "/"])
  const out: BoardPane[] = []
  for (const l of links) {
    if (out.length >= most) break
    let u: URL
    try {
      u = new URL(l.href, here)
    } catch {
      continue
    }
    if (u.origin !== here.origin || !WEB.test(u.protocol)) continue
    // Not a file to download.
    if (/\.(pdf|zip|png|jpe?g|gif|svg|webp|mp4|mov|xml|json|txt|css|js)$/i.test(u.pathname)) continue
    const key = u.pathname.replace(/\/$/, "") || "/"
    if (seen.has(key)) continue
    seen.add(key)
    const text = l.text.replace(/\s+/g, " ").trim()
    out.push({ label: text && text.length <= 40 ? text : key, address: u.origin + u.pathname + u.search, width: BOARD_DESKTOP, row: BOARD_ROWS.pages })
  }
  return out
}

/** Where the window wants frames live, the cap held: the first `most` asked for, in the frames'
 *  order (the window asks for the nearest the middle); null for the rest. Exported for the tests. */
export function wanted(asked: Array<Rect | null>, frames: number, most = BOARD_LIVE): Array<Rect | null> {
  let n = 0
  return Array.from({ length: frames }, (_, i) => {
    const r = asked[i] ?? null
    return r && ++n <= most ? r : null
  })
}

/** Whether a picture `picWidth` device px wide (and showing `cover` of the frame's height) is too
 *  small for the frame shown `shown` (its view's rect, DIP) at `sf` device px per DIP: shown
 *  larger than it was taken (a picture as wide as PICTURE_WIDEST is wide enough), or more of
 *  its height in sight. Exported for the tests. */
export function sharper(pic: { width: number; cover: number } | undefined, shown: Rect, sf: number, frame: { width: number; height: number }): boolean {
  if (!pic) return true
  if (pic.width < PICTURE_WIDEST && shown.width * sf > pic.width * 1.1) return true
  const scale = shown.width / frame.width
  return Math.min(1, shown.height / scale / frame.height) > pic.cover + 0.02
}

/** Lets the event loop run (IPC, timers) between the slow steps of a picture. */
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

/** The links of a page, read in an isolated world (the page's scripts don't see it). */
const LINKS = `[...document.querySelectorAll("a[href]")].slice(0, 400).map((a) => ({ href: a.href, text: (a.innerText || a.getAttribute("aria-label") || "").slice(0, 80) }))`

export function createBoard(window: BrowserWindow, opts: BoardOptions): Board {
  const { log } = opts
  let disposed = false
  /** Where a row's frames are scrolled: the last fraction one of them said. */
  const rowScroll = new Map<string, number>()
  const rowOf = (spec: BoardPane) => spec.row ?? BOARD_ROWS.chosen
  const together = (row: string) => !BOARD_APART.includes(row)

  /** What draws a frame's page now: a view in the window (live), or a scout out of sight. */
  type Renderer = {
    kind: "view" | "scout"
    wc: WebContents
    view?: WebContentsView
    scout?: BrowserWindow
    committed: boolean
    /** The board sent it somewhere: its next document is not one the others follow. */
    sent: boolean
    /** Its first load has stopped: it can be shown. */
    ready: boolean
    /** Where the view is (a view's). */
    rect: Rect | null
    shown: boolean
    timers: Array<ReturnType<typeof setTimeout>>
    /** A scout's next paint is wanted: its picture. */
    onPaint?: (image: NativeImage) => void
    /** Its page may have changed since its last picture: a load, a scroll, input in it. */
    touched: boolean
    /** A field of its page (or a frame of it) has the keyboard (board-preload.ts). */
    typing: boolean
    /** Kept hidden, no longer live: until this ends it (a view's). */
    keep?: ReturnType<typeof setTimeout>
  }
  type Frame = {
    id: string
    spec: BoardPane
    row: string
    /** Where its page is (the last known, with no renderer). */
    url: string
    loading: boolean
    error?: string
    r?: Renderer
    /** Where the window wants it live, or null. */
    want: Rect | null
    /** Its own scroll (a frame of a row apart). */
    scroll: number
    picture?: string
    /** Its picture's width, device px. */
    picWidth: number
    shot: number
    cover: number
    /** Its picture is of another page than it is at now, or there is none: a scout is due. */
    stale: boolean
    /** A scout was tried and failed: not again. */
    scouted: boolean
  }

  const frames: Frame[] = []
  let made = 0
  const byId = (id: unknown) => frames.find((f) => f.id === id)
  const add = (list: BoardPane[]) => {
    for (const spec of list.slice(0, Math.max(0, BOARD_FRAMES - frames.length))) {
      const row = rowOf(spec)
      frames.push({ id: `f${++made}`, spec: { ...spec, row }, row, url: spec.address, loading: false, want: null, scroll: 0, picWidth: 0, shot: 0, cover: 1, stale: true, scouted: false })
      if (together(row) && !rowScroll.has(row)) rowScroll.set(row, opts.scroll ?? 0)
    }
  }
  add(opts.panes)
  /** The window has said where things go at least once: until then, nothing is loaded. */
  let told = false
  /** The site's other pages were looked for. */
  let discovered = !opts.discover

  const gone = (r: Renderer | undefined): r is undefined => !r || disposed || r.wc.isDestroyed()
  const scrollFor = (f: Frame) => (together(f.row) ? (rowScroll.get(f.row) ?? 0) : f.scroll)

  // ── a renderer's page ─────────────────────────────────────────────────────────────────────────

  /** The frame's width and scale, as its view's size has it (a scout's is its window's size). */
  function emulate(f: Frame) {
    const r = f.r
    if (gone(r) || !r.committed || r.wc.isCrashed()) return
    const w = f.spec.width ?? BOARD_DESKTOP
    const phone = w <= PHONE_WIDEST
    if (r.kind === "scout") {
      const size = frameSize(f.spec)
      return void r.wc.enableDeviceEmulation({ screenPosition: phone ? "mobile" : "desktop", screenSize: size, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, viewSize: size, scale: 1 })
    }
    if (!r.rect) return
    const { scale, layout } = fitOf(w, r.rect)
    r.wc.enableDeviceEmulation({ screenPosition: phone ? "mobile" : "desktop", screenSize: layout, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, viewSize: layout, scale })
  }

  function theme(f: Frame) {
    const r = f.r
    const t = f.spec.theme
    if (!t || gone(r) || !r.committed || r.wc.isCrashed()) return
    const d = r.wc.debugger
    try {
      if (!d.isAttached()) d.attach("1.3")
    } catch (err) {
      return log("warn", "board: the debugger would not attach, the frame keeps the system's colours", { error: String(err) })
    }
    d.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: t }] }).catch((err) => {
      if (!gone(f.r)) log("warn", "board: the colour scheme was refused", { error: String(err) })
    })
  }

  function tellScroll(f: Frame) {
    const r = f.r
    if (!gone(r) && r.committed) r.wc.send(TOLD, scrollFor(f))
  }

  function load(f: Frame, to: string) {
    f.url = to
    f.error = undefined
    const r = f.r
    if (gone(r)) {
      // No page of its own now: its picture is of where it was.
      f.stale = true
      return
    }
    r.sent = true
    void r.wc.loadURL(to).catch(() => {})
  }

  /** A picture of the frame's page as it is drawn now. */
  async function snap(f: Frame) {
    const r = f.r
    if (gone(r) || !r.committed || r.wc.isCrashed() || (r.kind === "view" && !r.shown)) return
    const rect = r.rect
    // (Input from here on is after this picture.)
    r.touched = false
    let img: NativeImage | undefined
    try {
      // (An offscreen window's capturePage is a pixel: its picture is the next frame it paints.)
      img = r.kind === "scout" ? await painted(r) : await r.wc.capturePage()
    } catch {
      return
    }
    if (disposed || f.r !== r || !img || img.isEmpty()) return
    let width = img.getSize().width
    if (width > PICTURE_WIDEST) {
      img = img.resize({ width: PICTURE_WIDEST, quality: "good" })
      width = PICTURE_WIDEST
    }
    // Scaling and encoding a large frame are both slow: let the event loop run between them.
    await tick()
    if (disposed || f.r !== r || !img || img.isEmpty()) return
    f.picture = `data:image/jpeg;base64,${img.toJPEG(82).toString("base64")}`
    f.picWidth = width
    f.shot++
    f.stale = false
    // A view cut at the room's bottom shows the frame's top part only.
    if (r.kind === "view" && rect) {
      const { scale } = fitOf(f.spec.width ?? BOARD_DESKTOP, rect)
      f.cover = Math.min(1, rect.height / scale / frameSize(f.spec).height)
    } else f.cover = 1
    opts.onChange()
  }

  /** A scout's next paint, all of it painted again, sooner than its loading pace. */
  function painted(r: Renderer): Promise<NativeImage | undefined> {
    return new Promise((done) => {
      const t = setTimeout(() => {
        r.onPaint = undefined
        done(undefined)
      }, PAINT_WAIT_MS)
      r.onPaint = (image) => {
        clearTimeout(t)
        r.onPaint = undefined
        done(image)
      }
      r.wc.setFrameRate(30)
      r.wc.invalidate()
    })
  }

  function later(r: Renderer, ms: number, fn: () => void) {
    const t = setTimeout(() => {
      r.timers = r.timers.filter((x) => x !== t)
      if (!gone(r)) fn()
    }, ms)
    r.timers.push(t)
  }

  /** Its picture again in a moment, once (a later ask replaces an earlier). */
  const resnaps = new Map<Frame, ReturnType<typeof setTimeout>>()
  function resnap(f: Frame, ms: number) {
    clearTimeout(resnaps.get(f))
    resnaps.set(
      f,
      setTimeout(() => {
        resnaps.delete(f)
        void snap(f)
      }, ms),
    )
  }

  function make(f: Frame, kind: "view" | "scout"): Renderer {
    const webPreferences = {
      partition: opts.partition,
      preload: opts.preload,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      backgroundThrottling: kind === "view",
      focusOnNavigation: false,
    }
    let r: Renderer
    if (kind === "view") {
      const view = new WebContentsView({ webPreferences })
      view.setBorderRadius(RADIUS)
      view.setVisible(false)
      window.contentView.addChildView(view)
      r = { kind, view, wc: view.webContents, committed: false, sent: true, ready: false, rect: null, shown: false, timers: [], touched: false, typing: false }
    } else {
      const size = frameSize(f.spec)
      const scout = new BrowserWindow({ show: false, width: size.width, height: size.height, useContentSize: true, frame: false, webPreferences: { ...webPreferences, offscreen: true } })
      // (A new window is no larger than the screen: a frame taller than it, or any in a headless
      // run, whose screen is a pixel. Said again, it is the frame's size.)
      scout.setContentSize(size.width, size.height)
      // (Each paint is a copy of the whole bitmap: few while it loads, only the one asked for kept.)
      scout.webContents.setFrameRate(SCOUT_FPS)
      r = { kind, scout, wc: scout.webContents, committed: false, sent: true, ready: false, rect: null, shown: false, timers: [], touched: false, typing: false }
      const s = r
      scout.webContents.on("paint", (_e, _dirty, image) => s.onPaint?.(image))
    }
    f.r = r
    const { wc } = r
    wc.setAudioMuted(true)
    wc.setWindowOpenHandler(({ url }) => {
      // A link for a new window: in this frame, which its row follows.
      if (kind === "view" && WEB.test(url)) void wc.loadURL(url).catch(() => {})
      return { action: "deny" }
    })
    wc.on("will-frame-navigate", (event) => {
      if (!(event.isMainFrame ? WEB : IN_PAGE).test(event.url)) event.preventDefault()
    })
    wc.on("will-redirect", (event) => {
      if (!(event.isMainFrame ? WEB : IN_PAGE).test(event.url)) event.preventDefault()
    })
    const arrived = (to: string) => {
      const mine = r.sent
      r.sent = false
      if (f.r !== r) return
      f.url = to
      opts.onChange()
      if (mine || kind === "scout" || !together(f.row)) return
      // The reviewer went somewhere in this frame: the others of its row go there too.
      for (const q of frames) {
        if (q === f || q.row !== f.row) continue
        const there = follow(q.spec.address, to)
        if (there && there !== q.url) load(q, there)
      }
      pump()
    }
    wc.on("did-navigate", (_e, to) => {
      r.committed = true
      r.typing = false
      emulate(f)
      theme(f)
      arrived(to)
    })
    wc.on("did-navigate-in-page", (_e, to, isMain) => void (isMain && arrived(to)))
    wc.on("did-start-loading", () => {
      if (f.r !== r) return
      f.loading = true
      opts.onChange()
    })
    wc.on("did-stop-loading", () => {
      if (f.r !== r) return
      f.loading = false
      const first = !r.ready
      r.ready = true
      r.touched = true
      tellScroll(f)
      if (kind === "view") {
        if (first) place(f)
        resnap(f, 400)
      } else {
        later(r, SCOUT_SETTLE_MS, () => void snap(f).then(() => scouted(f, r)))
      }
      if (!discovered && f.row === BOARD_ROWS.page && r.committed) discover(f)
      opts.onChange()
    })
    wc.on("did-fail-load", (_e, code, description, _url, isMain) => {
      // -3: one load was replaced by another.
      if (!isMain || code === -3 || f.r !== r) return
      r.sent = false
      f.error = description || `Error ${code}`
      opts.onChange()
    })
    wc.on("render-process-gone", () => {
      if (f.r !== r) return
      f.error = "The page's renderer is gone."
      opts.onChange()
    })
    wc.ipc.on(TYPING, (event, typing: unknown) => {
      // (A field of the page has the keyboard: the canvas's keys are the page's from then on.)
      if (event.senderFrame !== wc.mainFrame || typeof typing !== "boolean" || f.r !== r) return
      r.typing = typing
    })
    wc.ipc.on(SAYS, (event, at: unknown) => {
      if (event.senderFrame !== wc.mainFrame || typeof at !== "number" || !Number.isFinite(at) || f.r !== r || kind === "scout") return
      const to = Math.min(1, Math.max(0, at))
      r.touched = true
      resnap(f, 300)
      if (!together(f.row)) return void (f.scroll = to)
      rowScroll.set(f.row, to)
      for (const q of frames)
        if (q !== f && q.row === f.row) {
          tellScroll(q)
          if (q.r) q.r.touched = true
          // (Pictured now if shown; one kept hidden, once it is shown again.)
          resnap(q, 300)
        }
    })
    if (kind === "view") {
      wc.on("before-input-event", (event, input) => {
        // (Keys only: the pointer comes as before-mouse-event.)
        if (input.type === "keyDown" || input.type === "keyUp" || input.type === "char") r.touched = true
        if (input.type !== "keyDown") return
        // Esc, or the board's own key (shared/keys.ts), closes it; its canvas keys are the window's.
        const k = keyOf(input, process.platform === "darwin")
        if (input.key === "Escape" || k === "board") {
          event.preventDefault()
          opts.onKey("close")
        } else if ((k === "board-fit" || k === "board-actual") && !r.typing) {
          event.preventDefault()
          opts.onKey(k === "board-fit" ? "fit" : "actual")
        }
      })
      // A pinch (a wheel with control, as Chromium has it) or mod+wheel over a live frame zooms
      // the canvas, not the page: every view is hidden at once, so the rest of the gesture
      // reaches the window, and the window is told.
      wc.on("before-mouse-event", (event, mouse) => {
        // A press, a release, a wheel may change the page; the pointer crossing it does not
        // (hover styles aside: not worth a picture each time).
        if (mouse.type === "mouseDown" || mouse.type === "mouseUp" || mouse.type === "mouseWheel") r.touched = true
        if (mouse.type !== "mouseWheel") return
        const m = mouse.modifiers ?? []
        if (!m.includes("control") && !m.includes("meta")) return
        event.preventDefault()
        hideAll()
        opts.onKey("move")
      })
    }
    load(f, f.url)
    return r
  }

  function free(f: Frame) {
    const r = f.r
    f.r = undefined
    f.loading = false
    clearTimeout(resnaps.get(f))
    resnaps.delete(f)
    if (!r) return
    unkeep(f, r)
    for (const t of r.timers) clearTimeout(t)
    if (r.view && !window.isDestroyed()) window.contentView.removeChildView(r.view)
    if (!r.wc.isDestroyed()) {
      if (r.wc.debugger.isAttached()) r.wc.debugger.detach()
      r.wc.close()
    }
    if (r.scout && !r.scout.isDestroyed()) r.scout.destroy()
  }

  // ── live frames ───────────────────────────────────────────────────────────────────────────────
  // (A frame's view is kept hidden while it is not wanted: `keep`, below.)

  /** A live frame's view where the window wants it, shown once its page has loaded. */
  function place(f: Frame) {
    const r = f.r
    const want = f.want
    if (gone(r) || r.kind !== "view" || !r.view) return
    if (!want) {
      if (r.shown) r.view.setVisible(false)
      r.shown = false
      return
    }
    const same = r.rect && want.x === r.rect.x && want.y === r.rect.y && want.width === r.rect.width && want.height === r.rect.height
    if (!same) {
      r.rect = want
      r.view.setBounds(want)
      emulate(f)
    }
    if (!r.ready || r.shown) return
    r.view.setVisible(true)
    r.shown = true
    // Its picture again only if the page may have changed since, or it is shown larger than its
    // picture was taken: a rest after a pan, nothing else changed, takes none.
    if (r.touched || sharper(f.shot ? { width: f.picWidth, cover: f.cover } : undefined, want, scaleFactor(), frameSize(f.spec))) resnap(f, 500)
    opts.onChange()
  }

  const scaleFactor = () => {
    try {
      return screen.getDisplayMatching(window.getBounds()).scaleFactor || 1
    } catch {
      return 1
    }
  }

  // ── views kept hidden, no longer live ─────────────────────────────────────────────────────────

  /** Kept, oldest first. */
  const kept: Frame[] = []
  function keep(f: Frame) {
    const r = f.r
    if (gone(r) || r.kind !== "view") return
    if (r.shown) {
      r.view!.setVisible(false)
      r.shown = false
    }
    if (r.keep) return
    kept.push(f)
    r.keep = setTimeout(() => {
      r.keep = undefined
      if (f.r === r && !f.want) letGo(f)
    }, KEEP_MS)
  }
  function unkeep(f: Frame, r: Renderer) {
    clearTimeout(r.keep)
    r.keep = undefined
    const i = kept.indexOf(f)
    if (i >= 0) kept.splice(i, 1)
  }
  /** A kept view's page ended: its picture is of what it showed, unless it changed out of sight
   *  (a scroll of its row, a load), when a scout pictures it again. */
  function letGo(f: Frame) {
    const r = f.r
    if (!gone(r) && (r.touched || !f.shot)) f.stale = true
    free(f)
    opts.onChange()
    pump()
  }
  /** KEPT views at most: the longest kept go first. */
  function trim() {
    let views = frames.filter((f) => !gone(f.r) && f.r.kind === "view").length
    while (views > KEPT && kept.length) {
      letGo(kept[0]!)
      views--
    }
  }

  function hideAll() {
    for (const f of frames) {
      const r = f.r
      if (!gone(r) && r.kind === "view" && r.shown) {
        r.view!.setVisible(false)
        r.shown = false
      }
    }
    opts.onChange()
  }

  // ── pictures of frames never live ─────────────────────────────────────────────────────────────

  function scouted(f: Frame, r: Renderer) {
    if (f.r !== r) return
    if (f.stale) f.scouted = true
    free(f)
    opts.onChange()
    pump()
  }

  /** Scouts for the frames with no picture (or one of another page), a few at a time, those the
   *  window wants live left to their views. */
  function pump() {
    if (disposed || !told) return
    let busy = frames.filter((f) => f.r?.kind === "scout").length
    for (const f of frames) {
      if (busy >= SCOUTS) break
      if (f.r || f.want || !f.stale || f.scouted) continue
      busy++
      const r = make(f, "scout")
      later(r, SCOUT_MOST_MS, () => void snap(f).then(() => scouted(f, r)))
    }
  }

  // ── the site's other pages ────────────────────────────────────────────────────────────────────

  function discover(f: Frame) {
    discovered = true
    const r = f.r
    if (gone(r)) return
    const at = r.wc.getURL()
    void r.wc
      .executeJavaScriptInIsolatedWorld(998, [{ code: LINKS }])
      .then((links: unknown) => {
        if (disposed || !Array.isArray(links)) return
        const pages = otherPages(
          at,
          links.filter((l): l is { href: string; text: string } => !!l && typeof l.href === "string" && typeof l.text === "string"),
        ).filter((p) => !frames.some((q) => q.url === p.address))
        if (!pages.length) return
        add(pages)
        log("info", "board: the site's other pages", { pages: pages.length })
        opts.onChange()
        pump()
      })
      .catch(() => {})
  }

  // Only the views the reviewer did something in: an idle board takes no pictures. Each one is
  // pictured a little after the one before it, so several frames don't block back to back.
  const refreshTimers = new Set<ReturnType<typeof setTimeout>>()
  const refresh = setInterval(() => {
    let delay = 0
    for (const f of frames)
      if (f.r?.kind === "view" && f.r.shown && f.r.touched && !f.loading) {
        // (`snap` clears `touched`, once it does take the picture: a view hidden meanwhile keeps it.)
        const r = f.r
        const at = delay
        delay += REFRESH_STAGGER_MS
        if (!at) {
          void snap(f)
          continue
        }
        const timer = setTimeout(() => {
          refreshTimers.delete(timer)
          if (!disposed && f.r === r && r.touched) void snap(f)
        }, at)
        refreshTimers.add(timer)
      }
  }, REFRESH_MS)

  log("info", "board: opened", { frames: frames.length })

  return {
    panes: () =>
      frames.map((f) => ({
        ...f.spec,
        id: f.id,
        url: gone(f.r) ? f.url : f.r.wc.getURL() || f.url,
        loading: f.loading,
        live: !gone(f.r) && f.r.kind === "view" && f.r.shown,
        ...(f.shot ? { shot: f.shot, cover: f.cover } : {}),
        ...(f.error ? { error: f.error } : {}),
      })),
    setBounds({ moving, live }) {
      if (disposed) return
      told = true
      if (moving) {
        // Moving (or covered): hidden at once, kept for when it stops.
        for (const f of frames) f.want = null
        hideAll()
        return
      }
      // At rest (some frames live, or none large enough).
      const want = wanted(live, frames.length)
      for (const [i, f] of frames.entries()) f.want = want[i] ?? null
      // Wanted again: a kept view is the frame's view again, as it was.
      for (const f of frames) if (f.want && !gone(f.r) && f.r.kind === "view") unkeep(f, f.r)
      // No longer wanted: pictured as it is (when shown), hidden, kept a while.
      for (const f of frames) {
        const r = f.r
        if (f.want || gone(r) || r.kind !== "view" || r.keep) continue
        if (r.shown) void snap(f).then(() => f.r === r && !f.want && (keep(f), trim(), opts.onChange()))
        else keep(f)
      }
      for (const f of frames) {
        if (!f.want) continue
        // One being pictured out of sight is a view instead.
        if (f.r?.kind === "scout") free(f)
        if (!f.r) make(f, "view")
        place(f)
      }
      trim()
      pump()
      opts.onChange()
    },
    async scrollOf(id) {
      const f = byId(id)
      if (!f) return 0
      const r = f.r
      if (gone(r) || !r.committed) return scrollFor(f)
      const at = (await r.wc
        .executeJavaScriptInIsolatedWorld(998, [{ code: "(() => { const r = document.documentElement.scrollHeight - innerHeight; return r > 0 ? scrollY / r : 0 })()" }])
        .catch(() => 0)) as unknown
      return typeof at === "number" && Number.isFinite(at) ? Math.min(1, Math.max(0, at)) : 0
    },
    picture: (id) => byId(id)?.picture ?? null,
    add(list) {
      if (disposed) return
      add(list)
      opts.onChange()
      pump()
    },
    dispose() {
      if (disposed) return
      clearInterval(refresh)
      for (const t of refreshTimers) clearTimeout(t)
      refreshTimers.clear()
      for (const f of frames) free(f)
      disposed = true
      log("info", "board: closed")
    },
  }
}
