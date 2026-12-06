// The board: several live pages side by side in the app window, one WebContentsView each, which
// scroll and navigate together. What it shows is a list of panes (BoardPane in shared/types.ts):
// an address, a width to lay the page out at, a colour scheme. The open page four ways (a phone's
// and a desktop's, light and dark) is one list; variations of a change, each at its own address,
// are another. The board knows nothing of either.
//
// Each pane is a whole page with a renderer of its own, so:
//   · at most BOARD_MAX panes, made when the board opens and closed (their renderers ended) when
//     it closes; nothing of them is kept;
//   · no overlay: a pane is the plain page. Its preload (board-preload.ts) only says and sets the
//     page's scroll;
//   · throttled when hidden, muted, no new windows, no downloads (the session refuses a download
//     that is not the page's own view's, page.ts), nothing but the web.
// The panes are in the session of the page under review (the same partition): a site's login and
// storage are the same in every pane as in the page.
//
// A pane's width: laid out that many CSS pixels wide however wide its view is, by Chromium's own
// device emulation (as the page's phone is, page.ts), drawn smaller to fit (`scale`). A phone's
// width (PHONE_WIDEST or narrower) is a phone's viewport, its meta tag counted. As with the page,
// never before the view's first navigation has committed: Chromium crashes on it then.
// A pane's colour scheme: `prefers-color-scheme` over the DevTools protocol (the system's theme,
// nativeTheme, is the whole app's), attached once the first navigation has committed and said
// again after each one.
//
// Together: a pane's scroll, as a fraction of how far its document scrolls, is set in the
// others (near enough the same place in pages of different heights). A pane that goes to another
// page (a link, the back button) takes the others there: the same path, query and hash at each
// one's own origin. A pane the board sent somewhere does not send the others in turn.
import { WebContentsView, type BrowserWindow, type WebContents } from "electron"
import { BOARD_MAX, PHONE_WIDEST, type BoardPane, type BoardPaneState, type Rect } from "../shared/types"

/** What the controller has of the board: nothing of Electron. */
export type Board = {
  panes(): BoardPaneState[]
  /** Where each pane's view sits in the window (the window's own pixels, DIP), in order; null
   *  hides one. */
  setBounds(rects: Array<Rect | null>): void
  /** How far down pane `i` is scrolled now, as a fraction (0 when it can't be read). */
  scrollOf(i: number): Promise<number>
  /** Ends every pane's page and takes its view out of the window. */
  dispose(): void
}

export type BoardOptions = {
  panes: BoardPane[]
  /** The page under review's session, by its partition's name. */
  partition: string
  /** board-preload.cjs. */
  preload: string
  /** Where the panes start, scrolled (a fraction): the page's, as the board opens. */
  scroll?: number
  /** A pane's state changed (where it is, whether it loads). */
  onChange(): void
  /** A key the board answers, pressed in a pane: Esc, or the board's own key again. */
  onKey(key: "close"): void
  log(level: "info" | "warn" | "error", msg: string, data?: unknown): void
}

const SAYS = "b42:board-scroll"
const TOLD = "b42:board-scroll-to"
const WEB = /^https?:/i
const IN_PAGE = /^(https?|about|data|blob):/i
const RADIUS = 9

/** Where a pane goes when another went to `to`: the same path, query and hash at `address`'s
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

/** The page as a pane `width` wide in a view `view` big: its layout's size, and how much smaller
 *  it is drawn. Exported for the tests. */
export function fitOf(width: number, view: { width: number; height: number }) {
  const scale = view.width > 0 ? Math.min(1, view.width / width) : 1
  return { scale, layout: { width, height: Math.max(1, Math.round(view.height / scale)) } }
}

export function createBoard(window: BrowserWindow, opts: BoardOptions): Board {
  const { log } = opts
  const list = opts.panes.slice(0, BOARD_MAX)
  let disposed = false
  /** Where the panes are, scrolled: the last fraction one of them said. */
  let scroll = opts.scroll ?? 0

  type Pane = {
    spec: BoardPane
    view: WebContentsView
    wc: WebContents
    rect: Rect | null
    committed: boolean
    /** The board sent it somewhere: its next document is not one the others follow. */
    sent: boolean
    loading: boolean
    error?: string
  }

  const panes: Pane[] = list.map((spec) => {
    const view = new WebContentsView({
      webPreferences: {
        partition: opts.partition,
        preload: opts.preload,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: true,
        focusOnNavigation: false,
      },
    })
    view.setBorderRadius(RADIUS)
    view.setVisible(false)
    window.contentView.addChildView(view)
    const wc = view.webContents
    wc.setAudioMuted(true)
    return { spec, view, wc, rect: null, committed: false, sent: true, loading: false }
  })

  const gone = (p: Pane) => disposed || p.wc.isDestroyed()

  /** The pane's width and scale, as its view's size has it. */
  function emulate(p: Pane) {
    if (gone(p) || !p.committed || p.wc.isCrashed() || !p.rect) return
    const w = p.spec.width
    if (!w) return void p.wc.disableDeviceEmulation()
    const { scale, layout } = fitOf(w, p.rect)
    p.wc.enableDeviceEmulation({
      screenPosition: w <= PHONE_WIDEST ? "mobile" : "desktop",
      screenSize: layout,
      viewPosition: { x: 0, y: 0 },
      deviceScaleFactor: 0,
      viewSize: layout,
      scale,
    })
  }

  function theme(p: Pane) {
    const t = p.spec.theme
    if (!t || gone(p) || !p.committed || p.wc.isCrashed()) return
    const d = p.wc.debugger
    try {
      if (!d.isAttached()) d.attach("1.3")
    } catch (err) {
      return log("warn", "board: the debugger would not attach, the pane keeps the system's colours", { error: String(err) })
    }
    d.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: t }] }).catch((err) => {
      if (!gone(p)) log("warn", "board: the colour scheme was refused", { error: String(err) })
    })
  }

  function tellScroll(p: Pane) {
    if (!gone(p) && p.committed) p.wc.send(TOLD, scroll)
  }

  function load(p: Pane, to: string) {
    if (gone(p)) return
    p.sent = true
    p.error = undefined
    void p.wc.loadURL(to).catch(() => {})
  }

  for (const p of panes) {
    const { wc } = p
    wc.setWindowOpenHandler(({ url }) => {
      // A link for a new window: in this pane, which the others follow.
      if (WEB.test(url)) void wc.loadURL(url).catch(() => {})
      return { action: "deny" }
    })
    wc.on("will-frame-navigate", (event) => {
      if (!(event.isMainFrame ? WEB : IN_PAGE).test(event.url)) event.preventDefault()
    })
    wc.on("will-redirect", (event) => {
      if (!(event.isMainFrame ? WEB : IN_PAGE).test(event.url)) event.preventDefault()
    })
    const arrived = (to: string) => {
      const mine = p.sent
      p.sent = false
      opts.onChange()
      if (mine) return
      // The reviewer went somewhere in this pane: the others go there too.
      for (const q of panes) {
        if (q === p) continue
        const there = follow(q.spec.address, to)
        if (there && there !== q.wc.getURL()) load(q, there)
      }
    }
    wc.on("did-navigate", (_e, to) => {
      p.committed = true
      emulate(p)
      theme(p)
      arrived(to)
    })
    wc.on("did-navigate-in-page", (_e, to, isMain) => void (isMain && arrived(to)))
    wc.on("did-start-loading", () => ((p.loading = true), opts.onChange()))
    wc.on("did-stop-loading", () => {
      p.loading = false
      tellScroll(p)
      opts.onChange()
    })
    wc.on("did-fail-load", (_e, code, description, _url, isMain) => {
      // -3: one load was replaced by another.
      if (!isMain || code === -3) return
      p.sent = false
      p.error = description || `Error ${code}`
      opts.onChange()
    })
    wc.on("render-process-gone", () => {
      p.error = "The page's renderer is gone."
      opts.onChange()
    })
    wc.ipc.on(SAYS, (event, at: unknown) => {
      if (event.senderFrame !== wc.mainFrame || typeof at !== "number" || !Number.isFinite(at)) return
      scroll = Math.min(1, Math.max(0, at))
      for (const q of panes) if (q !== p) tellScroll(q)
    })
    wc.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return
      const mod = process.platform === "darwin" ? input.meta : input.control
      const board = mod && input.shift && !input.alt && (input.key.toLowerCase() === "b" || input.code === "KeyB")
      if (input.key === "Escape" || board) {
        event.preventDefault()
        opts.onKey("close")
      }
    })
    load(p, p.spec.address)
  }
  log("info", "board: opened", { panes: panes.length })

  return {
    panes: () =>
      panes.map((p) => ({
        ...p.spec,
        url: gone(p) ? "" : p.wc.getURL() || p.spec.address,
        loading: p.loading,
        ...(p.error ? { error: p.error } : {}),
      })),
    setBounds(rects) {
      if (disposed) return
      panes.forEach((p, i) => {
        const r = rects[i] ?? null
        const same = r && p.rect && r.x === p.rect.x && r.y === p.rect.y && r.width === p.rect.width && r.height === p.rect.height
        if (same || (!r && !p.rect)) return
        p.rect = r
        if (!r) return void p.view.setVisible(false)
        p.view.setBounds(r)
        p.view.setVisible(true)
        emulate(p)
      })
    },
    async scrollOf(i) {
      const p = panes[i]
      if (!p || gone(p) || !p.committed) return 0
      const at = (await p.wc
        .executeJavaScriptInIsolatedWorld(998, [{ code: "(() => { const r = document.documentElement.scrollHeight - innerHeight; return r > 0 ? scrollY / r : 0 })()" }])
        .catch(() => 0)) as unknown
      return typeof at === "number" && Number.isFinite(at) ? Math.min(1, Math.max(0, at)) : 0
    },
    dispose() {
      if (disposed) return
      disposed = true
      for (const p of panes) {
        if (!window.isDestroyed()) window.contentView.removeChildView(p.view)
        if (!p.wc.isDestroyed()) {
          if (p.wc.debugger.isAttached()) p.wc.debugger.detach()
          p.wc.close()
        }
      }
      log("info", "board: closed")
    },
  }
}
