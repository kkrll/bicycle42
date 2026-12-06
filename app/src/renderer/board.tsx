// The board (main/board.ts): the panes' live pages side by side where the page under review was.
//
// As with the page, the pages are native views main draws over this window: this file lays out
// a box for each, with a head that names it, and tells main where the boxes are
// (setBoardBounds), or that they must go (null) while something of the window's is over them.
// A pane's head makes that pane the page under review again and closes the board; Esc, the
// board's key again (mod+shift+B) or Close closes it as it was.
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { PHONE_WIDEST, phoneOf, type BoardPaneState, type Rect } from "../shared/types"
import { boardLayout } from "./board-layout"
import { Icon, Kbd } from "./icons"
import { act, mac, state } from "./store"
import "./board.css"

const GAP = 12
const HEAD = 30
/** A desktop's pane: its page box is this much wider than tall. */
const DESKTOP_ASPECT = 16 / 10

/** How a pane's address reads in its head: the path, and the host when the panes differ there. */
function where(url: string, hosts: boolean) {
  try {
    const u = new URL(url)
    const path = u.pathname + u.search + u.hash
    return hosts ? `${u.host}${path === "/" ? "" : path}` : path
  } catch {
    return url
  }
}

export function Board(props: { panes: BoardPaneState[]; hidden: boolean }) {
  let room!: HTMLDivElement
  const [size, setSize] = createSignal({ width: 0, height: 0 })
  onMount(() => {
    const watch = new ResizeObserver(() => setSize({ width: room.clientWidth, height: room.clientHeight }))
    watch.observe(room)
    onCleanup(() => watch.disconnect())
  })
  const aspectOf = (p: BoardPaneState) => {
    if (!p.width) return size().height > 0 ? size().width / props.panes.length / size().height : 1
    if (p.width > PHONE_WIDEST) return DESKTOP_ASPECT
    const phone = phoneOf(state.page.phone)
    return phone.width / (phone.height - phone.top)
  }
  const boxes = createMemo(() => boardLayout(props.panes.map(aspectOf), size(), GAP, HEAD))
  const hosts = () => new Set(props.panes.map((p) => where(p.url, true).split("/")[0])).size > 1

  // ── where the views go: one call per frame at most, none when nothing moved ──
  let said = ""
  let frame = 0
  const report = () => {
    frame = 0
    let rects: Array<Rect | null> | null = null
    if (!props.hidden) {
      const at = room.getBoundingClientRect()
      // Inside each box's hairline.
      rects = boxes().map((b) => (b.width > 2 && b.height > 2 ? { x: Math.round(at.x + b.x + 1), y: Math.round(at.y + b.y + 1), width: b.width - 2, height: b.height - 2 } : null))
    }
    const next = JSON.stringify(rects)
    if (next === said) return
    said = next
    act("setBoardBounds", rects)
  }
  createEffect(() => {
    boxes()
    // Hiding must not wait a frame: whatever needs the room is already on screen.
    if (props.hidden) report()
    else if (!frame) frame = requestAnimationFrame(report)
  })
  onMount(() => {
    const moved = () => void (frame || (frame = requestAnimationFrame(report)))
    window.addEventListener("resize", moved)
    onCleanup(() => {
      window.removeEventListener("resize", moved)
      cancelAnimationFrame(frame)
      act("setBoardBounds", null)
    })
  })

  return (
    <div class="board" role="region" aria-label="Board">
      <div class="board-bar">
        <span class="board-title">Board</span>
        <span class="board-hint">Scroll or follow a link in one, the others follow. A pane's name opens it on its own.</span>
        <button class="btn board-close" title="Back to the page (Esc)" onClick={() => act("closeBoard")}>
          Close <Kbd keys={mac() ? "⌘⇧B" : "Ctrl+Shift+B"} />
        </button>
      </div>
      <div class="board-room" ref={room}>
        <For each={props.panes}>
          {(pane, i) => (
            <Show when={boxes()[i()]}>
              {(b) => (
                <div class="board-pane" style={{ left: `${b().x}px`, top: `${b().y - HEAD}px`, width: `${b().width}px` }}>
                  <button class="board-head" title={`Open ${pane.label} on its own: ${pane.url}`} onClick={() => act("closeBoard", i())}>
                    <span class="board-label">{pane.label}</span>
                    <span class="board-where">{where(pane.url, hosts())}</span>
                    <Show when={pane.loading}>
                      <Icon name="spinner" size={16} />
                    </Show>
                  </button>
                  <div class="board-box" style={{ height: `${b().height}px` }}>
                    <Show when={pane.error}>
                      <p class="board-error">{pane.error}</p>
                    </Show>
                  </div>
                </div>
              )}
            </Show>
          )}
        </For>
      </div>
    </div>
  )
}
