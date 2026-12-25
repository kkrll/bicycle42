// The preload of a pane of the board (main/board.ts): no overlay, only the page's scroll, said to
// main and set by it, so the board's panes scroll together.
//
// Whether a field of the page has the keyboard is said too: the board's own keys (the canvas's
// shift+1 and shift+0, shared/keys.ts) are then the page's, so "!" and ")" are typed rather than
// taken for "fit" and "at their own size".
//
// Where a pane is, is said as a fraction of how far its document can scroll (0 at the top, 1 at
// the bottom): panes of different widths have pages of different heights, and the same fraction
// is near enough the same place in each. Only the document's own scroll: a page that scrolls an
// element of its own instead (a body of overflow: auto) is not followed.
//
// A scroll main asked for is not said back: for a moment after one, this pane's own scrolling is
// taken for main's.
import { ipcRenderer } from "electron"

const SAYS = "b42:board-scroll"
const TOLD = "b42:board-scroll-to"
const TYPING = "b42:board-typing"
/** How long a scroll main set is taken for main's, not the reviewer's. */
const QUIET_MS = 160

if (window === window.top && /^https?:$/.test(location.protocol)) {
  let quietUntil = 0
  let frame = 0
  const room = () => Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
  const fraction = () => (room() > 0 ? Math.min(1, Math.max(0, window.scrollY / room())) : 0)
  window.addEventListener(
    "scroll",
    () => {
      if (Date.now() < quietUntil || frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        ipcRenderer.send(SAYS, fraction())
      })
    },
    { passive: true },
  )
  ipcRenderer.on(TOLD, (_event, to: unknown) => {
    if (typeof to !== "number" || !Number.isFinite(to)) return
    quietUntil = Date.now() + QUIET_MS
    window.scrollTo({ top: Math.round(Math.min(1, Math.max(0, to)) * room()), behavior: "instant" })
  })
  /** An element the keyboard goes into. A frame of the page is one: what has the keyboard inside it
   *  is its own document's (a preload here reaches only this one), and it is the frame that this
   *  document says has it. */
  const takesText = (el: Element | null) =>
    !!el && ((el as HTMLElement).isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.tagName === "IFRAME")
  let typing = false
  const tellTyping = () => {
    const now = takesText(document.activeElement)
    if (now === typing) return
    typing = now
    ipcRenderer.send(TYPING, now)
  }
  for (const type of ["focusin", "focusout"]) document.addEventListener(type, tellTyping, true)
}
