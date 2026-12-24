// Where the board's frames go on its canvas, and how the canvas is seen (board.tsx): pure, so it
// can be tested.
//
// The canvas has a space of its own, in CSS pixels of the pages: a frame is as big there as its
// page is laid out (a desktop's 1280 wide, a phone's 390 or so; frameSize in shared/types.ts).
// The window sees it through a camera: a point p of the canvas is at p·zoom + (x, y) in the room.

import type { Rect } from "../shared/types"

/** Canvas units between frames of a row, and between rows (below a row's name). */
export const FRAME_GAP = 64
export const ROW_GAP = 120
/** Canvas units a row's name takes above its frames (drawn in the window's own size, but it needs
 *  the room at every zoom: this is the room at zoom 1). */
export const ROW_HEAD = 120

export type Camera = { x: number; y: number; zoom: number }
export const ZOOM_MIN = 0.05
export const ZOOM_MAX = 2

export type CanvasLayout = {
  /** Each frame's place, in the frames' order. */
  frames: Rect[]
  /** Each row's name and where its name goes (the top left of its head). */
  rows: Array<{ name: string; x: number; y: number }>
  /** All of it. */
  bounds: Rect
}

/** The frames in rows, in the order their rows first appear: each row left to right, top-aligned,
 *  under its name. */
export function canvasLayout(frames: Array<{ row: string; width: number; height: number }>): CanvasLayout {
  const order: string[] = []
  for (const f of frames) if (!order.includes(f.row)) order.push(f.row)
  const out: Rect[] = new Array(frames.length)
  const rows: CanvasLayout["rows"] = []
  let y = 0
  let wide = 0
  for (const name of order) {
    rows.push({ name, x: 0, y })
    let x = 0
    let tall = 0
    frames.forEach((f, i) => {
      if (f.row !== name) return
      out[i] = { x, y: y + ROW_HEAD, width: f.width, height: f.height }
      x += f.width + FRAME_GAP
      tall = Math.max(tall, f.height)
    })
    wide = Math.max(wide, x - FRAME_GAP)
    y += ROW_HEAD + tall + ROW_GAP
  }
  return { frames: out, rows, bounds: { x: 0, y: 0, width: Math.max(0, wide), height: Math.max(0, y - ROW_GAP) } }
}

export const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z))

/** The camera that shows `r` whole in `room`, centred, `pad` px of the room around it, no larger
 *  than `most`. */
export function fitCamera(r: Rect, room: { width: number; height: number }, pad = 32, most = 1): Camera {
  if (r.width <= 0 || r.height <= 0 || room.width <= 0 || room.height <= 0) return { x: pad, y: pad, zoom: 1 }
  const zoom = clampZoom(Math.min(most, (room.width - 2 * pad) / r.width, (room.height - 2 * pad) / r.height))
  return { zoom, x: (room.width - r.width * zoom) / 2 - r.x * zoom, y: (room.height - r.height * zoom) / 2 - r.y * zoom }
}

/** The camera zoomed to `zoom` with the room's point `at` staying where it is (under the pointer). */
export function zoomAt(c: Camera, zoom: number, at: { x: number; y: number }): Camera {
  const z = clampZoom(zoom)
  const k = z / c.zoom
  return { zoom: z, x: at.x - (at.x - c.x) * k, y: at.y - (at.y - c.y) * k }
}

/** A canvas rectangle where the camera puts it in the room. */
export function onScreen(r: Rect, c: Camera): Rect {
  return { x: r.x * c.zoom + c.x, y: r.y * c.zoom + c.y, width: r.width * c.zoom, height: r.height * c.zoom }
}

/** The smallest zoom at which a frame is worth a live page: below it, text is too small to read
 *  and a picture shows as much. */
export const LIVE_ZOOM = 0.25
/** At least this much of a live frame's height is in the room (window px). */
const LIVE_TALLEST_CUT = 120

/** Which frames go live at rest, `most` at most, nearest the middle of the room first: those the
 *  room shows whole across and from their top (a live page can't be cut at its left, right or
 *  top: it would be laid out narrower, or start lower, than its picture), at LIVE_ZOOM or more.
 *  Its bottom may be cut: the page's view is then as tall as the room shows, and frames shown
 *  whole go first. For each frame,
 *  its view's rectangle in the room, or null. `least`: another zoom than LIVE_ZOOM. */
export function liveRects(frames: Rect[], c: Camera, room: { width: number; height: number }, most: number, least = LIVE_ZOOM): Array<Rect | null> {
  const out: Array<Rect | null> = frames.map(() => null)
  if (c.zoom < least) return out
  const mid = { x: room.width / 2, y: room.height / 2 }
  const can = frames
    .map((f, i) => {
      const s = onScreen(f, c)
      if (s.x < -0.5 || s.x + s.width > room.width + 0.5 || s.y < -0.5 || s.y > room.height - LIVE_TALLEST_CUT) return undefined
      const r = { x: s.x, y: s.y, width: s.width, height: Math.min(s.height, room.height - s.y) }
      // (Up and down counts thrice: the row across the middle stays together.)
      const d = Math.hypot(r.x + r.width / 2 - mid.x, 3 * (r.y + r.height / 2 - mid.y))
      return { i, r, d, cut: r.height < s.height - 0.5 }
    })
    .filter((x): x is { i: number; r: Rect; d: number; cut: boolean } => !!x)
    // Whole frames before those cut at the bottom (the next row peeking in), then the nearest.
    .sort((a, b) => Number(a.cut) - Number(b.cut) || a.d - b.d)
    .slice(0, Math.max(0, most))
  for (const { i, r } of can) out[i] = r
  return out
}
