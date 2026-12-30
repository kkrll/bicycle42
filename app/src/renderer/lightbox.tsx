// A message's pictures, large: lazy entry point for the lightbox dialog (lightbox-dialog.tsx).
import type { ChatImage } from "../shared/types"

let openSeq = 0

export function openLightbox(list: ChatImage[], at: number): void {
  const opener = document.activeElement as HTMLElement | null
  const copy = [...list]
  const seq = ++openSeq
  void import("./lightbox-dialog").then((m) => {
    if (seq === openSeq) m.openLightboxDialog(copy, at, opener)
  })
}
