// Compare: lazy entry point for the before/after comparison dialog (compare-dialog.tsx).
// Keeps the dialog, pixel-diff code, and board/compare CSS out of the initial renderer chunk.
export type Pictures = { title: string; before: string; after: string }

let openSeq = 0

/** Opens the page before and after a turn, to compare. */
export function openCompare(p: Pictures): void {
  const opener = document.activeElement as HTMLElement | null
  const seq = ++openSeq
  void import("./compare-dialog").then((m) => {
    if (seq === openSeq) m.openCompareDialog(p, opener)
  })
}
