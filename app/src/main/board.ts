// The board: a canvas of frames in the app window, each a page of the site under review, in rows
// (the open page four ways, the site's other pages, takes). What it shows is a list of frames
// (BoardPane in shared/types.ts): an address, a width to lay the page out at, a colour scheme, a
// row. The window (renderer/board.tsx) draws the canvas, pans and zooms it, and says which frames
// are to be live and where; this file makes them so.
//
// Each live frame is a whole page with a renderer of its own, so:
//   · at most BOARD_LIVE are live (a WebContentsView each, over the window). Every other frame
//     is a picture of itself, taken when it was last live, which the window draws. A view no
//     longer wanted live, the canvas at rest, has its picture taken and its page ended;
//   · while the canvas moves the window says so (no frame live): every view is hidden at once,
//     and kept, for the window's pictures to move smoothly; a view's picture is kept fresh while
//     it is shown (after a load, a scroll, and every few seconds after the reviewer did something
//     in it), so the one moved is the page as it was;
//   · a frame that has never been live loads once, out of sight, for its picture (a "scout": an
//     offscreen window at the frame's size), SCOUTS at a time, and ends;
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
import { BrowserWindow, WebContentsView, type NativeImage, type WebContents } from "electron"
import { BOARD_APART, BOARD_DESKTOP, BOARD_FRAMES, BOARD_LIVE, BOARD_ROWS, PHONE_WIDEST, frameSize, type BoardPane, type BoardPaneState, type Rect } from "../shared/types"

/** What the controller has of the board: nothing of Electron. */
export type Board = {
  panes(): BoardPaneState[]
  /** Where each frame that is to be live goes in the window (the window's own pixels, DIP), in
   *  order; null for a picture. All null: the canvas is moving (or covered). */
  setBounds(rects: Array<Rect | null>): void
  /** How far down frame `i` is scrolled now, as a fraction (0 when it can't be read). */
  scrollOf(i: number): Promise<number>
  /** Frame `i`'s last picture, a JPEG's data: address. */
  picture(i: number): string | null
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
const WEB = /^https?:/i
const IN_PAGE = /^(https?|about|data|blob):/i
const RADIUS = 6
/** Frames loaded out of sight for their pictures at once. */
const SCOUTS = 2
/** A scout's page is pictured this long after it stops loading (fonts, images, first effects),
 *  or after SCOUT_MOST however far it got. */
const SCOUT_SETTLE_MS = 700
const SCOUT_MOST_MS = 15000
/** A live frame's picture is taken again this often while it is shown and used. */
const REFRESH_MS = 2500
/** Pictures are kept no wider than this (device px): a frame that small on screen needs no more,
 *  and one larger is live. */
const PICTURE_WIDEST = 1440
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
    /** A scout's last frame painted. */
    painted?: NativeImage
    /** The reviewer did something in it since its last picture (a view's). */
    touched: boolean
  }
  type Frame = {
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
    shot: number
    cover: number
    /** Its picture is of another page than it is at now, or there is none: a scout is due. */
    stale: boolean
    /** A scout was tried and failed: not again. */
    scouted: boolean
  }

  const frames: Frame[] = []
  const add = (list: BoardPane[]) => {
    for (const spec of list.slice(0, Math.max(0, BOARD_FRAMES - frames.length))) {
      const row = rowOf(spec)
      frames.push({ spec: { ...spec, row }, row, url: spec.address, loading: false, want: null, scroll: 0, shot: 0, cover: 1, stale: true, scouted: false })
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
    let img: NativeImage
    try {
      // (An offscreen window's capturePage is a pixel: its picture is its last frame painted.)
      img = r.kind === "scout" ? (r.painted ?? (await r.wc.capturePage())) : await r.wc.capturePage()
    } catch {
      return
    }
    if (disposed || f.r !== r || img.isEmpty()) return
    const size = img.getSize()
    if (size.width > PICTURE_WIDEST) img = img.resize({ width: PICTURE_WIDEST, quality: "good" })
    f.picture = `data:image/jpeg;base64,${img.toJPEG(82).toString("base64")}`
    f.shot++
    f.stale = false
    // A view cut at the room's bottom shows the frame's top part only.
    if (r.kind === "view" && rect) {
      const { scale } = fitOf(f.spec.width ?? BOARD_DESKTOP, rect)
      f.cover = Math.min(1, rect.height / scale / frameSize(f.spec).height)
    } else f.cover = 1
    opts.onChange()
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
      r = { kind, view, wc: view.webContents, committed: false, sent: true, ready: false, rect: null, shown: false, timers: [], touched: false }
    } else {
      const size = frameSize(f.spec)
      const scout = new BrowserWindow({ show: false, width: size.width, height: size.height, useContentSize: true, frame: false, webPreferences: { ...webPreferences, offscreen: true } })
      // (A new window is no larger than the screen: a frame taller than it, or any in a headless
      // run, whose screen is a pixel. Said again, it is the frame's size.)
      scout.setContentSize(size.width, size.height)
      scout.webContents.setFrameRate(4)
      r = { kind, scout, wc: scout.webContents, committed: false, sent: true, ready: false, rect: null, shown: false, timers: [], touched: false }
      const s = r
      scout.webContents.on("paint", (_e, _dirty, image) => void (s.painted = image))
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
    wc.ipc.on(SAYS, (event, at: unknown) => {
      if (event.senderFrame !== wc.mainFrame || typeof at !== "number" || !Number.isFinite(at) || f.r !== r || kind === "scout") return
      const to = Math.min(1, Math.max(0, at))
      resnap(f, 300)
      if (!together(f.row)) return void (f.scroll = to)
      rowScroll.set(f.row, to)
      for (const q of frames)
        if (q !== f && q.row === f.row) {
          tellScroll(q)
          resnap(q, 300)
        }
    })
    if (kind === "view") {
      wc.on("before-input-event", (event, input) => {
        r.touched = true
        if (input.type !== "keyDown") return
        const mod = process.platform === "darwin" ? input.meta : input.control
        const board = mod && input.shift && !input.alt && (input.key.toLowerCase() === "b" || input.code === "KeyB")
        if (input.key === "Escape" || board) {
          event.preventDefault()
          opts.onKey("close")
        } else if (input.shift && !mod && !input.alt && (input.code === "Digit1" || input.code === "Digit0")) {
          event.preventDefault()
          opts.onKey(input.code === "Digit1" ? "fit" : "actual")
        }
      })
      // A pinch (a wheel with control, as Chromium has it) or mod+wheel over a live frame zooms
      // the canvas, not the page: every view is hidden at once, so the rest of the gesture
      // reaches the window, and the window is told.
      wc.on("before-mouse-event", (event, mouse) => {
        if (mouse.type !== "mouseMove" || mouse.button) r.touched = true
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
    for (const t of r.timers) clearTimeout(t)
    if (r.view && !window.isDestroyed()) window.contentView.removeChildView(r.view)
    if (!r.wc.isDestroyed()) {
      if (r.wc.debugger.isAttached()) r.wc.debugger.detach()
      r.wc.close()
    }
    if (r.scout && !r.scout.isDestroyed()) r.scout.destroy()
  }

  // ── live frames ───────────────────────────────────────────────────────────────────────────────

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
    // At this zoom, its picture as it is now (and a sharper one than a smaller view's).
    resnap(f, 500)
    opts.onChange()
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

  // Only the views the reviewer did something in: an idle board takes no pictures.
  const refresh = setInterval(() => {
    for (const f of frames)
      if (f.r?.kind === "view" && f.r.shown && f.r.touched && !f.loading) {
        f.r.touched = false
        void snap(f)
      }
  }, REFRESH_MS)

  log("info", "board: opened", { frames: frames.length })

  return {
    panes: () =>
      frames.map((f) => ({
        ...f.spec,
        url: gone(f.r) ? f.url : f.r.wc.getURL() || f.url,
        loading: f.loading,
        live: !gone(f.r) && f.r.kind === "view" && f.r.shown,
        ...(f.shot ? { shot: f.shot, cover: f.cover } : {}),
        ...(f.error ? { error: f.error } : {}),
      })),
    setBounds(rects) {
      if (disposed) return
      told = true
      let n = 0
      for (const [i, f] of frames.entries()) {
        const r = rects[i] ?? null
        f.want = r && ++n <= BOARD_LIVE ? r : null
      }
      const moving = frames.every((f) => !f.want)
      if (moving) {
        // Moving (or covered): hidden at once, kept for when it stops.
        hideAll()
        return
      }
      // At rest: a view no longer wanted is pictured as it is and ended.
      for (const f of frames) {
        const r = f.r
        if (f.want || gone(r) || r.kind !== "view") continue
        const end = () => {
          if (f.r === r && !f.want) free(f)
          opts.onChange()
          pump()
        }
        if (r.shown) void snap(f).then(end)
        else end()
      }
      for (const f of frames) {
        if (!f.want) continue
        // One being pictured out of sight is a view instead.
        if (f.r?.kind === "scout") free(f)
        if (!f.r) make(f, "view")
        place(f)
      }
      pump()
      opts.onChange()
    },
    async scrollOf(i) {
      const f = frames[i]
      if (!f) return 0
      const r = f.r
      if (gone(r) || !r.committed) return scrollFor(f)
      const at = (await r.wc
        .executeJavaScriptInIsolatedWorld(998, [{ code: "(() => { const r = document.documentElement.scrollHeight - innerHeight; return r > 0 ? scrollY / r : 0 })()" }])
        .catch(() => 0)) as unknown
      return typeof at === "number" && Number.isFinite(at) ? Math.min(1, Math.max(0, at)) : 0
    },
    picture: (i) => frames[i]?.picture ?? null,
    add(list) {
      if (disposed) return
      add(list)
      opts.onChange()
      pump()
    },
    dispose() {
      if (disposed) return
      clearInterval(refresh)
      for (const f of frames) free(f)
      disposed = true
      log("info", "board: closed")
    },
  }
}
