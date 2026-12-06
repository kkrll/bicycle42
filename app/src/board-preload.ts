// The preload of a pane of the board (main/board.ts): no overlay, only the page's scroll, said to
// main and set by it, so the board's panes scroll together.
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
}
