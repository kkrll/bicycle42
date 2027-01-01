// Where a flow's cards go on its canvas and which lines connect them (flow.tsx): pure, so it can
// be tested without a DOM.
//
// The main path runs down column 0; side steps sit to the right of the step they branch from, each
// in the first free vertical slot, ordered by their source's height. A link between neighbours is
// drawn as a line with its label; a link that goes back, skips ahead or closes a cycle stays on
// its source card as a jump link ("Escape → Signed in, at the room"). A step the reviewer dragged
// (`at`, or a live drag override) stays where they put it.

import type { Flow, FlowLink, FlowStep } from "../shared/flow"
import type { Rect } from "../shared/types"

/** Card width and spacing, in the map's own CSS-px space. */
export const FLOW_CARD_W = 232
export const FLOW_GAP_X = 76
export const FLOW_GAP_Y = 48
export const FLOW_SIDE_GAP_Y = 40
export const FLOW_DEFAULT_SCREEN_H = 196
export const FLOW_DEFAULT_STEP_H = 92

export type Point = { x: number; y: number }

export type FlowLine = {
  from: string
  to: string
  label: string
  kind: "main" | "side"
  /** SVG path for the line itself. */
  d: string
  /** SVG path for its arrowhead. */
  head: string
  /** Top-left of its label, in canvas space. */
  labelAt: Point
}

export type FlowChip = { from: string; to: string; label: string }

export type FlowLayout = {
  /** Final position of each step (honoring `overrides` and `step.at`). */
  pos: Record<string, Point>
  /** Measured or fallback height of each step. */
  heights: Record<string, number>
  /** Assigned column (0 for main, 1+ for side steps). */
  col: Record<string, number>
  /** Drawn neighbour lines, with their paths and label places. */
  lines: FlowLine[]
  /** Back/skip/cycle links grouped by their source step id. */
  chips: Record<string, FlowChip[]>
  /** Tight bounding box of every card on the canvas. */
  bounds: Rect
}

type RawLine = { from: string; to: string; label: string; kind: "main" | "side" }

const defaultHeight = (step: FlowStep) => (step.kind === "screen" ? FLOW_DEFAULT_SCREEN_H : FLOW_DEFAULT_STEP_H)

const round = (n: number) => Math.round(n * 10) / 10

/** Lays out `flow` given each card's measured height (when known) and any live drag overrides. */
export function layoutFlow(
  flow: Flow,
  measured: Record<string, number> = {},
  overrides?: Record<string, Point>,
): FlowLayout {
  const steps = flow.steps
  if (!steps.length) {
    return { pos: {}, heights: {}, col: {}, lines: [], chips: {}, bounds: { x: 0, y: 0, width: 0, height: 0 } }
  }

  const byId = new Map(steps.map((s) => [s.id, s]))
  const order = new Map(steps.map((s, i) => [s.id, i]))
  const heights: Record<string, number> = {}
  for (const s of steps) {
    const h = measured[s.id]
    heights[s.id] = h && h > 0 ? h : defaultHeight(s)
  }

  // Deduplicate links defensively and drop any dangling or self-referential link.
  const seenLink = new Set<string>()
  const links: FlowLink[] = []
  for (const l of flow.links) {
    if (l.from === l.to || !byId.has(l.from) || !byId.has(l.to)) continue
    const key = `${l.from}\0${l.to}`
    if (seenLink.has(key)) continue
    seenLink.add(key)
    links.push(l)
  }

  const outLinks = new Map<string, FlowLink[]>()
  for (const l of links) {
    const list = outLinks.get(l.from)
    if (list) list.push(l)
    else outLinks.set(l.from, [l])
  }

  const main = steps.filter((s) => !s.side)
  const col: Record<string, number> = {}
  const rawLines: RawLine[] = []
  const lineKey = new Set<string>()
  const addLine = (l: RawLine) => {
    const k = `${l.from}\0${l.to}`
    if (lineKey.has(k)) return
    lineKey.add(k)
    rawLines.push(l)
  }

  // Main steps occupy column 0; BFS outward assigns every reachable side step its shallowest
  // column so link order cannot push a direct branch out past column 1.
  const queue: string[] = []
  for (const s of main) {
    col[s.id] = 0
    queue.push(s.id)
  }

  const expand = () => {
    for (let head = 0; head < queue.length; head++) {
      const from = queue[head]!
      for (const l of outLinks.get(from) ?? []) {
        if (col[l.to] !== undefined) continue
        col[l.to] = col[from]! + 1
        addLine({ from: l.from, to: l.to, label: l.label, kind: "side" })
        queue.push(l.to)
      }
    }
  }
  expand()

  // Any side step nothing on the main path leads to (orphans or disconnected side cycles) starts
  // in column 1, and its own outgoing side chain fans right from there without looping.
  for (const s of steps) {
    if (col[s.id] !== undefined) continue
    col[s.id] = 1
    queue.length = 0
    queue.push(s.id)
    expand()
  }

  // Neighbouring main steps get a vertical line when linked.
  for (let i = 1; i < main.length; i++) {
    const prev = main[i - 1]!
    const cur = main[i]!
    const link = links.find((l) => l.from === prev.id && l.to === cur.id)
    if (link) addLine({ from: link.from, to: link.to, label: link.label, kind: "main" })
  }

  // Every remaining link (skips, back-edges, cross-edges, cycle closers) becomes a jump chip on
  // its source card.
  const chips: Record<string, FlowChip[]> = {}
  for (const l of links) {
    if (lineKey.has(`${l.from}\0${l.to}`)) continue
    ;(chips[l.from] ??= []).push({ from: l.from, to: l.to, label: l.label })
  }

  // Automatic positions: main column straight down, then side columns left-to-right.
  const auto: Record<string, Point> = {}
  let y = 0
  for (const s of main) {
    auto[s.id] = { x: 0, y }
    y += heights[s.id]! + FLOW_GAP_Y
  }

  const sideParent = new Map<string, string>()
  for (const l of rawLines) {
    if (l.kind === "side" && !sideParent.has(l.to)) sideParent.set(l.to, l.from)
  }

  const maxCol = Math.max(0, ...steps.map((s) => col[s.id]!))
  for (let c = 1; c <= maxCol; c++) {
    const inCol = steps.filter((s) => s.side && col[s.id] === c)
    const sourceY = (s: FlowStep) => {
      const parent = sideParent.get(s.id)
      // (One that nothing leads to goes under the last row: beside the first it would read as its branch.)
      return parent ? (auto[parent]?.y ?? 0) : y
    }
    inCol.sort((a, b) => sourceY(a) - sourceY(b) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
    let free = 0
    for (const s of inCol) {
      const top = Math.max(sourceY(s), free)
      auto[s.id] = { x: c * (FLOW_CARD_W + FLOW_GAP_X), y: top }
      free = top + heights[s.id]! + FLOW_SIDE_GAP_Y
    }
  }

  // Final positions honor live drag overrides, then reviewer-saved `at`, else automatic layout.
  const pos: Record<string, Point> = {}
  for (const s of steps) {
    const p = overrides?.[s.id] ?? s.at ?? auto[s.id]!
    pos[s.id] = { x: p.x, y: p.y }
  }

  // Route every drawn line between the final card positions. Side lines from different sources
  // use staggered vertical lanes so parallel branches do not draw on top of each other.
  const sideSrcs = [...new Set(rawLines.filter((l) => l.kind === "side").map((l) => l.from))].sort(
    (a, b) => pos[b]!.y - pos[a]!.y,
  )

  const lines: FlowLine[] = rawLines.map((l) => {
    const a = pos[l.from]!
    const b = pos[l.to]!
    const ah = heights[l.from]!
    const bh = heights[l.to]!
    if (l.kind === "main") {
      const x1 = round(a.x + FLOW_CARD_W / 2)
      const y1 = round(a.y + ah)
      const x2 = round(b.x + FLOW_CARD_W / 2)
      const y2 = round(b.y)
      const m = round((y1 + y2) / 2)
      return {
        ...l,
        d: `M${x1} ${y1}C${x1} ${m} ${x2} ${m} ${x2} ${round(y2 - 6)}`,
        head: `M${round(x2 - 5)} ${round(y2 - 8)}h10l-5 7z`,
        labelAt: { x: round((x1 + x2) / 2 + 10), y: round(m - 9) },
      }
    }
    const x1 = round(a.x + FLOW_CARD_W)
    const y1 = round(a.y + Math.min(40, ah / 2))
    const x2 = round(b.x)
    const y2 = round(b.y + Math.min(40, bh / 2))
    const m = round(x1 + 16 + (sideSrcs.indexOf(l.from) % 5) * 10)
    const dy = y2 - y1
    let seg: string
    if (Math.abs(dy) < 12 && x2 >= x1 + 10) {
      seg = `L${round(x2 - 6)} ${y2}`
    } else if (x2 >= m + 14) {
      const r = round(Math.min(8, Math.abs(dy) / 2))
      const sy = Math.sign(dy) * r
      seg = `H${round(m - r)}Q${m} ${y1} ${m} ${round(y1 + sy)}V${round(y2 - sy)}Q${m} ${y2} ${round(m + r)} ${y2}H${round(x2 - 6)}`
    } else {
      // Reviewer dragged the target left of its source: curve cleanly instead of folding back.
      seg = `C${round(x1 + 36)} ${y1} ${round(x2 - 36)} ${y2} ${round(x2 - 6)} ${y2}`
    }
    return {
      ...l,
      d: `M${x1} ${y1}${seg}`,
      head: `M${round(x2 - 8)} ${round(y2 - 5)}v10l7-5z`,
      labelAt: { x: round(b.x + 2), y: round(b.y - 19) },
    }
  })

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const s of steps) {
    const p = pos[s.id]!
    const h = heights[s.id]!
    minX = Math.min(minX, p.x)
    minY = Math.min(minY, p.y)
    maxX = Math.max(maxX, p.x + FLOW_CARD_W)
    maxY = Math.max(maxY, p.y + h)
  }

  return {
    pos,
    heights,
    col,
    lines,
    chips,
    bounds: { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) },
  }
}

/** Which step an arrow key moves focus to from `fromId`, preferring direct links in that direction
 *  before falling back to the nearest card in that half-plane. */
export function neighborStep(layout: FlowLayout, fromId: string, dir: "up" | "down" | "left" | "right"): string | undefined {
  const origin = layout.pos[fromId]
  if (!origin) return undefined
  const center = (id: string) => {
    const p = layout.pos[id]!
    return { x: p.x + FLOW_CARD_W / 2, y: p.y + (layout.heights[id] ?? FLOW_DEFAULT_STEP_H) / 2 }
  }
  const c0 = center(fromId)

  // Direct neighbour along a drawn line when it lies in the requested direction.
  if (dir === "down") {
    const hit = layout.lines.find((l) => l.kind === "main" && l.from === fromId && center(l.to).y > c0.y)
    if (hit) return hit.to
  } else if (dir === "up") {
    const hit = layout.lines.find((l) => l.kind === "main" && l.to === fromId && center(l.from).y < c0.y)
    if (hit) return hit.from
  } else if (dir === "right") {
    const hits = layout.lines
      .filter((l) => l.kind === "side" && l.from === fromId && center(l.to).x > c0.x)
      .sort((a, b) => layout.pos[a.to]!.y - layout.pos[b.to]!.y)
    if (hits[0]) return hits[0].to
  } else if (dir === "left") {
    const hit = layout.lines.find((l) => l.kind === "side" && l.to === fromId && center(l.from).x < c0.x)
    if (hit) return hit.from
  }

  // Spatial fallback so arrow keys still move between side cards, orphans and dragged cards.
  let best: string | undefined
  let bestScore = Infinity
  for (const id of Object.keys(layout.pos)) {
    if (id === fromId) continue
    const c = center(id)
    const dx = c.x - c0.x
    const dy = c.y - c0.y
    const primary = dir === "down" ? dy : dir === "up" ? -dy : dir === "right" ? dx : -dx
    if (primary <= 10) continue
    const cross = dir === "down" || dir === "up" ? Math.abs(dx) : Math.abs(dy)
    const score = primary + cross * 2.5
    if (score < bestScore) {
      bestScore = score
      best = id
    }
  }
  return best
}
