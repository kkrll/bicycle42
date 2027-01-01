import type { WebContents } from "electron"

/** See Page.walk. */
export type Walked = { look?: { x: number; y: number; width: number; height: number }; missing?: string }

export async function walkPage(_wc: WebContents, _load: (url: string) => void, _to: { url?: string; clicks: string[]; look: string }, _signal: AbortSignal): Promise<Walked> {
  throw new Error("Not built yet.")
}
