// Compare: the whole page as it was when a note's turn began, beside the page once that turn had
// ended and settled (Commands.turnPictures), in one native <dialog> over the window, as the
// lightbox is. Three ways to look:
//   · Scrub: "before" left of a line, "after" right of it; drag the line, or ← →.
//   · Fade: "after" over "before", as clear as the slider says.
//   · Changes: "after" greyed out, with every pixel that changed marked in the accent colour,
//     and how much of the page that is.
import { Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup } from "solid-js"
import { render } from "solid-js/web"
import { mac, setPageCovered } from "./store"
import { Icon } from "./icons"
import "./board.css"

type Pictures = { title: string; before: string; after: string }
type Way = "scrub" | "fade" | "changes"

const [shown, setShown] = createSignal<Pictures | null>(null)
const [way, setWay] = createSignal<Way>("scrub")
const [at, setAt] = createSignal(0.5)
const [fade, setFade] = createSignal(0.5)
let dialog: HTMLDialogElement | undefined
let opener: HTMLElement | null = null

/** A channel that moved more than this (of 255) counts as changed: JPEG's own noise stays under. */
const CHANGED = 40

/** The share of pixels that changed, and a picture of `after` greyed out with them marked. */
export function changesOf(before: ImageData, after: ImageData, mark: [number, number, number]): { share: number; image: ImageData } {
  const w = Math.min(before.width, after.width)
  const h = Math.min(before.height, after.height)
  const out = new ImageData(w, h)
  let changed = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const a = (y * before.width + x) * 4
      const b = (y * after.width + x) * 4
      const o = (y * w + x) * 4
      const d = Math.max(Math.abs(before.data[a]! - after.data[b]!), Math.abs(before.data[a + 1]! - after.data[b + 1]!), Math.abs(before.data[a + 2]! - after.data[b + 2]!))
      if (d > CHANGED) {
        changed++
        out.data[o] = mark[0]
        out.data[o + 1] = mark[1]
        out.data[o + 2] = mark[2]
      } else {
        const grey = 0.299 * after.data[b]! + 0.587 * after.data[b + 1]! + 0.114 * after.data[b + 2]!
        const v = Math.round(255 - (255 - grey) * 0.35)
        out.data[o] = out.data[o + 1] = out.data[o + 2] = v
      }
      out.data[o + 3] = 255
    }
  return { share: w * h ? changed / (w * h) : 0, image: out }
}

function loaded(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error("The picture could not be read."))
    img.src = src
  })
}

function pixels(img: HTMLImageElement, w: number, h: number): ImageData {
  const c = document.createElement("canvas")
  c.width = w
  c.height = h
  const g = c.getContext("2d", { willReadFrequently: true })!
  g.drawImage(img, 0, 0, w, h)
  return g.getImageData(0, 0, w, h)
}

function Stage(props: { p: Pictures }) {
  let room!: HTMLDivElement
  const [natural, setNatural] = createSignal({ width: 0, height: 0 })
  const [roomSize, setRoomSize] = createSignal({ width: 0, height: 0 })
  const [share, setShare] = createSignal<number | undefined>()
  let canvas: HTMLCanvasElement | undefined
  createEffect(() => {
    const p = props.p
    setShare(undefined)
    void loaded(p.after).then((img) => setNatural({ width: img.naturalWidth, height: img.naturalHeight }))
  })
  const watch = new ResizeObserver(() => setRoomSize({ width: room.clientWidth, height: room.clientHeight }))
  onCleanup(() => watch.disconnect())
  /** The stack's size: the pictures whole in the room, never larger than they are. */
  const fit = createMemo(() => {
    const n = natural()
    const r = roomSize()
    if (!n.width || !r.width) return undefined
    const s = Math.min(1, (r.width - 32) / n.width, (r.height - 16) / n.height)
    return { width: Math.round(n.width * s), height: Math.round(n.height * s) }
  })
  // The changes, drawn once per pair of pictures at their own size.
  createEffect(() => {
    if (way() !== "changes" || !canvas || !natural().width) return
    const p = props.p
    const { width, height } = natural()
    void Promise.all([loaded(p.before), loaded(p.after)]).then(([b, a]) => {
      if (shown() !== p || !canvas) return
      const accent = getComputedStyle(document.documentElement).getPropertyValue("--danger").trim() || "#e5484d"
      const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(accent)
      const mark: [number, number, number] = m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : [229, 72, 77]
      const { share, image } = changesOf(pixels(b, width, height), pixels(a, width, height), mark)
      canvas.width = width
      canvas.height = height
      canvas.getContext("2d")!.putImageData(image, 0, 0)
      setShare(share)
    })
  })
  const scrubTo = (e: PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setAt(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)))
  }
  return (
    <>
      <Show when={way() === "changes"}>
        <p class="compare-aside compare-share">
          {share() === undefined ? "Finding what changed…" : share()! === 0 ? "Nothing changed on screen." : `${share()! < 0.001 ? "Under 0.1" : (share()! * 100).toFixed(1)}% of the page changed.`}
        </p>
      </Show>
      <div class="compare-room" ref={(el) => ((room = el), watch.observe(el))}>
        <Show when={fit()}>
          {(f) => (
            <div
              class="compare-stack"
              classList={{ scrub: way() === "scrub" }}
              style={{ width: `${f().width}px`, height: `${f().height}px` }}
              onPointerDown={(e) => {
                if (way() !== "scrub") return
                ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
                scrubTo(e)
              }}
              onPointerMove={(e) => way() === "scrub" && e.buttons & 1 && scrubTo(e)}
            >
              <Switch>
                <Match when={way() === "scrub"}>
                  <img src={props.p.after} alt="After" draggable={false} />
                  <img src={props.p.before} alt="Before" draggable={false} style={{ "clip-path": `inset(0 ${(1 - at()) * 100}% 0 0)` }} />
                  <div class="compare-line" style={{ left: `${at() * 100}%` }} />
                  <span class="compare-tag" style={{ left: "8px" }}>
                    Before
                  </span>
                  <span class="compare-tag" style={{ right: "8px" }}>
                    After
                  </span>
                </Match>
                <Match when={way() === "fade"}>
                  <img src={props.p.before} alt="Before" draggable={false} />
                  <img src={props.p.after} alt="After" draggable={false} style={{ opacity: fade() }} />
                </Match>
                <Match when={way() === "changes"}>
                  <canvas ref={canvas} aria-label="What changed, marked" />
                </Match>
              </Switch>
            </div>
          )}
        </Show>
      </div>
    </>
  )
}

function mount(): HTMLDialogElement {
  if (dialog) return dialog
  const host = document.createElement("div")
  document.body.append(host)
  const ways: Array<[Way, string]> = [
    ["scrub", "Scrub"],
    ["fade", "Fade"],
    ["changes", "Changes"],
  ]
  render(
    () => (
      <dialog
        class="compare"
        ref={dialog}
        aria-label="Compare before and after"
        onClose={() => {
          setPageCovered(false)
          setShown(null)
          opener?.focus()
        }}
        onKeyDown={(e) => {
          if (way() === "scrub" && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
            setAt((x) => Math.min(1, Math.max(0, x + (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 0.1 : 0.02))))
            e.preventDefault()
          } else if (e.key === "1" || e.key === "2" || e.key === "3") setWay(ways[Number(e.key) - 1]![0])
        }}
      >
        <Show when={shown()}>
          {(p) => (
            <>
              <div class="compare-head" classList={{ mac: mac() }}>
                <span class="compare-name" title={p().title}>
                  {p().title}
                </span>
                <div class="compare-modes" role="group" aria-label="How to compare">
                  {ways.map(([w, name], i) => (
                    <button aria-pressed={way() === w} title={`${name} (${i + 1})`} onClick={() => setWay(w)}>
                      {name}
                    </button>
                  ))}
                </div>
                <Show when={way() === "fade"}>
                  <input class="compare-fade" type="range" min="0" max="1" step="0.01" value={fade()} aria-label="How much of after shows" onInput={(e) => setFade(Number(e.currentTarget.value))} />
                </Show>
                <span class="compare-aside">{way() === "scrub" ? "Drag across the page, or ← →." : way() === "fade" ? "Before, with after over it." : ""}</span>
                <button class="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => dialog!.close()}>
                  <Icon name="close" />
                </button>
              </div>
              <Stage p={p()} />
            </>
          )}
        </Show>
      </dialog>
    ),
    host,
  )
  return dialog!
}

/** Opens the page before and after a turn, to compare. */
export function openCompare(p: Pictures): void {
  const d = mount()
  opener = document.activeElement as HTMLElement | null
  setShown(p)
  setAt(0.5)
  // The whole window: the page view is taken away while it is open.
  setPageCovered(true)
  if (!d.open) d.showModal()
}
