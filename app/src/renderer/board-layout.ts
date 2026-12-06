// Where the board's panes go (board.tsx): pure, so it can be tested.

import type { Rect } from "../shared/types"

/** The panes in rows, in order, each pane's page box as wide as its `aspect` (width over height)
 *  says at its row's height, every pane with a head `head` px tall above its box, `gap` px
 *  between panes and rows, the whole centred in `room`. Of the ways to split them into rows
 *  (1, 2, … rows of as many each as it takes), the one that gives the pages the most area. The
 *  rectangles are the page boxes, without their heads. */
export function boardLayout(aspects: number[], room: { width: number; height: number }, gap = 12, head = 28): Rect[] {
  const n = aspects.length
  if (!n || room.width <= 0 || room.height <= 0) return []
  let best: { area: number; rows: Array<{ from: number; to: number; h: number }> } | undefined
  for (let r = 1; r <= n; r++) {
    const per = Math.ceil(n / r)
    const rows: Array<{ from: number; to: number; h: number }> = []
    for (let from = 0; from < n; from += per) rows.push({ from, to: Math.min(n, from + per), h: 0 })
    const tall = (room.height - gap * (rows.length - 1)) / rows.length - head
    if (tall <= 0) continue
    let area = 0
    for (const row of rows) {
      const sum = aspects.slice(row.from, row.to).reduce((a, b) => a + b, 0)
      const wide = room.width - gap * (row.to - row.from - 1)
      row.h = Math.max(0, Math.min(tall, wide / sum))
      area += sum * row.h * row.h
    }
    if (!best || area > best.area + 0.5) best = { area, rows }
  }
  if (!best) return []
  const out: Rect[] = []
  const total = best.rows.reduce((t, row) => t + row.h + head, 0) + gap * (best.rows.length - 1)
  let y = Math.max(0, (room.height - total) / 2)
  for (const row of best.rows) {
    const widths = aspects.slice(row.from, row.to).map((a) => Math.floor(a * row.h))
    let x = Math.max(0, (room.width - widths.reduce((a, b) => a + b, 0) - gap * (widths.length - 1)) / 2)
    for (const w of widths) {
      out.push({ x: Math.round(x), y: Math.round(y + head), width: w, height: Math.floor(row.h) })
      x += w + gap
    }
    y += row.h + head + gap
  }
  return out
}
