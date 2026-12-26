import { For, Show, createMemo, createSignal, createEffect, onCleanup, onMount } from "solid-js"
import type { CanvasView } from "../../../overlay/protocol-canvas"
import { Icon } from "./icons"
import { act, b42, dockViews, message, setNotice, recall, remember, state } from "./store"

export const [zedButton, setZedButton] = createSignal(recall("zed.button") === "1")
export function toggleZedButton() {
  remember("zed.button", setZedButton(!zedButton()) ? "1" : "0")
}

type Source = NonNullable<CanvasView["sources"]>[number]
const [picker, setPicker] = createSignal<{ sources: Source[]; query: string }>()
export const choosingSource = () => !!picker()

export function openSelectionInZed(choose = false) {
  if (picker() || document.querySelector("dialog[open]")) return
  const view = state.review.mode === "edit" && !state.board ? dockViews.canvas as CanvasView | undefined : undefined
  const sel = view?.sel
  if (!sel) return act("openInZed")
  const sources = view.sources ?? []
  const query = sel.words || (sel.label !== sel.tag ? sel.label : "")
  if (!choose && sources.length) {
    const id = sel.id
    const hints = sources.map(({ file, line, column }) => ({ file, line, column }))
    return void b42.invoke("openInZed", { sources: hints }).then((opened) => {
      if (!opened && (dockViews.canvas as CanvasView | undefined)?.sel?.id === id && !picker() && !document.querySelector("dialog[open]"))
        setPicker({ sources: [], query })
    }).catch((err) => setNotice(message(err)))
  }
  setPicker({ sources, query: sources.length ? "" : query })
}

export function ZedPicker() {
  const initial = picker()!
  const [query, setQuery] = createSignal(initial.query)
  const [files, setFiles] = createSignal<Array<{ file: string; line?: number }>>([])
  const [error, setError] = createSignal("")
  const [looking, setLooking] = createSignal(false)
  const [at, setAt] = createSignal(0)
  const [busy, setBusy] = createSignal(false)
  let dialog!: HTMLDialogElement
  let input!: HTMLInputElement
  let list!: HTMLUListElement
  onMount(() => {
    dialog.showModal()
    input.select()
  })
  onCleanup(() => dialog.close())
  createEffect(() => {
    const q = query().trim()
    setFiles([])
    setAt(0)
    setError("")
    if (!q && initial.sources.length) return void setLooking(false)
    let current = true
    setLooking(true)
    const timer = setTimeout(() => {
      b42.invoke("zedFiles", q).then(
        (found) => current && setFiles(found),
        (err) => current && setError(message(err)),
      ).finally(() => current && setLooking(false))
    }, 100)
    onCleanup(() => { current = false; clearTimeout(timer) })
  })
  const rows = createMemo((): Source[] => {
    const q = query().trim().toLowerCase()
    const sources = initial.sources.filter((s) => !q || s.label.toLowerCase().includes(q) || s.file.toLowerCase().includes(q))
    return [...sources, ...files().filter((hit) => !sources.some((s) => s.file === hit.file && s.line === hit.line))
      .map((hit) => ({ label: hit.file.split("/").pop()!, ...hit }))]
  })
  async function open(row?: Source) {
    if (!row || busy()) return
    setBusy(true)
    try {
      await b42.invoke("openInZed", { file: row.file, line: row.line, column: row.column })
      dialog.close()
    } catch (err) {
      setError(message(err))
      setBusy(false)
    }
  }
  return (
    <dialog class="dialog switcher" ref={dialog} aria-label="Open in Zed" onClose={() => setPicker(undefined)}
      onClick={(e) => e.target === dialog && dialog.close()}
      onKeyDown={(e) => {
        if (e.isComposing) return
        const n = rows().length
        if (e.key === "Enter") void open(rows()[at()])
        else if (n && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
          setAt((at() + (e.key === "ArrowDown" ? 1 : -1) + n) % n)
          list.children[at()]?.scrollIntoView({ block: "nearest" })
        } else return
        e.preventDefault()
      }}>
      <div class="switcher-search">
        <Icon name="search" />
        <input ref={input} autofocus spellcheck={false} aria-label="Search project files" placeholder="Open in Zed · Find a file or exact text…"
          value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
      </div>
      <Show when={error()}><p class="form-error">{error()}</p></Show>
      <ul class="rows switcher-rows" ref={list}>
        <For each={rows()}>{(row, i) => (
          <li>
            <button class="row" classList={{ on: i() === at() }} disabled={busy()} onPointerMove={() => setAt(i())} onClick={() => open(row)}>
              <Icon name="zed" />
              <span class="row-main">{row.label}</span>
              <bdi class="row-sub" title={row.file}>{row.file}{row.line ? `:${row.line}` : ""}</bdi>
            </button>
          </li>
        )}</For>
      </ul>
      <Show when={looking()}>
        <p class="quiet">
          <Icon name="spinner" /> Looking…
        </p>
      </Show>
      <Show when={!rows().length && !error() && !looking()}><p class="quiet">No matching source. Try a file name or at least four characters of exact text.</p></Show>
    </dialog>
  )
}
