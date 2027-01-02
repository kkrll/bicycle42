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
export const FLOW_DEFAULT_SCREEN_H = 181
export const FLOW_DEFAULT_STEP_H = 92
/** A card's title is a strip along its top, and the main path's line runs down through the cards
 *  this far in from their left. */
export const FLOW_TITLE_H = 28
export const FLOW_SPINE_X = 24
/** The whole map at once (Fit): each step its title alone, a pill as wide as its title. */
export const FLOW_PILL_W = 208
const PILL_GAP_X = 40
const PILL_GAP_Y = 28
/** A line leaves from a dot on its card's edge, and ends in a small arrow just short of the next. */
const ARROW = 5
const SHORT = 2
const BEND = 12

export type Point = { x: number; y: number }

export type FlowLine = {
  /** The same for as long as the two steps are linked, wherever they are. */
  id: string
  from: string
  to: string
  label: string
  kind: "main" | "side"
  /** SVG path for the line itself. */
  d: string
  /** SVG path for the arrow it ends in. */
  head: string
  /** Top-left of its label, in canvas space. */
  labelAt: Point
}

/** The dot on a card's edge that lines leave from: one for all of its branches, one for the next step. */
export type FlowPort = {
  kind: FlowLine["kind"]
  /** From the card's top left. */
  at: Point
  /** The steps its lines go to. */
  to: string[]
}

export type FlowChip = { from: string; to: string; label: string }

export type FlowLayout = {
  /** Final position of each step (honoring `overrides` and `step.at`). */
  pos: Record<string, Point>
  /** Measured or fallback height of each step. */
  heights: Record<string, number>
  /** Width of each step: a card's, or its own pill's. */
  widths: Record<string, number>
  /** Assigned column (0 for main, 1+ for side steps). */
  col: Record<string, number>
  /** Drawn neighbour lines, with their paths and label places. */
  lines: FlowLine[]
  /** The dots those lines leave from, by their source step's id. */
  ports: Record<string, FlowPort[]>
  /** Back/skip/cycle links grouped by their source step id. */
  chips: Record<string, FlowChip[]>
  /** Tight bounding box of every card on the canvas. */
  bounds: Rect
}

type RawLine = { id: string; from: string; to: string; label: string; kind: "main" | "side" }

const defaultHeight = (step: FlowStep) => (step.kind === "screen" ? FLOW_DEFAULT_SCREEN_H : FLOW_DEFAULT_STEP_H)

const round = (n: number) => Math.round(n * 10) / 10
/** The middle of a pixel: a line one pixel wide is drawn on one, not across two. */
const mid = (n: number) => Math.floor(n) + 0.5
/** Where on a card's side its lines are: in its body, under the title. */
const sideY = (h: number) => (h <= FLOW_TITLE_H ? h / 2 : Math.min(60, FLOW_TITLE_H + (h - FLOW_TITLE_H) / 2))
const arrowDown = (x: number, y: number) => `M${round(x - 3)} ${round(y - ARROW)}h6l-3 ${ARROW}z`
const arrowRight = (x: number, y: number) => `M${round(x - ARROW)} ${round(y - 3)}v6l${ARROW}-3z`

/** Lays out `flow` given each card's measured height (when known) and any live drag overrides.
 *  With `pills`, the steps are pills of those widths, and where the reviewer put the cards is let be. */
export function layoutFlow(
  flow: Flow,
  measured: Record<string, number> = {},
  overrides?: Record<string, Point>,
  pills?: Record<string, number>,
): FlowLayout {
  const steps = flow.steps
  if (!steps.length) {
    return { pos: {}, heights: {}, widths: {}, col: {}, lines: [], ports: {}, chips: {}, bounds: { x: 0, y: 0, width: 0, height: 0 } }
  }

  const byId = new Map(steps.map((s) => [s.id, s]))
  const order = new Map(steps.map((s, i) => [s.id, i]))
  const heights: Record<string, number> = {}
  for (const s of steps) {
    const h = measured[s.id]
    heights[s.id] = pills ? FLOW_TITLE_H : h && h > 0 ? h : defaultHeight(s)
  }
  const widths: Record<string, number> = {}
  for (const s of steps) widths[s.id] = pills ? pills[s.id] || FLOW_PILL_W : FLOW_CARD_W
  const stride = pills ? FLOW_PILL_W + PILL_GAP_X : FLOW_CARD_W + FLOW_GAP_X
  const gapY = pills ? PILL_GAP_Y : FLOW_GAP_Y
  const sideGapY = pills ? PILL_GAP_Y : FLOW_SIDE_GAP_Y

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
  const addLine = (l: FlowLink, kind: RawLine["kind"]) => {
    const id = `${l.from}\0${l.to}`
    if (lineKey.has(id)) return
    lineKey.add(id)
    rawLines.push({ id, from: l.from, to: l.to, label: l.label, kind })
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
        addLine(l, "side")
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
    if (link) addLine(link, "main")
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
    y += heights[s.id]! + gapY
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
      auto[s.id] = { x: c * stride, y: top }
      free = top + heights[s.id]! + sideGapY
    }
  }

  // Final positions honor live drag overrides, then reviewer-saved `at`, else automatic layout.
  const pos: Record<string, Point> = {}
  for (const s of steps) {
    const p = (pills ? undefined : (overrides?.[s.id] ?? s.at)) ?? auto[s.id]!
    pos[s.id] = { x: p.x, y: p.y }
  }

  // Route every drawn line between the final card positions. Side lines from different sources
  // use staggered vertical lanes so parallel branches do not draw on top of each other.
  const sideSrcs = [...new Set(rawLines.filter((l) => l.kind === "side").map((l) => l.from))].sort(
    (a, b) => pos[b]!.y - pos[a]!.y,
  )

  const ports: Record<string, FlowPort[]> = {}
  const leaves = (l: RawLine, at: Point) => {
    const own = (ports[l.from] ??= [])
    const port = own.find((p) => p.kind === l.kind)
    if (port) port.to.push(l.to)
    else own.push({ kind: l.kind, at, to: [l.to] })
  }

  const lines: FlowLine[] = rawLines.map((l) => {
    const a = pos[l.from]!
    const b = pos[l.to]!
    const ah = heights[l.from]!
    const bh = heights[l.to]!
    if (l.kind === "main") {
      const x1 = mid(a.x + FLOW_SPINE_X)
      const y1 = round(a.y + ah)
      const x2 = mid(b.x + FLOW_SPINE_X)
      const tip = round(b.y - SHORT)
      const y2 = tip - ARROW
      const m = mid((y1 + y2) / 2)
      const dx = x2 - x1
      let seg: string
      if (!dx) seg = `V${y2}`
      else if (y2 > y1) {
        const r = round(Math.min(BEND, Math.abs(dx) / 2, (y2 - y1) / 2))
        const sx = Math.sign(dx) * r
        seg = `V${round(m - r)}Q${x1} ${m} ${round(x1 + sx)} ${m}H${round(x2 - sx)}Q${x2} ${m} ${x2} ${round(m + r)}V${y2}`
      } else {
        // The reviewer dragged the next step above this one: a curve, out of the foot and in at the top.
        seg = `C${x1} ${round(y1 + 48)} ${x2} ${round(y2 - 48)} ${x2} ${y2}`
      }
      leaves(l, { x: x1 - a.x, y: ah })
      return {
        ...l,
        d: `M${x1} ${y1}${seg}`,
        head: arrowDown(x2, tip),
        labelAt: { x: round(Math.max(x1, x2) + 12), y: round(m - 9) },
      }
    }
    const aw = widths[l.from]!
    const x1 = round(a.x + aw)
    const y1 = mid(a.y + sideY(ah))
    const tip = round(b.x - SHORT)
    const x2 = tip - ARROW
    // (Straight across whenever the card it goes to is there to be met.)
    const y2 = mid(Math.max(b.y + sideY(bh), Math.min(a.y + sideY(ah), b.y + bh - 16)))
    // (All of a step's branches go down one trunk; another step's has its own, beside it. Among the
    // pills it is in the gap before the next column: nearer, it would go under a longer pill.)
    const lane = sideSrcs.indexOf(l.from)
    const m = mid(pills ? b.x - 22 - (lane % 2) * 8 : Math.min(a.x + aw + 20 + (lane % 4) * 10, x2 - 8))
    const dy = y2 - y1
    const labelAt = { x: round(b.x + 12), y: round(b.y - 21) }
    // (Dragged up against each other, or one over the other: no room for a line, and none needed.)
    if (Math.abs(b.x - a.x - aw) < 14 && Math.abs(dy) < bh) return { ...l, d: "", head: "", labelAt }
    let seg: string
    if (!dy && x2 > x1) {
      seg = `H${x2}`
    } else if (m >= x1 + 8) {
      const r = round(Math.min(BEND, Math.abs(dy) / 2, m - x1, x2 - m))
      const sy = Math.sign(dy) * r
      seg = `H${round(m - r)}Q${m} ${y1} ${m} ${round(y1 + sy)}V${round(y2 - sy)}Q${m} ${y2} ${round(m + r)} ${y2}H${x2}`
    } else {
      // Reviewer dragged the target left of its source: curve cleanly instead of folding back.
      seg = `C${round(x1 + 48)} ${y1} ${round(x2 - 48)} ${y2} ${x2} ${y2}`
    }
    leaves(l, { x: aw, y: y1 - a.y })
    return {
      ...l,
      d: `M${x1} ${y1}${seg}`,
      head: arrowRight(tip, y2),
      // (Over the title, and in line with it.)
      labelAt,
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
    maxX = Math.max(maxX, p.x + widths[s.id]!)
    maxY = Math.max(maxY, p.y + h)
  }

  return {
    pos,
    heights,
    widths,
    col,
    lines,
    ports,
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
    return { x: p.x + (layout.widths[id] ?? FLOW_CARD_W) / 2, y: p.y + (layout.heights[id] ?? FLOW_DEFAULT_STEP_H) / 2 }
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
