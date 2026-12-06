// The takes of an ask (main/takes.ts), as a row under the top bar: each take's number, agent and
// state; a press (or its number key, while no field has the keyboard: the page's overlay sends
// the key when the page has it, core.ts "take") shows it in the page, 0 or Esc the site as it was; Keep brings the one shown into the project, Drop
// all ends them. Side-by-side panes are the window's board's, fed from main's list.
import { For, Show, onCleanup, onMount } from "solid-js"
import { takePanes, type TakeRow } from "../shared/types"
import { act, state } from "./store"

const STATE_WORD: Record<TakeRow["state"], string> = {
  making: "making…",
  ready: "ready",
  failed: "failed",
  kept: "kept",
  dropped: "dropped",
}

export function TakesRow() {
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = state.takes
      if (!t || e.metaKey || e.ctrlKey || e.altKey) return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
      const n = Number(e.key)
      if (e.key === "Escape" && t.shown) act("showTake", 0)
      else if (Number.isInteger(n) && n >= 0 && n <= t.takes.length && e.key.length === 1) act("showTake", n)
      else return
      e.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => window.removeEventListener("keydown", onKey))
  })
  return (
    <Show when={state.takes}>
      {(t) => {
        const shown = () => t().takes.find((x) => x.n === t().shown)
        return (
          <div class="strip takes-row" role="group" aria-label="Takes">
            <span class="strip-text takes-ask" title={t().ask}>
              Takes of “{t().ask}”
            </span>
            <For each={t().takes}>
              {(x) => (
                <button
                  class="btn takes-take"
                  aria-pressed={t().shown === x.n}
                  disabled={x.state !== "ready" || !!t().busy}
                  title={x.error ?? x.address ?? `${x.label} by ${x.agent}`}
                  onClick={() => act("showTake", t().shown === x.n ? 0 : x.n)}
                >
                  <kbd>{x.n}</kbd> {x.agent} · {STATE_WORD[x.state]}
                </button>
              )}
            </For>
            <button class="btn" disabled={takePanes(t()).length < 2 || !!t().busy} title="The ready takes live, side by side" onClick={() => act("openBoard", takePanes(t()))}>
              Side by side
            </button>
            <button class="btn primary" disabled={!shown() || !!t().busy} title={shown() ? `Bring ${shown()!.label}'s changes into the project` : "Show a take first"} onClick={() => shown() && act("keepTake", shown()!.id)}>
              {t().busy === "keeping" ? "Keeping…" : "Keep"}
            </button>
            <button class="btn" disabled={!!t().busy} onClick={() => act("dropTakes")}>
              {t().busy === "dropping" ? "Dropping…" : "Drop all"}
            </button>
          </div>
        )
      }}
    </Show>
  )
}
