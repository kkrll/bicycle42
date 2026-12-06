// The takes of an ask (main/takes.ts), as a row under the top bar: each take's number, agent and
// state; a press (or its number key, while no field has the keyboard: the page's overlay sends
// the key when the page has it, core.ts "take") shows it in the page, 0 or Esc the site as it was;
// Keep brings the one shown into the project, Drop all ends them. A failed take says why in the
// row, and each take's conversation opens from it to read (TakeTalk). Side-by-side panes are the
// window's board's, fed from main's list.
import { For, Show, createEffect, createSignal, on, onCleanup, onMount } from "solid-js"
import { takeNumber } from "../shared/keys"
import { takePanes, type ChatItem, type TakeRow } from "../shared/types"
import { ReadTranscript } from "./chat"
import { Icon } from "./icons"
import { act, b42, message, setPageCovered, state } from "./store"

const STATE_WORD: Record<TakeRow["state"], string> = {
  making: "making…",
  ready: "ready",
  failed: "failed",
  kept: "kept",
  dropped: "dropped",
}

/** The take whose conversation is open to read, by its id. (The window's Esc stands aside while
 *  one is: app.tsx, escOwners.) */
const [reading, setReading] = createSignal<string | null>(null)
export { reading as takeBeingRead }

export function TakesRow() {
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = state.takes
      if (!t || reading() || e.metaKey || e.ctrlKey || e.altKey) return
      const el = document.activeElement as HTMLElement | null
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
      // (Esc, back to the site, is in app.tsx's escOwners, with the board's.)
      const n = takeNumber(e, t.takes.length)
      if (n === undefined) return
      act("showTake", n)
      e.preventDefault()
    }
    window.addEventListener("keydown", onKey)
    onCleanup(() => window.removeEventListener("keydown", onKey))
  })
  // The takes end: so does reading one.
  createEffect(() => !state.takes && setReading(null))
  return (
    <Show when={state.takes}>
      {(t) => {
        const shown = () => t().takes.find((x) => x.n === t().shown)
        const read = () => t().takes.find((x) => x.id === reading())
        return (
          <div class="strip takes-row" role="group" aria-label="Takes">
            <span class="strip-text takes-ask" title={t().ask}>
              Takes of “{t().ask}”
            </span>
            <For each={t().takes}>
              {(x) => (
                <span class="takes-one">
                  <button
                    class="btn takes-take"
                    aria-pressed={t().shown === x.n}
                    disabled={x.state !== "ready" || !!t().busy}
                    title={x.error ?? x.address ?? `${x.label} by ${x.agent}`}
                    onClick={() => act("showTake", t().shown === x.n ? 0 : x.n)}
                  >
                    <kbd>{x.n}</kbd> {x.agent} · {STATE_WORD[x.state]}
                  </button>
                  <Show when={x.state === "failed" && x.error}>
                    <span class="takes-why" title={x.error}>
                      {x.error}
                    </span>
                  </Show>
                  <button class="icon-btn takes-talk" aria-label={`${x.label}'s conversation`} title={`What ${x.agent} said and did for ${x.label.toLowerCase()}`} onClick={() => setReading(x.id)}>
                    <Icon name="note" />
                  </button>
                </span>
              )}
            </For>
            <button class="btn" disabled={takePanes(t()).length < 2 || !!t().busy} title="The ready takes live, side by side" onClick={() => act("openBoard", { takes: true })}>
              Side by side
            </button>
            <button class="btn primary" disabled={!shown() || !!t().busy} title={shown() ? `Bring ${shown()!.label}'s changes into the project` : "Show a take first"} onClick={() => shown() && act("keepTake", shown()!.id)}>
              {t().busy === "keeping" ? "Keeping…" : "Keep"}
            </button>
            <button class="btn" disabled={!!t().busy} onClick={() => act("dropTakes")}>
              {t().busy === "dropping" ? "Dropping…" : "Drop all"}
            </button>
            <Show when={read()}>{(x) => <TakeTalk take={x()} onClose={() => setReading(null)} />}</Show>
          </div>
        )
      }}
    </Show>
  )
}

/** A take's conversation, to read: what its agent was sent, and what it said and did, drawn as
 *  the chat draws a turn (ReadTranscript). Read when it opens, and again when the take's state
 *  changes (it is done, or failed). Over the whole window, as the keys sheet is. */
function TakeTalk(props: { take: TakeRow; onClose: () => void }) {
  let dialog!: HTMLDialogElement
  const [items, setItems] = createSignal<ChatItem[] | undefined>()
  const [error, setError] = createSignal("")
  onMount(() => {
    setPageCovered(true)
    dialog.showModal()
  })
  onCleanup(() => {
    setPageCovered(false)
    dialog.close()
  })
  createEffect(
    on(
      () => [props.take.id, props.take.state] as const,
      ([id]) => {
        b42
          .invoke("takeTranscript", id)
          .then((list) => (setItems(list), setError("")))
          .catch((err) => setError(message(err)))
      },
    ),
  )
  return (
    <dialog class="dialog take-talk" ref={dialog} aria-labelledby="take-talk-title" onClose={props.onClose} onClick={(e) => e.target === dialog && dialog.close()}>
      <header class="dialog-head">
        <h2 id="take-talk-title">
          {props.take.label} · {props.take.agent}
        </h2>
        <button class="icon-btn" aria-label="Close" title="Close (Esc)" onClick={() => dialog.close()}>
          <Icon name="close" />
        </button>
      </header>
      <Show when={props.take.state === "failed" && props.take.error}>
        <p class="take-talk-why" role="note">
          <Icon name="alert" />
          <span>{props.take.error}</span>
        </p>
      </Show>
      <Show when={props.take.state === "making"}>
        <p class="take-talk-aside">Still being made: what it has said so far.</p>
      </Show>
      <Show when={error()}>
        <p class="take-talk-why" role="alert">
          <Icon name="alert" />
          <span>Can't read the conversation: {error()}</span>
        </p>
      </Show>
      <Show when={items()} fallback={<Show when={!error()}><p class="take-talk-aside">Reading…</p></Show>}>
        {(list) => (
          <Show when={list().length} fallback={<p class="take-talk-aside">Nothing yet: its agent had not started.</p>}>
            <div class="take-talk-body thin-scroll">
              <ReadTranscript items={list()} />
            </div>
          </Show>
        )}
      </Show>
    </dialog>
  )
}
