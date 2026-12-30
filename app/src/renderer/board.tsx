// The board (main/board.ts): a canvas of frames, in rows, where the page under review was. Each
// frame is a page of the site at its own size in the canvas's space (a desktop's 1280 wide, a
// phone's 390 or so); the canvas pans and zooms, so zoomed out it shows more of them.
//
// A live frame is a native view main draws over this window: it can't be moved with CSS, and
// moving it over IPC on every frame of a pan would trail the hand. So while the canvas moves,
// every frame is its picture, drawn here and moved with one CSS transform; once it rests
// (REST_MS without input) the frames nearest the middle that are large enough to read
// (liveRects, BOARD_LIVE at most) are made live where their pictures are, and main shows their
// views over them. Main takes a fresh picture of a live frame while it is shown, so the one
// moved is the page as it was.
//
// Gestures: drag the canvas (anywhere but over a live frame, which is the page) or scroll with
// two fingers / the wheel over it to pan; pinch or mod+wheel to zoom (over a live frame too:
// main hands the gesture here). Shift+1 fits everything, shift+0 is 100%, a frame's picture
// double-clicked fits that frame. A frame's name makes it the page under review again and
// closes the board; Esc, the board's key again (mod+shift+B) or Close closes it as it was.
import { For, Show, batch, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { keyOf } from "../shared/keys"
import { BOARD_DESKTOP, BOARD_LIVE, BOARD_SHOW, BOARD_THEMES, BOARD_WIDTHS, frameSize, type BoardPaneState, type BoardShow, type Rect, type Shortcut } from "../shared/types"
import { ROW_HEAD, ZOOM_MIN, canvasLayout, fitCamera, liveRects, onScreen, zoomAt, type Camera } from "./board-layout"
import { Icon, Kbd } from "./icons"
import { act, b42, mac } from "./store"
import "./board.css"

/** The canvas is at rest this long after the last input. */
const REST_MS = 150
/** Window px a frame's name takes above it. */
const HEAD = 26

/** How a frame's address reads: the path, and the host when the frames differ there. */
function where(url: string, hosts: boolean) {
  try {
    const u = new URL(url)
    const path = u.pathname + u.search + u.hash
    return hosts ? `${u.host}${path === "/" ? "" : path}` : path
  } catch {
    return url
  }
}

const typing = (t: EventTarget | null) => t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement || (t instanceof HTMLElement && t.isContentEditable)

/** `id`: the board's (app.tsx keys this on it: a board opened over another is a new canvas).
 *  `compare`: an agent's comparison of widths, whose few frames are live however small they are. */
/** "Show" stays open over a choice made in it: the board, keyed by its id, is drawn anew then. */
let stayOpen = false

export function Board(props: { id: string; panes: BoardPaneState[]; show?: BoardShow; compare?: boolean; hidden: boolean }) {
  let room!: HTMLDivElement
  const [size, setSize] = createSignal({ width: 0, height: 0 })
  const [cam, setCam] = createSignal<Camera>({ x: 0, y: 0, zoom: 0.3 })
  const [moving, setMoving] = createSignal(false)
  /** Header width follows the zoom settled at rest so active zoom ticks stay compositor-only. */
  const [settledZoom, setSettledZoom] = createSignal(0.3)
  createEffect(() => {
    if (moving()) return
    setSettledZoom(cam().zoom)
  })
  onMount(() => {
    const watch = new ResizeObserver(() => setSize({ width: room.clientWidth, height: room.clientHeight }))
    watch.observe(room)
    onCleanup(() => watch.disconnect())
  })

  const layout = createMemo(() => canvasLayout(props.panes.map((p) => ({ row: p.row ?? "", ...frameSize(p) }))))
  const hosts = () => new Set(props.panes.map((p) => where(p.url, true).split("/")[0])).size > 1

  // ── the camera ───────────────────────────────────────────────────────────────────────────────
  // Coalesce high-frequency pointermove and wheel camera deltas into one setCam per animation frame.
  let pendingCam: Camera | null = null
  let camFrame = 0
  let roomOrigin: { x: number; y: number } | null = null
  const cancelPendingCam = () => {
    if (camFrame) {
      cancelAnimationFrame(camFrame)
      camFrame = 0
    }
    pendingCam = null
    roomOrigin = null
  }
  const flushCam = () => {
    camFrame = 0
    roomOrigin = null
    if (!pendingCam) return
    const next = pendingCam
    pendingCam = null
    setCam(next)
  }
  const commitCam = (next: Camera) => {
    cancelPendingCam()
    setCam(next)
  }
  const fitAll = () => commitCam(fitCamera(layout().bounds, size()))
  /** The first row whole (what the board was opened for), as the board opens. */
  let placed = false
  createEffect(() => {
    const s = size()
    const l = layout()
    if (placed || s.width <= 0 || !l.frames.length) return
    placed = true
    const first = props.panes.map((p, i) => [p, l.frames[i]!] as const).filter(([p]) => p.row === props.panes[0]!.row)
    const r = first.reduce<Rect | undefined>((a, [, b]) => (a ? union(a, b) : b), undefined)!
    commitCam(fitCamera({ ...r, y: r.y - 60, height: r.height + 60 }, s))
  })
  const actual = () => {
    const s = size()
    commitCam(zoomAt(pendingCam ?? cam(), 1, { x: s.width / 2, y: s.height / 2 }))
  }
  const fitFrame = (i: number) => {
    const f = layout().frames[i]
    if (f) commitCam(fitCamera({ ...f, y: f.y - 30, height: f.height + 30 }, size(), 24, 1))
  }

  // ── moving and at rest ───────────────────────────────────────────────────────────────────────
  let rest = 0
  /** Input moved the canvas: every frame a picture until it rests. */
  const stir = () => {
    if (!moving()) {
      setMoving(true)
      report(true)
    }
    clearTimeout(rest)
    rest = window.setTimeout(() => {
      batch(() => {
        if (pendingCam) {
          cancelAnimationFrame(camFrame)
          flushCam()
        }
        setMoving(false)
      })
    }, REST_MS)
  }
  const move = (to: (c: Camera) => Camera) => {
    stir()
    pendingCam = to(pendingCam ?? cam())
    if (!camFrame) camFrame = requestAnimationFrame(flushCam)
  }

  // Pan: a drag on the canvas.
  let drag: { id: number; x: number; y: number } | undefined
  const down = (e: PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return
    if ((e.target as HTMLElement).closest("button, input, select, form")) return
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY }
    room.setPointerCapture(e.pointerId)
    room.classList.add("dragging")
  }
  const drag_ = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    const dx = e.clientX - drag.x
    const dy = e.clientY - drag.y
    if (!dx && !dy) return
    drag.x = e.clientX
    drag.y = e.clientY
    move((c) => ({ ...c, x: c.x + dx, y: c.y + dy }))
  }
  const up = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    drag = undefined
    room.classList.remove("dragging")
  }
  // Pan with two fingers or the wheel; zoom with a pinch (a wheel with ctrl, as Chromium has it)
  // or mod+wheel, about the pointer.
  const wheel = (e: WheelEvent) => {
    e.preventDefault()
    if (e.ctrlKey || e.metaKey) {
      const at = roomOrigin ?? (roomOrigin = room.getBoundingClientRect())
      const d = Math.max(-60, Math.min(60, e.deltaMode ? e.deltaY * 20 : e.deltaY))
      move((c) => zoomAt(c, c.zoom * Math.exp(-d * 0.01), { x: e.clientX - at.x, y: e.clientY - at.y }))
      return
    }
    const k = e.deltaMode ? 20 : 1
    const dx = (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k
    const dy = (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * k
    move((c) => ({ ...c, x: c.x - dx, y: c.y - dy }))
  }
  onMount(() => {
    room.addEventListener("wheel", wheel, { passive: false })
    onCleanup(() => room.removeEventListener("wheel", wheel))
  })

  // ── keys ─────────────────────────────────────────────────────────────────────────────────────
  const key = (e: KeyboardEvent) => {
    if (typing(e.target) || props.hidden) return
    const k = keyOf(e, mac())
    if (k === "board-fit") (e.preventDefault(), stir(), fitAll())
    else if (k === "board-actual") (e.preventDefault(), stir(), actual())
  }
  // The same pressed in a live frame (main), and a pinch over one.
  const shortcut = (s: Shortcut) => {
    if (s === "board-fit") (stir(), fitAll())
    else if (s === "board-actual") (stir(), actual())
    else if (s === "board-move") stir()
  }
  onMount(() => {
    window.addEventListener("keydown", key)
    const off = b42.onShortcut(shortcut)
    onCleanup(() => {
      window.removeEventListener("keydown", key)
      off()
    })
  })

  // ── where the live frames go: at rest only, one call per frame at most, none when nothing changed ──
  let said = ""
  let frame = 0
  /** `now`: hidden at once (the canvas started moving, or something is over it). At rest, said
   *  as at rest even with no frame large enough to be live: main fetches pictures then. */
  function report(now = false) {
    if (now) cancelAnimationFrame(frame)
    frame = 0
    const hold = now || props.hidden || moving()
    // (Not before the room has a size and the camera its first place: nothing to say yet.)
    if (!hold && (!placed || size().width <= 0)) return
    let live: Array<Rect | null> = []
    if (!hold) {
      const at = room.getBoundingClientRect()
      live = liveRects(layout().frames, cam(), size(), BOARD_LIVE, props.compare ? ZOOM_MIN : undefined).map((r) =>
        r ? { x: Math.round(at.x + r.x), y: Math.round(at.y + r.y), width: Math.round(r.width), height: Math.round(r.height) } : null,
      )
    }
    const next = JSON.stringify([hold, live])
    if (next === said) return
    said = next
    act("setBoardBounds", { board: props.id, moving: hold, live })
  }
  createEffect(() => {
    // Hiding must not wait a frame: whatever needs the room is already on screen.
    if (props.hidden) return void report(true)
    if (moving()) return
    layout()
    size()
    cam()
    if (!frame) frame = requestAnimationFrame(() => report())
  })
  onMount(() => {
    const moved = () => void (frame || (frame = requestAnimationFrame(() => report())))
    window.addEventListener("resize", moved)
    // (Nothing to say once gone: main reads what is said of this board's canvas only.)
    onCleanup(() => {
      window.removeEventListener("resize", moved)
      cancelAnimationFrame(frame)
      cancelPendingCam()
      clearTimeout(rest)
    })
  })

  // ── pictures ─────────────────────────────────────────────────────────────────────────────────
  // By each frame's id: a frame is its own wherever it is in the list.
  const [pics, setPics] = createStore<Record<string, string>>({})
  const asked: Record<string, number> = {}
  createEffect(() => {
    for (const p of props.panes) {
      const id = p.id
      if (!p.shot || asked[id] === p.shot) continue
      const n = (asked[id] = p.shot)
      void b42.invoke("boardPicture", id).then((url) => {
        if (url && asked[id] === n) setPics(id, url)
      }, () => {})
    }
  })

  // ── a frame added by address ─────────────────────────────────────────────────────────────────
  const [adding, setAdding] = createSignal(false)
  let addField!: HTMLInputElement
  const [addWidth, setAddWidth] = createSignal(BOARD_DESKTOP)
  const addFrame = (e: SubmitEvent) => {
    e.preventDefault()
    const address = addField.value.trim()
    if (!address) return
    act("addBoardFrame", { label: where(address.includes("//") ? address : `http://${address}`, false) || address, address, width: addWidth() })
    setAdding(false)
  }
  // ── what the board shows of the open page: sizes and themes ──────────────────────────────────
  // (The window stays open on a change: the board is made again under it, by a new id.)
  const [choosing, setChoosing] = createSignal(stayOpen)
  stayOpen = false
  const show = () => props.show ?? BOARD_SHOW
  const choose = (list: "themes" | "sizes", name: string, on: boolean) => {
    const now: readonly string[] = show()[list]
    const next = on ? [...now, name] : now.filter((x) => x !== name)
    // (Copies: the lists are the store's own, proxies, which can't cross to main.)
    stayOpen = true
    act("setBoardShow", { themes: [...show().themes], sizes: [...show().sizes], [list]: next } as BoardShow)
  }
  const sizeHint = (name: string, width: number) => (name === "Phone" ? "the phone in use" : `${width}`)

  const origin = () => {
    try {
      return new URL(props.panes[0]?.url ?? "").origin + "/"
    } catch {
      return ""
    }
  }

  const zoomLabel = () => `${Math.round(cam().zoom * 100)}%`
  const world = () => {
    const c = cam()
    return `translate(${c.x}px, ${c.y}px) scale(${c.zoom})`
  }

  return (
    <div class="board" role="region" aria-label="Board">
      <div class="board-bar">
        <span class="board-title">Board</span>
        <span class="board-hint">Drag or scroll to pan, pinch or {mac() ? "⌘" : "Ctrl"}+scroll to zoom. A frame's name opens it on its own.</span>
        <button class="btn board-zoom" title="Fit everything (Shift+1)" onClick={() => (stir(), fitAll())}>
          Fit
        </button>
        <button class="btn board-zoom" title="100% (Shift+0)" onClick={() => (stir(), actual())}>
          {zoomLabel()}
        </button>
        <div class="board-add-wrap">
          <button class="btn board-show" title="Which sizes and themes the page is shown in" aria-expanded={choosing()} onClick={() => (setAdding(false), setChoosing(!choosing()))}>
            Show
          </button>
          <Show when={choosing()}>
            <div class="board-show-form" role="group" aria-label="What the board shows" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setChoosing(false))}>
              <fieldset>
                <legend>Sizes</legend>
                <For each={BOARD_WIDTHS}>
                  {(w) => (
                    <label>
                      <input type="checkbox" checked={show().sizes.includes(w.name)} disabled={show().sizes.length === 1 && show().sizes[0] === w.name} onChange={(e) => choose("sizes", w.name, e.currentTarget.checked)} />
                      {w.name} <span class="board-show-hint">{sizeHint(w.name, w.width)}</span>
                    </label>
                  )}
                </For>
              </fieldset>
              <fieldset>
                <legend>Themes</legend>
                <For each={BOARD_THEMES}>
                  {(t) => (
                    <label>
                      <input type="checkbox" checked={show().themes.includes(t)} disabled={show().themes.length === 1 && show().themes[0] === t} onChange={(e) => choose("themes", t, e.currentTarget.checked)} />
                      {t === "light" ? "Light" : "Dark"}
                    </label>
                  )}
                </For>
              </fieldset>
            </div>
          </Show>
        </div>
        <div class="board-add-wrap">
          <button class="btn board-add" title="Add a frame by its address" aria-expanded={adding()} onClick={() => (setChoosing(false), setAdding(!adding()), adding() && queueMicrotask(() => (addField.value || (addField.value = origin()), addField.focus())))}>
            <Icon name="plus" size={16} />
          </button>
          <Show when={adding()}>
            <form class="board-add-form" onSubmit={addFrame} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setAdding(false))}>
              <input ref={addField} class="board-add-address" placeholder="localhost:3000/pricing" aria-label="Address" spellcheck={false} />
              <select aria-label="Width" value={addWidth()} onChange={(e) => setAddWidth(Number(e.currentTarget.value))}>
                <For each={BOARD_WIDTHS}>{(w) => <option value={w.width}>{`${w.name} · ${w.width}`}</option>}</For>
              </select>
              <button class="btn" type="submit">
                Add
              </button>
            </form>
          </Show>
        </div>
        <button class="btn board-close" title="Back to the page (Esc)" onClick={() => act("closeBoard")}>
          Close <Kbd keys={mac() ? "⌘⇧B" : "Ctrl+Shift+B"} />
        </button>
      </div>
      <div class="board-room" classList={{ moving: moving() }} ref={room} onPointerDown={down} onPointerMove={drag_} onPointerUp={up} onPointerCancel={up}>
        <div class="board-world" style={{ transform: world() }}>
          <For each={props.panes}>
            {(pane, i) => (
              <Show when={layout().frames[i()]}>
                {(f) => (
                  <div
                    class="board-frame"
                    classList={{ live: pane.live, dark: pane.theme === "dark" }}
                    style={{ left: `${f().x}px`, top: `${f().y}px`, width: `${f().width}px`, height: `${f().height}px` }}
                    onDblClick={() => (stir(), fitFrame(i()))}
                  >
                    <Show when={pics[pane.id]}>{(src) => <img src={src()} alt="" draggable={false} style={{ height: `${(pane.cover ?? 1) * 100}%` }} />}</Show>
                    <Show when={pane.error}>
                      <p class="board-error">{pane.error}</p>
                    </Show>
                  </div>
                )}
              </Show>
            )}
          </For>
        </div>
        {/* Names in the window's own size, at every zoom. */}
        <For each={layout().rows}>
          {(row) => {
            // Above its frames' names, in the window's own size.
            const at = () => onScreen({ x: row.x, y: row.y + ROW_HEAD, width: 0, height: 0 }, cam())
            return (
              <div class="board-row-name" style={{ transform: `translate(${at().x}px, ${at().y - HEAD - 22}px)` }}>
                {row.name}
              </div>
            )
          }}
        </For>
        <For each={props.panes}>
          {(pane, i) => (
            <Show when={layout().frames[i()]}>
              {(f) => {
                const pos = () => {
                  const s = onScreen(f(), cam())
                  return `translate(${s.x}px, ${s.y - HEAD}px)`
                }
                const headWidth = () => `${Math.max(48, f().width * settledZoom())}px`
                return (
                  <button
                    class="board-head"
                    style={{ transform: pos(), width: headWidth() }}
                    title={`Open ${pane.label} on its own: ${pane.url}`}
                    onClick={() => act("closeBoard", pane.id)}
                  >
                    <span class="board-label">{pane.label}</span>
                    <span class="board-where">{where(pane.url, hosts())}</span>
                    <Show when={pane.loading}>
                      <Icon name="spinner" size={16} />
                    </Show>
                  </button>
                )
              }}
            </Show>
          )}
        </For>
      </div>
    </div>
  )
}

function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }
}
