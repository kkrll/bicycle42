// What changed between the page before and after a turn (compare.tsx's Changes): the share of
// pixels that changed, and a picture of "after" greyed out with them marked. Worked out once per
// pair of pictures (and colour of the mark), at most MAX_COMPARE_WIDTH wide: a quarter of the
// work for a picture kept at a 2× screen's device pixels, and switching back to Changes costs
// nothing.
// Nothing of the DOM here but ImageData, so it is tested in node.

/** A channel that moved more than this (of 255) counts as changed: JPEG's own noise stays under. */
const CHANGED = 40
/** The widest the difference is worked out at, image px: as wide as a turn's pictures are kept
 *  now (main/turn-pictures.ts). Older ones were kept at the screen's own pixels. */
const MAX_COMPARE_WIDTH = 1440

export type Mark = [number, number, number]
export type Changes = { share: number; image: ImageData }

/** The share of pixels that changed, and a picture of `after` greyed out with them marked. */
export function changesOf(before: ImageData, after: ImageData, mark: Mark): Changes {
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

/** The size the difference is worked out at: the pictures' own, brought down to MAX_COMPARE_WIDTH
 *  when they are wider. Not by the screen's pixel ratio: a picture already brought down to that
 *  width would be halved again. */
export function cssSize(natural: { width: number; height: number }): { width: number; height: number } {
  const k = Math.max(1, natural.width / MAX_COMPARE_WIDTH)
  return { width: Math.max(1, Math.round(natural.width / k)), height: Math.max(1, Math.round(natural.height / k)) }
}

/** Changes by pair: `read` decodes the pair's pictures at a size (the browser's work), `diff` is
 *  changesOf. Each pair is read and compared once per mark; a failed read is tried again. */
export function changesCache<P extends object>(read: (p: P) => Promise<{ before: ImageData; after: ImageData }>, diff: (b: ImageData, a: ImageData, mark: Mark) => Changes = changesOf) {
  const done = new WeakMap<P, Map<string, Promise<Changes>>>()
  return (p: P, mark: Mark): Promise<Changes> => {
    let byMark = done.get(p)
    if (!byMark) done.set(p, (byMark = new Map()))
    const key = mark.join(",")
    let got = byMark.get(key)
    if (!got) {
      got = read(p).then(({ before, after }) => diff(before, after, mark))
      got.catch(() => byMark!.delete(key))
      byMark.set(key, got)
    }
    return got
  }
}
