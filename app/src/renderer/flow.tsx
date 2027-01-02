// The flow map (shared/flow.ts, main/flow.ts): an interactive map of a site's process in the
// left panel. Panning and zooming move one CSS transform on `.flow-plane` without re-rendering
// cards; step pictures live in a local store here, fetched on demand when `taken` changes.
import { For, Index, Match, Show, Switch, batch, createEffect, createMemo, createSelector, createSignal, on, onCleanup, onMount } from "solid-js"
import { createStore } from "solid-js/store"
import { FLOW_STEPS_MAX, stopsAt, type FlowPicture, type FlowState, type FlowStep } from "../shared/flow"
import { fitCamera, zoomAt, type Camera } from "./board-layout"
import { layoutFlow, neighborStep, type Point } from "./flow-layout"
import { Icon } from "./icons"
import { act, b42, keys, mac, setNotice, message, state } from "./store"
import "./flow.css"

const PIC_W = 224
const PIC_H = 145

const typing = (t: EventTarget | null) =>
  t instanceof HTMLInputElement ||
  t instanceof HTMLSelectElement ||
  t instanceof HTMLTextAreaElement ||
  (t instanceof HTMLElement && t.isContentEditable)

/** Ids alone, so that a list drawn from them keeps its elements while what they stand for moves. */
const sameIds = { equals: (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]) }

/** Renders a step's `sketch` lines ("Heading: …", "Button: …", "Field: …", "Picture: …", …). */
function FlowSketch(props: { parts: string[]; overlay?: boolean }) {
  const rows = createMemo(() => {
    let firstButton = true
    return props.parts.map((raw) => {
      const m = /^([^:]+):\s*(.*)$/.exec(raw)
      const kind = (m?.[1] ?? "Text").toLowerCase()
      const text = m?.[2] ?? raw
      if (kind.includes("heading")) return { role: "heading" as const, text }
      if (kind.includes("button")) {
        const primary = firstButton
        firstButton = false
        return { role: primary ? ("btn-primary" as const) : ("btn" as const), text }
      }
      if (kind.includes("field")) return { role: "field" as const, text }
      if (kind.includes("picture")) return { role: "picture" as const, text }
      if (kind.includes("error")) return { role: "error" as const, text }
      return { role: "text" as const, text }
    })
  })
  return (
    <div class="flow-sk" classList={{ overlay: !!props.overlay }}>
      <For each={rows()}>
        {(row) => (
          <Switch>
            <Match when={row.role === "heading"}>
              <span class="flow-sk-head">{row.text}</span>
            </Match>
            <Match when={row.role === "btn-primary"}>
              <span class="flow-sk-btn primary">{row.text}</span>
            </Match>
            <Match when={row.role === "btn"}>
              <span class="flow-sk-btn">{row.text}</span>
            </Match>
            <Match when={row.role === "field"}>
              <span class="flow-sk-field">{row.text}</span>
            </Match>
            <Match when={row.role === "picture"}>
              <span class="flow-sk-pic">{row.text}</span>
            </Match>
            <Match when={row.role === "error"}>
              <span class="flow-sk-err">{row.text}</span>
            </Match>
            <Match when={true}>
              <span class="flow-sk-text">{row.text}</span>
            </Match>
          </Switch>
        )}
      </For>
    </div>
  )
}

/** A step's thumbnail on its card: cropped around `look` with its outline when reached by clicks
 *  (or changed), whole page when reached by address alone, sketch for new steps, or a quiet
 *  placeholder naming what the screen needs before a picture has been taken. */
function StepPicture(props: { step: FlowStep; meta?: FlowPicture; src?: string }) {
  const crop = createMemo(() => {
    const meta = props.meta
    if (!meta || !props.src) return null
    const pw = meta.width || 1280
    const ph = meta.height || 800
    const r = meta.look
    const close = !!r && ((props.step.screen?.clicks.length ?? 0) > 0 || props.step.state === "changed")
    const w = close ? Math.min(pw, Math.max(400, r!.width + 80)) : pw
    const h = (w * PIC_H) / PIC_W
    const z = PIC_W / w
    const x = close ? Math.max(0, Math.min(Math.max(0, pw - w), r!.x + r!.width / 2 - w / 2)) : 0
    const y = close ? Math.max(0, Math.min(Math.max(0, ph - h), r!.y + r!.height / 2 - h * 0.6)) : 0
    return {
      img: { width: `${pw * z}px`, left: `${-x * z}px`, top: `${-y * z}px` },
      mark:
        close && r
          ? {
              left: `${(r.x - x) * z - 3}px`,
              top: `${(r.y - y) * z - 3}px`,
              width: `${r.width * z + 6}px`,
              height: `${r.height * z + 6}px`,
            }
          : null,
    }
  })

  return (
    <div class="flow-pic" classList={{ empty: !crop() && !props.step.sketch.length, drawn: !crop() && props.step.sketch.length > 0 }}>
      <Show when={crop()}>
        {(c) => (
          <>
            <img src={props.src!} alt="" decoding="async" draggable={false} style={c().img} />
            <Show when={c().mark}>{(m) => <span class="flow-mark" style={m()} aria-hidden="true" />}</Show>
          </>
        )}
      </Show>
      <Show when={props.step.sketch.length > 0}>
        <FlowSketch parts={props.step.sketch} overlay={!!crop()} />
      </Show>
      <Show when={!crop() && !props.step.sketch.length}>
        <div class="flow-pic-placeholder">
          <Show
            when={props.step.state === "new"}
            fallback={
              <>
                <span class="flow-pic-label">{props.step.screen?.needs ? "Needs" : "No picture yet"}</span>
                <span class="flow-pic-needs">
                  {props.step.screen?.needs || props.step.screen?.path || "Click to open this screen"}
                </span>
              </>
            }
          >
            <span class="flow-pic-label">New screen</span>
            <span class="flow-pic-needs">Describe it below, or ask the agent to sketch it.</span>
          </Show>
        </div>
      </Show>
    </div>
  )
}

/** `id`: the flow's id (panel.tsx keys this component on it so a fresh /flow gets a fresh canvas). */
export function FlowPane(props: { id: string; flowState: FlowState; hidden?: boolean }) {
  const fs = () => props.flowState
  const flow = () => fs().flow
  const work = () => fs().work
  const busy = () => !!work()

  // ── selection ─────────────────────────────────────────────────────────────────────────────────
  const [selectedId, setSelectedId] = createSignal(fs().shown?.step ?? flow()?.steps[0]?.id ?? "")
  const isSelected = createSelector(selectedId)
  createEffect(() => {
    const f = flow()
    if (!f?.steps.length) return
    if (!f.steps.some((s) => s.id === selectedId())) setSelectedId(fs().shown?.step ?? f.steps[0]!.id)
  })
  const selectedStep = createMemo(() => {
    const f = flow()
    if (!f) return undefined
    return f.steps.find((s) => s.id === selectedId()) ?? f.steps[0]
  })
  const mainCount = createMemo(() => flow()?.steps.filter((s) => !s.side).length ?? 0)
  const canRemove = (s: FlowStep) => !busy() && (s.side || mainCount() > 1)
  const canAdd = () => !busy() && (flow()?.steps.length ?? 0) < FLOW_STEPS_MAX
  const hasMoved = createMemo(() => !!flow()?.steps.some((s) => s.at))
  /** There is a screen without a picture that the app can go to by itself (main takes those). */
  const canPicture = createMemo(() => !!flow()?.steps.some((s) => s.screen && !fs().pictures[s.id] && stopsAt(s.screen) < 0))

  // ── pictures (kept local here, never put in AppState) ─────────────────────────────────────────
  const [pics, setPics] = createStore<Record<string, string>>({})
  const asked: Record<string, number> = {}
  createEffect(() => {
    const map = fs().pictures
    for (const id of Object.keys(asked)) {
      if (!(id in map)) {
        delete asked[id]
        setPics(id, "")
      }
    }
    for (const [id, meta] of Object.entries(map)) {
      if (!meta || asked[id] === meta.taken) continue
      const taken = (asked[id] = meta.taken)
      void b42.invoke("flowPicture", id).then(
        (src) => {
          if (asked[id] === taken) setPics(id, src ?? "")
        },
        () => {},
      )
    }
  })

  // ── card height measurement and layout ────────────────────────────────────────────────────────
  const [heights, setHeights] = createStore<Record<string, number>>({})
  const cardEls = new Map<string, HTMLElement>()
  let pendingHeights = new Map<string, number>()
  let heightFrame = 0
  const flushHeights = () => {
    heightFrame = 0
    if (!pendingHeights.size) return
    const next = pendingHeights
    pendingHeights = new Map()
    batch(() => {
      for (const [id, h] of next) {
        if (heights[id] !== h) setHeights(id, h)
      }
    })
  }
  /** The whole map as pills, their titles the size they always are (Fit, when its cards would be
   *  too small to read). Their widths are measured as they are drawn, the cards' heights kept. */
  const [pills, setPills] = createSignal(false)
  const [widths, setWidths] = createStore<Record<string, number>>({})
  const cardObserver = new ResizeObserver((entries) =>
    batch(() => {
      for (const entry of entries) {
        const el = entry.target as HTMLElement
        const id = el.dataset.id
        if (!id) continue
        // (As the observer has it: asking the card would have the browser lay the page out again.)
        const box = entry.borderBoxSize[0]
        if (pills()) {
          const w = Math.round(box?.inlineSize ?? el.offsetWidth)
          if (w > 0) setWidths(id, w)
        } else {
          const h = Math.round(box?.blockSize ?? el.offsetHeight)
          if (h > 0) pendingHeights.set(id, h)
        }
      }
      if (pendingHeights.size && !heightFrame) heightFrame = requestAnimationFrame(flushHeights)
    }),
  )
  onCleanup(() => {
    cardObserver.disconnect()
    if (heightFrame) cancelAnimationFrame(heightFrame)
  })

  /** Every pill at once, as they have just been drawn: Fit places them before the observer is heard from. */
  const measurePills = () =>
    batch(() => {
      for (const [id, el] of cardEls) if (el.offsetWidth && widths[id] !== el.offsetWidth) setWidths(id, el.offsetWidth)
    })

  const [dragOverride, setDragOverride] = createSignal<{ id: string; at: Point } | null>(null)
  const layout = createMemo(() => {
    const f = flow()
    if (!f) return null
    const d = dragOverride()
    return layoutFlow(f, heights, d ? { [d.id]: d.at } : undefined, pills() ? widths : undefined)
  })
  const lineById = createMemo(() => new Map(layout()?.lines.map((l) => [l.id, l])))
  const lineIds = createMemo(() => layout()?.lines.map((l) => l.id) ?? [], [], sameIds)
  const isHot = (id: string) => {
    const l = lineById().get(id)
    return !!l && (isSelected(l.from) || isSelected(l.to))
  }
  /** As they are painted: the selected step's lines last, over the grey ones they share a way with. */
  const paintedIds = createMemo(
    () => {
      const sel = selectedId()
      const hot = (id: string) => id.split("\0").includes(sel)
      return [...lineIds().filter((id) => !hot(id)), ...lineIds().filter(hot)]
    },
    [],
    sameIds,
  )
  const newIds = createMemo(() => new Set(flow()?.steps.filter((s) => s.state === "new").map((s) => s.id)))
  const titleById = createMemo(() => {
    const m = new Map<string, string>()
    for (const s of flow()?.steps ?? []) m.set(s.id, s.title)
    return m
  })

  // ── camera (reuses board-layout.ts camera math and rAF batching) ──────────────────────────────
  let roomEl: HTMLDivElement | undefined
  const [size, setSize] = createSignal({ width: 0, height: 0 })
  const [cam, setCam] = createSignal<Camera>({ x: 24, y: 24, zoom: 1 })
  const [easing, setEasing] = createSignal(false)
  const [panning, setPanning] = createSignal(false)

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
  const commitCam = (next: Camera, ease = false) => {
    cancelPendingCam()
    setEasing(ease)
    setCam(next)
  }
  const moveCam = (to: (c: Camera) => Camera) => {
    userMoved = true
    if (easing()) setEasing(false)
    pendingCam = to(pendingCam ?? cam())
    if (!camFrame) camFrame = requestAnimationFrame(flushCam)
  }
  onCleanup(() => cancelPendingCam())

  /** Opens at 100%, where the map's words are the size of all others, whatever its width: the side
   *  steps run out to the right (Fit has them all). Frames the selected step when it lies below the fold. */
  const fitInitial = () => {
    const l = layout()
    const s = size()
    if (!l || l.bounds.width <= 0 || s.width <= 0 || s.height <= 0) return
    const zoom = 1
    let x = Math.max(24, (s.width - l.bounds.width) / 2) - l.bounds.x
    let y = 24 - l.bounds.y * zoom
    const sel = selectedId()
    const p = sel ? l.pos[sel] : undefined
    if (p) {
      if (p.x + l.widths[sel]! + x > s.width) x = s.width / 2 - (p.x + l.widths[sel]! / 2)
      const h = l.heights[sel] ?? 120
      const topOnScreen = p.y * zoom + y
      const bottomOnScreen = (p.y + h) * zoom + y
      if (topOnScreen < 16 || bottomOnScreen > s.height - 16) {
        y = s.height / 2 - (p.y + h / 2) * zoom
      }
    }
    commitCam({ x, y, zoom }, false)
  }
  /** All of the map: the cards while they are about their own size in it, else the pills, which
   *  are always theirs. Pills that need more than the room run out of it, about the selected one. */
  const READABLE = 0.9
  const fitAll = () => {
    const l = layout()
    if (!l) return
    const whole = fitCamera(l.bounds, size(), 24, 1)
    if (whole.zoom >= READABLE) return commitCam(whole, true)
    setPills(true)
    measurePills()
    const { pos, widths: wide, heights: high, bounds } = layout()!
    const id = selectedId()
    const p = pos[id] ?? { x: 0, y: 0 }
    const along = (room: number, from: number, long: number, at: number) =>
      long + 32 <= room ? (room - long) / 2 - from : Math.max(room - 24 - from - long, Math.min(24 - from, room / 2 - at))
    const s = size()
    commitCam({
      zoom: 1,
      x: along(s.width, bounds.x, bounds.width, p.x + (wide[id] ?? 0) / 2),
      // (The words over the top row of side steps are part of it.)
      y: along(s.height, bounds.y - 20, bounds.height + 20, p.y + (high[id] ?? 0) / 2),
    })
  }
  /** Back to the cards, at the selected one or the one asked for. */
  const showCards = (id = selectedId()) => {
    setPills(false)
    centerOn(id, false)
  }
  /** The pills are always at their own size: nothing is further out, and nearer are the cards. */
  const zoomBy = (factor: number) => {
    if (pills()) return void (factor > 1 && showCards())
    const s = size()
    const cur = pendingCam ?? cam()
    commitCam(zoomAt(cur, cur.zoom * factor, { x: s.width / 2, y: s.height / 2 }), true)
  }
  const centerOn = (id: string, ease = true) => {
    const l = layout()
    const s = size()
    const p = l?.pos[id]
    if (!l || !p || s.width <= 0 || s.height <= 0) return
    const h = l.heights[id] ?? 120
    const cur = pendingCam ?? cam()
    commitCam(
      {
        zoom: cur.zoom,
        x: s.width / 2 - (p.x + l.widths[id]! / 2) * cur.zoom,
        y: s.height / 2 - (p.y + h / 2) * cur.zoom,
      },
      ease,
    )
  }

  /** Brings a step into sight, and leaves the camera alone when all of it is there already. */
  const reveal = (id: string) => {
    const l = layout()
    const p = l?.pos[id]
    const s = size()
    if (!l || !p) return
    const { x, y, zoom } = pendingCam ?? cam()
    const top = p.y * zoom + y
    const left = p.x * zoom + x
    if (top < 0 || left < 0 || left + l.widths[id]! * zoom > s.width || top + (l.heights[id] ?? 120) * zoom > s.height) centerOn(id)
  }

  // Fit on first size and refine once real card heights have been measured, until the user moves
  // the camera themselves.
  let userMoved = false
  let fittedMeasured = false
  createEffect(() => {
    // (First: what is not read is not listened to, and this is done with after the first fit.)
    if (userMoved || fittedMeasured) return
    const s = size()
    const l = layout()
    const measuredCount = Object.keys(heights).length
    if (s.width <= 0 || !l || l.bounds.width <= 0) return
    fitInitial()
    if (measuredCount >= (flow()?.steps.length ?? 0) && measuredCount > 0) fittedMeasured = true
  })

  // Pan on empty canvas drag; wheel pans, pinch/mod+wheel zooms about the pointer.
  let panDrag: { id: number; x: number; y: number } | undefined
  const onRoomDown = (e: PointerEvent) => {
    if (e.button !== 0 && e.button !== 1) return
    if ((e.target as HTMLElement).closest(".flow-step, .flow-over, .flow-strip")) return
    if (!roomEl) return
    panDrag = { id: e.pointerId, x: e.clientX, y: e.clientY }
    roomEl.setPointerCapture(e.pointerId)
    setPanning(true)
  }
  const onRoomMove = (e: PointerEvent) => {
    if (!panDrag || e.pointerId !== panDrag.id) return
    const dx = e.clientX - panDrag.x
    const dy = e.clientY - panDrag.y
    if (!dx && !dy) return
    panDrag.x = e.clientX
    panDrag.y = e.clientY
    moveCam((c) => ({ ...c, x: c.x + dx, y: c.y + dy }))
  }
  const onRoomUp = (e: PointerEvent) => {
    if (!panDrag || e.pointerId !== panDrag.id) return
    panDrag = undefined
    setPanning(false)
  }
  /** How far a pinch on the pills has come toward the cards, and when the last of it was heard. */
  let nearer = 0
  let pinched = -Infinity
  const NEARER = 20
  const onWheel = (e: WheelEvent) => {
    e.preventDefault()
    if (!roomEl) return
    if (e.ctrlKey || e.metaKey) {
      const d = Math.max(-60, Math.min(60, e.deltaMode ? e.deltaY * 20 : e.deltaY))
      const goesOn = e.timeStamp - pinched < 200
      if (pills()) {
        nearer = d < 0 ? (goesOn ? nearer : 0) - d : 0
        pinched = e.timeStamp
        if (nearer < NEARER) return
        userMoved = true
        return showCards((e.target as HTMLElement).closest<HTMLElement>(".flow-step")?.dataset.id)
      }
      // (The rest of the pinch that brought the cards: it would take them past their own size.)
      if (goesOn) return void (pinched = e.timeStamp)
      const at = roomOrigin ?? (roomOrigin = roomEl.getBoundingClientRect())
      moveCam((c) => zoomAt(c, c.zoom * Math.exp(-d * 0.01), { x: e.clientX - at.x, y: e.clientY - at.y }))
      return
    }
    const k = e.deltaMode ? 20 : 1
    const dx = (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX) * k
    const dy = (e.shiftKey && !e.deltaX ? 0 : e.deltaY) * k
    moveCam((c) => ({ ...c, x: c.x - dx, y: c.y - dy }))
  }

  const bindRoom = (el: HTMLDivElement) => {
    roomEl = el
    const watch = new ResizeObserver(() => setSize({ width: el.clientWidth, height: el.clientHeight }))
    watch.observe(el)
    el.addEventListener("wheel", onWheel, { passive: false })
    onCleanup(() => {
      watch.disconnect()
      el.removeEventListener("wheel", onWheel)
    })
  }

  // ── card actions: pick, drag, rename, add, remove, undo ───────────────────────────────────────
  const [renamingId, setRenamingId] = createSignal<string | null>(null)
  const [renameDraft, setRenameDraft] = createSignal("")

  /** Going through the steps with a key held, the page is sent to the one stopped at. */
  const SETTLE = 180
  let walking: ReturnType<typeof setTimeout> | undefined
  let walked = { id: "", at: 0 }
  onCleanup(() => clearTimeout(walking))
  const walkTo = (id: string) => {
    clearTimeout(walking)
    // (The second press of a double-click renames: it is no second way there.)
    const again = walked.id === id && performance.now() - walked.at < 400
    walked = { id, at: performance.now() }
    if (!again) act("showFlowStep", id)
  }
  const pick = (id: string) => {
    setSelectedId(id)
    walkTo(id)
  }
  /** The keyboard on a step's card, the camera where it was. */
  let quiet = false
  const focusCard = (id = selectedId()) => {
    quiet = true
    cardEls.get(id)?.focus({ preventScroll: true })
    quiet = false
  }
  /** What had the keyboard goes away with the edit just asked for: once the map is the new one,
   *  the selected step has it. */
  let landing = false
  const land = () => {
    if (!landing) return
    landing = false
    requestAnimationFrame(() => {
      if (props.hidden) return
      reveal(selectedId())
      if (!document.activeElement || document.activeElement === document.body) focusCard()
    })
  }
  createEffect(on(() => flow()?.steps.map((s) => s.id).join(), land, { defer: true }))
  const landingEdit = (edit: Promise<unknown>, failed?: () => void) => {
    clearTimeout(walking)
    landing = true
    edit.then(
      // (The state the edit made comes a moment after the reply; not every edit changes which steps there are.)
      () => setTimeout(land, 120),
      (err) => {
        landing = false
        failed?.()
        setNotice(message(err))
      },
    )
  }
  const undo = (back: boolean) => landingEdit(b42.invoke(back ? "undoFlow" : "redoFlow"))
  // The page is not sent to a step once the reviewer is elsewhere, or the agent at work.
  createEffect(() => {
    if (busy() || props.hidden) clearTimeout(walking)
  })

  const startRename = (s: FlowStep) => {
    if (busy()) return
    setRenamingId(s.id)
    setRenameDraft(s.title)
  }
  const commitRename = (s: FlowStep) => {
    // (The field's own removal blurs it: Enter has saved by then, and Escape must not.)
    if (renamingId() !== s.id) return
    const next = renameDraft().replace(/\s+/g, " ").trim()
    setRenamingId(null)
    if (next && next !== s.title) act("editFlow", { op: "title", step: s.id, title: next })
  }
  const cancelRename = () => setRenamingId(null)

  /** A step just added, until it is on the map: a command's reply comes before the state it made. */
  let adding = ""
  createEffect(() => {
    const there = flow()?.steps.map((s) => s.id)
    if (!adding || !there?.includes(adding)) return
    const id = adding
    adding = ""
    setSelectedId(id)
    setRenamingId(id)
    setRenameDraft("New step")
    requestAnimationFrame(() => centerOn(id))
  })
  const addAfter = (afterId: string) => {
    const f = flow()
    if (!f || !canAdd()) return
    let id = `step-${Date.now().toString(36)}`
    let n = 1
    while (f.steps.some((s) => s.id === id)) id = `step-${Date.now().toString(36)}-${n++}`
    adding = id
    b42.invoke("editFlow", { op: "add", after: afterId, id, title: "New step" }).catch((err) => {
      adding = ""
      setNotice(message(err))
    })
  }

  const removeStep = (s: FlowStep) => {
    const f = flow()
    if (!f || !canRemove(s)) return
    const idx = f.steps.findIndex((x) => x.id === s.id)
    const fallback = f.steps[idx - 1]?.id ?? f.steps[idx + 1]?.id ?? ""
    const was = selectedId()
    if (fallback) setSelectedId(fallback)
    landingEdit(b42.invoke("editFlow", { op: "remove", step: s.id }), () => setSelectedId(was))
  }

  // Card drag: moves the card in rAF and commits one `move` edit on drop.
  let dragFrame = 0
  let dragQueued: { id: string; at: Point } | null = null
  const flushDrag = () => {
    dragFrame = 0
    if (dragQueued) setDragOverride(dragQueued)
  }
  onCleanup(() => {
    if (dragFrame) cancelAnimationFrame(dragFrame)
  })

  // A card that was dropped is held where it is until the map has it there.
  createEffect(() => {
    const held = dragOverride()
    const at = held && flow()?.steps.find((s) => s.id === held.id)?.at
    if (at && at.x === held.at.x && at.y === held.at.y) setDragOverride(null)
  })

  const onCardPointerDown = (e: PointerEvent, s: FlowStep) => {
    if (e.button !== 0) return
    if ((e.target as HTMLElement).closest("button, input, textarea")) return
    const card = e.currentTarget as HTMLElement
    const startPos = layout()?.pos[s.id]
    if (!startPos) return
    const fromX = startPos.x
    const fromY = startPos.y
    const x0 = e.clientX
    const y0 = e.clientY
    const zoom = (pendingCam ?? cam()).zoom
    let moved = false
    let latest: Point = { x: fromX, y: fromY }
    card.setPointerCapture(e.pointerId)

    const onMove = (m: PointerEvent) => {
      const dx = (m.clientX - x0) / zoom
      const dy = (m.clientY - y0) / zoom
      // (By the pointer's own way, however far out the map is zoomed.)
      if (!moved && Math.hypot(m.clientX - x0, m.clientY - y0) < 4) return
      moved = true
      // (The pills are where the map puts them: only a card has a place of its own.)
      if (pills()) return
      latest = { x: Math.round(fromX + dx), y: Math.round(fromY + dy) }
      dragQueued = { id: s.id, at: latest }
      if (!dragFrame) dragFrame = requestAnimationFrame(flushDrag)
    }
    const onUp = (u: PointerEvent) => {
      card.removeEventListener("pointermove", onMove)
      card.removeEventListener("pointerup", onUp)
      card.removeEventListener("pointercancel", onUp)
      if (dragFrame) {
        cancelAnimationFrame(dragFrame)
        dragFrame = 0
      }
      dragQueued = null
      if (u.type === "pointercancel") return void setDragOverride(null)
      if (!moved) return pick(s.id)
      if (pills()) return
      const dropped = { id: s.id, at: latest }
      setDragOverride(dropped)
      const over = () => void (dragOverride() === dropped && setDragOverride(null))
      void b42
        .invoke("editFlow", { op: "move", step: s.id, at: latest })
        // (The state that has the step there comes a moment after the reply, and lets go of it; this is for one that never does.)
        .then(() => setTimeout(over, 1000), (err) => (over(), setNotice(message(err))))
    }
    card.addEventListener("pointermove", onMove)
    card.addEventListener("pointerup", onUp)
    card.addEventListener("pointercancel", onUp)
  }

  const onCardKeyDown = (e: KeyboardEvent, s: FlowStep) => {
    if (e.target !== e.currentTarget) return
    const dir =
      e.key === "ArrowUp"
        ? "up"
        : e.key === "ArrowDown"
          ? "down"
          : e.key === "ArrowLeft"
            ? "left"
            : e.key === "ArrowRight"
              ? "right"
              : null
    if (dir) {
      const l = layout()
      const next = l && neighborStep(l, s.id, dir)
      if (next) {
        e.preventDefault()
        setSelectedId(next)
        clearTimeout(walking)
        walking = setTimeout(() => walkTo(next), SETTLE)
        centerOn(next, !e.repeat)
        focusCard(next)
      }
      return
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault()
      if (!e.repeat) pick(s.id)
      return
    }
    if (e.key === "F2" && !busy()) {
      e.preventDefault()
      startRename(s)
      return
    }
    if ((e.key === "Delete" || e.key === "Backspace") && !e.repeat && canRemove(s)) {
      e.preventDefault()
      removeStep(s)
    }
  }

  // mod+Z takes the last edit back, mod+shift+Z has it again, while the flow pane is visible and
  // no text field has focus.
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || props.hidden || state.board || typing(e.target)) return
      // (Only the map's own: not under the settings or a hidden panel, nor from a dock's list.)
      const at = document.activeElement
      if (!sectionEl?.checkVisibility() || (at && at !== document.body && !sectionEl.contains(at))) return
      const mod = mac() ? e.metaKey : e.ctrlKey
      if (mod && !e.altKey && e.key.toLowerCase() === "z" && !busy() && (e.shiftKey ? fs().redo : fs().undo)) {
        e.preventDefault()
        undo(!e.shiftKey)
      }
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => window.removeEventListener("keydown", onKey))
  })

  // ── foot: editable `what` ─────────────────────────────────────────────────────────────────────
  const [whatDraft, setWhatDraft] = createSignal("")
  /** A step just made says only its own name: nothing is said of it yet. */
  const saidOf = (s: FlowStep | undefined) => (!s || (s.state === "new" && s.what === s.title) ? "" : s.what)
  createEffect(() => {
    setWhatDraft(saidOf(selectedStep()))
  })
  const commitWhat = () => {
    const s = selectedStep()
    if (!s || busy()) return
    const next = whatDraft().replace(/\s+/g, " ").trim()
    if (!next) {
      setWhatDraft(saidOf(s))
      return
    }
    if (next !== s.what) act("editFlow", { op: "what", step: s.id, what: next })
  }

  // ── what can be said and done: the message field, Build, More (Tidy up / Throw away) ─────────
  let askEl: HTMLTextAreaElement | undefined
  const [askDraft, setAskDraft] = createSignal("")
  const sendAsk = () => {
    const text = askDraft().trim()
    if (!text || busy()) return
    setAskDraft("")
    b42.invoke("sendFlow", text).catch((err) => {
      // Not sent: the words are still theirs.
      if (!askDraft()) setAskDraft(text)
      setNotice(message(err))
    })
  }

  let buildPop: HTMLDivElement | undefined
  let morePop: HTMLDivElement | undefined
  const [openPop, setOpenPop] = createSignal<"build" | "more" | null>(null)
  /** When "Throw away" was pressed once; 0 until then. */
  const [confirmDrop, setConfirmDrop] = createSignal(0)
  const toggled = (which: "build" | "more", pop: HTMLDivElement) => {
    const visible = pop.matches(":popover-open")
    setOpenPop((was) => (visible ? which : was === which ? null : was))
    if (visible) pop.querySelector<HTMLButtonElement>(".btn.primary, .flow-pop-item:not(:disabled)")?.focus()
    else if (which === "more") setConfirmDrop(0)
  }
  /** Closed by hand, the keyboard goes back to the button that opened it (the browser's own doing). */
  const closePopovers = () => {
    for (const pop of [buildPop, morePop]) if (pop?.matches(":popover-open")) pop.hidePopover()
  }
  const onPopKey = (e: KeyboardEvent & { currentTarget: HTMLDivElement }) => {
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      closePopovers()
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")]
      const i = items.indexOf(document.activeElement as HTMLButtonElement)
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus()
    } else if (e.key === "Enter" && e.repeat) e.preventDefault() // the press that opened it, still held
  }
  /** Tab past the last button closes it, as the message box's own do. */
  const onPopLeave = (e: FocusEvent & { currentTarget: HTMLDivElement }) => {
    const to = e.relatedTarget as HTMLElement | null
    if (to && !e.currentTarget.contains(to) && to.getAttribute("popovertarget") !== e.currentTarget.id) e.currentTarget.hidePopover()
  }
  // (No size: the panel is put away.)
  createEffect(() => {
    if (busy() || props.hidden || state.board || !size().width) closePopovers()
  })

  // ── the strip over the map: work under way, or how it ended ───────────────────────────────────
  const ending = () => (busy() ? "" : fs().error || (fs().built ? "built" : ""))
  const [putAway, setPutAway] = createSignal("")
  createEffect(() => {
    if (busy()) setPutAway("")
  })
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`
  const builtLine = () => {
    const left = fs().changes.length
    return left ? `Built, except for ${count(left, "change")} still marked on the map.` : "Built. The map shows the app as it is now."
  }
  /** The map is gone, and the conversation is there again: its message box has the keyboard. */
  const dropFlow = () =>
    void b42.invoke("dropFlow").then(
      () => setTimeout(() => document.querySelector<HTMLElement>(".composer textarea")?.focus(), 120),
      (err) => setNotice(message(err)),
    )
  const short = (label: string) => (label.length > 24 ? `${label.slice(0, 23).trimEnd()}…` : label)

  const planeTransform = () => {
    const c = cam()
    // (On whole pixels at 100%: the lines and the words are sharp.)
    if (c.zoom === 1) return `translate(${Math.round(c.x)}px, ${Math.round(c.y)}px)`
    return `translate(${c.x}px, ${c.y}px) scale(${c.zoom})`
  }

  const shownForSelected = () => {
    const s = selectedStep()
    const sh = fs().shown
    return s && sh && sh.step === s.id ? sh : undefined
  }

  /** The page waits for the reviewer's word, or never got there. */
  const waitsHere = () => {
    const sh = shownForSelected()
    return sh?.state === "stopped" || sh?.state === "lost" ? sh : undefined
  }

  const notesTitle = (kind: "findings" | "questions", n: number) =>
    kind === "findings"
      ? n === 1
        ? "1 problem found"
        : `${n} problems found`
      : n === 1
        ? "1 question for you"
        : `${n} questions for you`

  const stepAriaLabel = (s: FlowStep) => {
    const parts = [s.title]
    if (s.state === "new") parts.push("new")
    else if (s.state === "changed") parts.push("changes")
    parts.push(s.kind)
    if (!s.sure) parts.push("not confirmed in the code")
    return parts.join(", ")
  }

  let sectionEl: HTMLElement | undefined
  return (
    <section
      ref={sectionEl}
      class="flow"
      aria-label={flow() ? `Flow: ${flow()!.title}` : "Flow"}
      hidden={props.hidden}
    >
      <Switch>
        {/* Waiting for the first map to arrive. */}
        <Match when={!flow() && work()}>
          <div class="flow-empty" role="status">
            <Icon name="spinner" size={20} />
            <h2>{work() === "building" ? "Building the flow…" : "Mapping the flow…"}</h2>
            <Show when={fs().ask}>
              <p class="flow-empty-ask">“{fs().ask}”</p>
            </Show>
            <p class="flow-empty-note">The agent is reading the code. This can take a few minutes.</p>
            <div class="flow-empty-actions">
              <button class="btn" onClick={() => act("stopFlow")}>
                Stop
              </button>
              <button class="btn" onClick={() => act("openFlow", false)}>
                Follow in Chat
              </button>
            </div>
          </div>
        </Match>

        {/* Agent ended without producing a map. */}
        <Match when={!flow() && fs().error}>
          <div class="flow-empty" role="alert">
            <Icon name="alert" size={20} class="flow-bad-icon" />
            <h2>No map yet</h2>
            <Show when={fs().ask}>
              <p class="flow-empty-ask">“{fs().ask}”</p>
            </Show>
            <p class="flow-empty-note">{fs().error}</p>
            <div class="flow-empty-actions">
              <Show when={fs().ask}>
                <button
                  class="btn primary"
                  ref={(el) => queueMicrotask(() => !props.hidden && (document.activeElement ?? document.body) === document.body && el.focus())}
                  onClick={() => act("runCommand", "flow", fs().ask)}
                >
                  Try again
                </button>
              </Show>
              <button class="btn" onClick={dropFlow}>
                Close
              </button>
            </div>
          </div>
        </Match>

        {/* Fallback when no map, no work and no error. */}
        <Match when={!flow()}>
          <div class="flow-empty">
            <p class="flow-empty-note">No map yet.</p>
            <button class="btn" onClick={dropFlow}>
              Close
            </button>
          </div>
        </Match>

        {/* Map present. */}
        <Match when={flow()}>
          {(f) => (
            <>
              <header class="flow-head">
                <div class="flow-head-top">
                  <h1 title={f().title}>{f().title}</h1>
                  <Show when={fs().picturing || (canPicture() && !busy())}>
                    <button
                      type="button"
                      class="text-btn"
                      disabled={!!fs().picturing}
                      title="Opens each screen that has no picture yet, and takes one. It stops before anything that deletes, pays or sends."
                      onClick={() => act("takeFlowPictures")}
                    >
                      <Show when={fs().picturing} fallback="Take pictures">
                        {(p) => `Pictures ${p().done}/${p().total}`}
                      </Show>
                    </button>
                  </Show>
                  <Show when={fs().undo}>
                    <button type="button" class="text-btn" disabled={busy()} title={`Undo (${keys("mod", "Z")})`} onClick={() => undo(true)}>
                      Undo
                    </button>
                  </Show>
                  <Show when={fs().redo}>
                    <button type="button" class="text-btn" disabled={busy()} title={`Redo (${keys("mod", "shift", "Z")})`} onClick={() => undo(false)}>
                      Redo
                    </button>
                  </Show>
                  <button
                    type="button"
                    class="text-btn flow-more"
                    disabled={busy()}
                    aria-haspopup="menu"
                    aria-expanded={openPop() === "more"}
                    popovertarget="flow-more"
                  >
                    More
                  </button>
                  <div
                    id="flow-more"
                    class="flow-pop flow-pop-more"
                    ref={morePop}
                    popover="auto"
                    role={confirmDrop() ? "dialog" : "menu"}
                    aria-label={confirmDrop() ? "Throw away this map?" : "More"}
                    onToggle={(e) => toggled("more", e.currentTarget)}
                    onFocusOut={onPopLeave}
                    onKeyDown={onPopKey}
                  >
                    <Show
                      when={confirmDrop()}
                      fallback={
                        <>
                          <button
                            type="button"
                            class="flow-pop-item"
                            role="menuitem"
                            disabled={!hasMoved()}
                            title="Puts the steps you moved back in their places"
                            onClick={() => {
                              closePopovers()
                              act("editFlow", { op: "tidy" })
                            }}
                          >
                            Tidy up
                          </button>
                          <button type="button" class="flow-pop-item bad" role="menuitem" onClick={() => setConfirmDrop(performance.now())}>
                            Throw away
                          </button>
                        </>
                      }
                    >
                      <div class="flow-pop-confirm">
                        <p>Throw away this map?</p>
                        <div class="flow-pop-actions">
                          <button type="button" class="btn" ref={(el) => queueMicrotask(() => el.focus())} onClick={closePopovers}>
                            Keep it
                          </button>
                          <button
                            type="button"
                            class="btn flow-btn-bad"
                            onClick={() => {
                              // (It comes up where the pointer is: a double-click is no second yes.)
                              if (performance.now() - confirmDrop() < 500) return
                              closePopovers()
                              dropFlow()
                            }}
                          >
                            Throw away
                          </button>
                        </div>
                      </div>
                    </Show>
                  </div>
                </div>
                <Show when={f().summary}>
                  <details class="flow-notes flow-about">
                    <summary>
                      <Icon name="right" class="caret" />
                      <span>{f().summary}</span>
                    </summary>
                  </details>
                </Show>
                <Show when={f().findings.length > 0}>
                  <details class="flow-notes">
                    <summary>
                      <Icon name="right" class="caret" />
                      <span>{notesTitle("findings", f().findings.length)}</span>
                    </summary>
                    <ul class="thin-scroll">
                      <For each={f().findings}>{(item) => <li>{item}</li>}</For>
                    </ul>
                  </details>
                </Show>
                {/* A new flow waits for these answers: they are open until the reviewer shuts them. */}
                <Show when={f().questions.length > 0}>
                  <details class="flow-notes" ref={(el) => (el.open = f().mode === "new")}>
                    <summary>
                      <Icon name="right" class="caret" />
                      <span>{notesTitle("questions", f().questions.length)}</span>
                    </summary>
                    <ul class="thin-scroll">
                      <For each={f().questions}>{(item) => <li>{item}</li>}</For>
                    </ul>
                  </details>
                </Show>
              </header>

              <div
                class="flow-room"
                classList={{ pan: panning() }}
                role="region"
                aria-label={`Flow canvas: ${f().title}`}
                ref={bindRoom}
                onPointerDown={onRoomDown}
                onPointerMove={onRoomMove}
                onPointerUp={onRoomUp}
                onPointerCancel={onRoomUp}
              >
                <div
                  class="flow-plane"
                  classList={{ ease: easing(), pills: pills() }}
                  style={{ transform: planeTransform() }}
                >
                  <Show when={layout()}>
                    {(l) => (
                      <>
                        <svg
                          class="flow-lines"
                          width="100%"
                          height="100%"
                          style={{ overflow: "visible" }}
                          aria-hidden="true"
                        >
                          <For each={paintedIds()}>
                            {(id) => {
                              const line = () => lineById().get(id)
                              const isNew = () => newIds().has(line()?.from ?? "") || newIds().has(line()?.to ?? "")
                              return <path d={line()?.d} classList={{ hot: isHot(id), new: isNew() }} />
                            }}
                          </For>
                        </svg>
                        <For each={lineIds()}>
                          {(id) => {
                            const line = () => lineById().get(id)
                            return (
                              <Show when={line()?.label}>
                                <span
                                  class="flow-cap"
                                  style={{ left: `${line()?.labelAt.x}px`, top: `${line()?.labelAt.y}px` }}
                                  aria-hidden="true"
                                >
                                  {line()?.label}
                                </span>
                              </Show>
                            )
                          }}
                        </For>
                        <For each={f().steps}>
                          {(s) => {
                            const pos = () => l().pos[s.id] ?? { x: 0, y: 0 }
                            const isOn = () => isSelected(s.id)
                            const isRenaming = () => renamingId() === s.id
                            const goesTo = createMemo(() => (l().chips[s.id] ?? []).map((c) => c.to), [], sameIds)
                            return (
                              <article
                                class={`flow-step ${s.kind} ${s.state}${isOn() ? " on" : ""}`}
                                data-id={s.id}
                                tabindex={isOn() ? 0 : -1}
                                aria-label={stepAriaLabel(s)}
                                aria-current={isOn() ? "step" : undefined}
                                style={{ transform: `translate(${pos().x}px, ${pos().y}px)` }}
                                ref={(el) => {
                                  cardEls.set(s.id, el)
                                  cardObserver.observe(el)
                                  onCleanup(() => {
                                    cardObserver.unobserve(el)
                                    cardEls.delete(s.id)
                                  })
                                }}
                                onPointerDown={(e) => onCardPointerDown(e, s)}
                                onDblClick={(e) => {
                                  if ((e.target as HTMLElement).closest("button, input")) return
                                  startRename(s)
                                }}
                                onFocus={(e) => {
                                  if (!quiet && e.target === e.currentTarget && e.currentTarget.matches(":focus-visible")) reveal(s.id)
                                }}
                                onKeyDown={(e) => onCardKeyDown(e, s)}
                              >
                                <div class="flow-title">
                                  <Show
                                    when={isRenaming()}
                                    fallback={<h2>{s.title}</h2>}
                                  >
                                    <input
                                      class="flow-rename"
                                      type="text"
                                      aria-label="Step title"
                                      maxLength={80}
                                      value={renameDraft()}
                                      ref={(el) => queueMicrotask(() => (el.focus(), el.select()))}
                                      onInput={(e) => setRenameDraft(e.currentTarget.value)}
                                      onBlur={() => commitRename(s)}
                                      onKeyDown={(e) => {
                                        e.stopPropagation()
                                        if (e.isComposing) return
                                        if (e.key === "Enter") {
                                          e.preventDefault()
                                          commitRename(s)
                                          focusCard(s.id)
                                        } else if (e.key === "Escape") {
                                          e.preventDefault()
                                          cancelRename()
                                          focusCard(s.id)
                                        }
                                      }}
                                    />
                                  </Show>
                                  <Show when={s.state !== "exists"}>
                                    <span class="flow-tag">{s.state === "new" ? "New" : "Changes"}</span>
                                  </Show>
                                </div>
                                <div class="flow-body">
                                  <Show when={s.kind === "screen"}>
                                    <StepPicture step={s} meta={fs().pictures[s.id]} src={pics[s.id]} />
                                  </Show>
                                  <Show when={s.kind !== "screen"}>
                                    <p class="flow-step-what">{s.what}</p>
                                  </Show>
                                  <Show when={!s.sure}>
                                    <p class="flow-guess">Not confirmed in the code</p>
                                  </Show>
                                  {/* The ways out that go to a step drawn elsewhere: what one does, then where it goes. */}
                                  <For each={goesTo()}>
                                    {(to) => {
                                      const label = () => l().chips[s.id]?.find((c) => c.to === to)?.label
                                      const title = () => titleById().get(to) ?? to
                                      return (
                                        <div class="flow-way">
                                          <Show when={label()}>
                                            <span aria-hidden="true">{label()}</span>
                                          </Show>
                                          <button
                                            type="button"
                                            class="flow-chip"
                                            aria-label={`${label() || "Then"}: go to ${title()}`}
                                            tabindex={isOn() ? 0 : -1}
                                            onClick={(e) => {
                                              e.stopPropagation()
                                              pick(to)
                                              centerOn(to)
                                              focusCard(to)
                                            }}
                                          >
                                            <Icon name="arrow" />
                                            <span>{title()}</span>
                                          </button>
                                        </div>
                                      )
                                    }}
                                  </For>
                                </div>
                                <Index each={l().ports[s.id]}>
                                  {(port) => (
                                    <span
                                      class="flow-port"
                                      classList={{ hot: isOn() || port().to.some(isSelected) }}
                                      style={{ left: `${port().at.x}px`, top: `${port().at.y}px` }}
                                    />
                                  )}
                                </Index>
                                <Show when={canAdd()}>
                                  <button
                                    type="button"
                                    class="flow-add"
                                    tabindex={isOn() ? 0 : -1}
                                    title="Add a step after this one"
                                    aria-label={`Add a step after ${s.title}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      addAfter(s.id)
                                    }}
                                  >
                                    <Icon name="plus" size={16} />
                                  </button>
                                </Show>
                              </article>
                            )
                          }}
                        </For>
                        {/* (Over the cards: the keyboard's ring around one does not hide the arrow to it.) */}
                        <svg class="flow-lines" width="100%" height="100%" aria-hidden="true">
                          <For each={paintedIds()}>
                            {(id) => <path d={lineById().get(id)?.head} class="head" classList={{ hot: isHot(id) }} />}
                          </For>
                        </svg>
                      </>
                    )}
                  </Show>
                </div>

                <Show when={busy()}>
                  <div class="flow-strip" role="status">
                    <Icon name="spinner" />
                    <span>{work() !== "building" ? "Updating the map…" : fs().changes.length ? `Building ${count(fs().changes.length, "change")}…` : "Finishing the build…"}</span>
                    <button class="btn stop-btn" title="Stop the agent" aria-label="Stop" onClick={() => (focusCard(), act("stopFlow"))}>
                      <Icon name="stop" />
                    </button>
                  </div>
                </Show>
                <Show when={ending() && ending() !== putAway()}>
                  <div class="flow-strip" classList={{ bad: !!fs().error }} role={fs().error ? "alert" : "status"}>
                    <Icon name={fs().error ? "alert" : "check"} />
                    <span>{fs().error || builtLine()}</span>
                    <Show when={!fs().error}>
                      <button class="text-btn" onClick={() => act("openFlow", false)}>
                        See it in Chat
                      </button>
                    </Show>
                    <button class="icon-btn small" title="Close" aria-label="Close" onClick={() => (focusCard(), setPutAway(ending()))}>
                      <Icon name="close" />
                    </button>
                  </div>
                </Show>

                <div class="flow-over">
                  <div class="flow-zoom" role="group" aria-label="Zoom">
                    <button type="button" class="icon-btn small" aria-label="Zoom out" title="Zoom out" disabled={pills()} onClick={() => ((userMoved = true), zoomBy(0.8))}>
                      <Icon name="minus" />
                    </button>
                    <button type="button" class="text-btn" title={pills() ? "Back to the cards" : "The whole map in view"} onClick={() => ((userMoved = true), pills() ? showCards() : fitAll())}>
                      {pills() ? "Cards" : "Fit"}
                    </button>
                    <button type="button" class="icon-btn small" aria-label="Zoom in" title="Zoom in" onClick={() => ((userMoved = true), zoomBy(1.25))}>
                      <Icon name="plus" />
                    </button>
                  </div>
                  <Show when={waitsHere()}>
                    {(sh) => (
                      <div class="flow-walk" role="status">
                        <div class="flow-walk-text">
                          <Icon name="alert" />
                          <span>
                            {sh().state === "stopped"
                              ? `Stopped before “${sh().next || "this step"}”${sh().say ? ` — ${sh().say}` : ""}`
                              : sh().say || "Could not reach this step."}
                          </span>
                        </div>
                        <div class="flow-walk-actions">
                          <button
                            type="button"
                            class="btn"
                            disabled={busy()}
                            title="Takes the page as it is now as this step's picture"
                            onClick={() => (focusCard(), act("useFlowPage", sh().step))}
                          >
                            Use this page
                          </button>
                          <Show when={sh().state === "stopped"}>
                            <button
                              type="button"
                              class="btn flow-btn-bad"
                              disabled={busy()}
                              title={`Presses “${sh().next}” on the page, for real`}
                              onClick={() => (focusCard(), act("showFlowStep", sh().step, true))}
                            >
                              {sh().next ? `Press “${short(sh().next!)}”` : "Press it"}
                            </button>
                          </Show>
                        </div>
                      </div>
                    )}
                  </Show>
                </div>
              </div>

              <Show when={selectedStep()}>
                {(step) => (
                  <div class="flow-foot thin-scroll">
                    <div class="flow-foot-head">
                      <h2>{step().title}</h2>
                      <Show when={step().screen && step().screen!.path !== "/" && step().screen!.path}>
                        {(p) => <span class="flow-foot-path mono">{p()}</span>}
                      </Show>
                      <Show when={shownForSelected()?.state === "walking"}>
                        <span class="flow-foot-going" role="status">
                          <Icon name="spinner" />
                          Walking to this step…
                        </span>
                      </Show>
                      <Show when={canRemove(step())}>
                        <button
                          type="button"
                          class="icon-btn small flow-foot-remove"
                          title="Remove step (Delete)"
                          aria-label={`Remove ${step().title}`}
                          onClick={() => removeStep(step())}
                        >
                          <Icon name="trash" />
                        </button>
                      </Show>
                    </div>

                    <textarea
                      class="flow-what"
                      rows={1}
                      aria-label="What happens in this step"
                      placeholder="What happens here?"
                      maxLength={600}
                      disabled={busy()}
                      value={whatDraft()}
                      onInput={(e) => setWhatDraft(e.currentTarget.value)}
                      onBlur={commitWhat}
                      onKeyDown={(e) => {
                        // (One run of words: Enter has no line to make in it, and saves.)
                        if (e.isComposing || (e.key !== "Escape" && e.key !== "Enter")) return
                        e.preventDefault()
                        e.stopPropagation()
                        if (e.key === "Escape") setWhatDraft(saidOf(step()))
                        focusCard(step().id)
                      }}
                    />

                    <Show when={step().screen?.needs || step().code.length > 0}>
                      <dl class="flow-meta">
                        <Show when={step().screen?.needs}>
                          {(needs) => (
                            <>
                              <dt>Needs</dt>
                              <dd>{needs()}</dd>
                            </>
                          )}
                        </Show>
                        <Show when={step().code.length > 0}>
                          <dt>Code</dt>
                          <dd class="flow-code-list">
                            <For each={step().code}>
                              {(loc) => (
                                <button
                                  type="button"
                                  class="flow-code-link mono"
                                  disabled={!state.site?.directory}
                                  title={state.site?.directory ? `Open ${loc.file}:${loc.line} in Zed` : undefined}
                                  onClick={() => act("openInZed", { file: loc.file, line: loc.line })}
                                >
                                  {`${loc.file}:${loc.line}`}
                                </button>
                              )}
                            </For>
                          </dd>
                        </Show>
                      </dl>
                    </Show>
                  </div>
                )}
              </Show>

              <div class="flow-bar">
                <textarea
                  ref={askEl}
                  class="flow-ask thin-scroll"
                  rows={1}
                  placeholder={f().mode === "new" && f().questions.length ? "Answer a question, or ask for a change" : "Ask for a change to this map"}
                  aria-label="Ask for a change to this map"
                  value={askDraft()}
                  onInput={(e) => setAskDraft(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    // As in the message box (composer.tsx): Enter sends, shift+Enter is a new line.
                    if (e.isComposing || e.key !== "Enter" || e.shiftKey) return
                    e.preventDefault()
                    if (!e.repeat) sendAsk()
                  }}
                />
                <button
                  type="button"
                  class="icon-btn send"
                  aria-label="Send"
                  title={busy() ? "The agent is at work on the map" : `Send (${keys("enter")})`}
                  disabled={busy() || !askDraft().trim()}
                  onClick={() => (askEl?.focus(), sendAsk())}
                >
                  <Icon name="send" />
                </button>
                <Show when={fs().changes.length > 0}>
                  <button
                    type="button"
                    class="btn primary flow-build"
                    disabled={busy()}
                    aria-haspopup="dialog"
                    aria-expanded={openPop() === "build"}
                    popovertarget="flow-build"
                  >
                    {`Build (${fs().changes.length})`}
                  </button>
                </Show>
                <div
                  id="flow-build"
                  class="flow-pop flow-pop-build"
                  ref={buildPop}
                  popover="auto"
                  role="dialog"
                  aria-label="Build these changes?"
                  onToggle={(e) => toggled("build", e.currentTarget)}
                  onFocusOut={onPopLeave}
                  onKeyDown={onPopKey}
                >
                  <h3>Build these changes?</h3>
                  <p class="flow-pop-note">The agent will edit your files to match:</p>
                  <ul class="flow-pop-list thin-scroll">
                    <For each={fs().changes}>{(line) => <li>{line}</li>}</For>
                  </ul>
                  <Show when={f().questions.length > 0}>
                    <p class="flow-pop-note">
                      {f().questions.length === 1 ? "1 question is open." : `${f().questions.length} questions are open.`} The agent will build the map as it is drawn.
                    </p>
                  </Show>
                  <div class="flow-pop-actions">
                    <button type="button" class="btn" onClick={closePopovers}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      class="btn primary"
                      onClick={() => {
                        closePopovers()
                        focusCard()
                        act("buildFlow")
                      }}
                    >
                      Build changes
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </Match>
      </Switch>
    </section>
  )
}
