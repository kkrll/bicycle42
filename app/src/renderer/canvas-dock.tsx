// Edit mode's inspector, drawn by the window: the page's tree, the selection's classes, its
// Element styles, the batch's Global stylesheet and the selection's computed values, beside a
// phone's page or under a desktop's (dock.tsx). What it shows is the overlay's view
// (dockViews.canvas: CanvasView in overlay/protocol-canvas.ts); what is done in it goes to the
// overlay as an act (CanvasAct), which does it to the page (overlay/src/canvas/host.js). The page
// has no inspector of its own. Nothing of the page's is kept here.
//
// Typing never waits for the page: a field being typed in holds its own text and sends it whole
// with every key; the view answers with the marks, the error line and the computed values, and
// the field takes the view's text once it is left (or at once after an undo: `force`). The
// suggestions are worked out here, from the overlay's pure suggestion code and this window's own
// CSS.supports (the same Chromium as the page's), with the page's variables from the view; only
// showing a value on the page while the arrows go through the list is an act. A scrub, and ↑/↓ on
// a number, show the new value here at once and send it; the page follows within its next frame.
//
// The page view paints over everything in its box, so nothing here may reach over it: the
// suggestion list opens inside the inspector's own box, under or above the caret, and so does the
// keys list.
//
// The footer is the batch's bar (the page has none): how many edits, undo, redo, Reset, the
// note's words, Send and what happened to the note sent last (the view's `batch`). The count
// opens the list of the unsent edits, each removable on its own. The note's words are the
// overlay's too, sent with every key, as Motion's are: they go with the batch and come back with
// a refused one. Send is a "send" act, which main lets through to the page (admitNote).
//
// The header names what is selected (its component, or tag#id.class), never what it says. The
// tree and the styles share the body by a handle between them, kept (canvas.tree.h above the
// styles, canvas.tree.w beside them).
import { For, Index, Show, batch, createEffect, createMemo, createSelector, createSignal, on, onCleanup, onMount, type JSX } from "solid-js"
import { createStore } from "solid-js/store"
import type { CanvasAct, CanvasComputed, CanvasEdit, CanvasText, CanvasView } from "../../../overlay/protocol-canvas"
import { editKeys } from "../../../overlay/src/canvas/help.js"
import { CSS_PROPS } from "../../../overlay/src/canvas/css-data.js"
import { numberAt, step as stepNumber, stepSize } from "../../../overlay/src/canvas/number.js"
import {
  caretContext,
  isNumber,
  matches,
  propNames,
  scaleOf,
  step as stepKeyword,
  valueContext,
  valuesAt,
  valuesOf,
  varToken,
  wants,
  WIDE,
  withVars,
} from "../../../overlay/src/canvas/suggest-model.js"
import { Icon, Kbd } from "./icons"
import { NOTE_OPTIONAL, composerUp, dockAct, dockViews, keys, mac, nextNoteNumber, offerPending, recall, remember, setNotice, state } from "./store"
import { openSelectionInZed } from "./zed"
import "./canvas-dock.css"

/** A tree row's height, px. The overlay is told how many rows show; it sends those and a screenful around. */
const ROW = 22
/** Rows of the suggestion list in view (PageUp/PageDown move this far). */
const LIST_ROWS = 8
/** A suggestion's height and the list's own padding, px (canvas-dock.css): where a row is, without asking it. */
const SG_ROW = 22
const SG_PAD = 4
/** Rows drawn above and below those in view, so a scroll shows rows at once. */
const SG_OVER = 4

/** How long a note just sent stays empty here before the view's words are shown again (ms): a
 *  refused one brings its words back. */
const HOLD_MS = 600
/** The tree's least share of the body, and the styles' (px): a few rows, a field and its label. */
const TREE_MIN = { h: 66, w: 160 }
const SIDE_MIN = { h: 120, w: 220 }
/** A step of the handle's arrows, px. */
const GRIP_STEP = 16

/** The few icons only the inspector's footer uses, on the 24 grid of icons.tsx. */
const FPATHS = {
  undo: "M9 5.25 4.5 9.75l4.5 4.5M4.5 9.75h9.375a4.875 4.875 0 0 1 0 9.75H10.5",
  redo: "M15 5.25l4.5 4.5-4.5 4.5M19.5 9.75h-9.375a4.875 4.875 0 0 0 0 9.75H13.5",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.4 9.2a2.7 2.7 0 0 1 5.25.9c0 1.8-2.65 2.25-2.65 4.05M12 17.25v.01",
} as const
function FIcon(props: { name: keyof typeof FPATHS }) {
  return (
    <svg class="icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={FPATHS[props.name]} />
    </svg>
  )
}

const send = (act: CanvasAct) => dockAct({ panel: "canvas", act })
const supports = (prop: string, value: string) => {
  try {
    return CSS.supports(prop, value.replace(/!\s*important\s*$/i, "").trim())
  } catch {
    return false
  }
}
const clean = (s: string) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "") // tabs and line breaks stay
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim()
const modKey = (e: KeyboardEvent | MouseEvent) => (mac() ? e.metaKey : e.ctrlKey)

// What the browser takes is asked once: the property names, a property's keywords, which
// keywords are colours (for their swatch).
const ASKED = { names: [] as string[], values: new Map<string, string[]>(), colours: new Map<string, boolean>() }
const propertyNames = () => (ASKED.names.length ? ASKED.names : (ASKED.names = propNames(CSS_PROPS).filter((n: string) => supports(n, "initial"))))
function valuesFor(prop: string): string[] {
  let v = ASKED.values.get(prop)
  if (!v) ASKED.values.set(prop, (v = valuesOf(prop, CSS_PROPS, supports) as string[]))
  return v
}
function isColour(kw: string): boolean {
  let c = ASKED.colours.get(kw)
  if (c === undefined) ASKED.colours.set(kw, (c = kw !== "currentcolor" && !WIDE.includes(kw) && supports("color", kw)))
  return c
}

type TextKind = "classes" | "css" | "sheet"
type Ctx = ReturnType<typeof caretContext>
/** The open suggestion list: which field, what it offers, and what an item replaces. */
type List = {
  field: HTMLInputElement | HTMLTextAreaElement
  /** A computed row's property, when the field is one. */
  row: string
  kind: "name" | "value"
  prop: string
  items: string[]
  on: number
  s: number
  e: number
  colon: boolean
  vars: Map<string, string>
  /** An item is being shown on the page; what was typed there, the caret, and (a computed row)
   *  the element's styles and the row's value before it. */
  live: boolean
  typed: string
  caret: number
  css: string
  was: string
  at: { x: number; y: number; up: boolean; max: number }
}

export function CanvasDock() {
  const view = () => dockViews.canvas as CanvasView | undefined
  const sel = () => view()?.sel ?? null
  // Which row of the tree is the selection's and which is under the pointer on the page are asked
  // through selectors: a new one is the row left and the row come to worked out again, not every
  // row drawn (the pointer crossing the page says a new one many times a second).
  const isSel = createSelector(() => sel()?.id ?? 0)
  const selected = (id: number) => isSel(id) || !!view()?.range?.includes(id)
  const isHov = createSelector(() => view()?.hover ?? 0)
  const global = () => view()?.global ?? true

  // ── fields: the text being typed is ours until the view has it ──────────────────────────────
  // `local` is a field's text while it is typed in, and after it is left until the view says the
  // same (or a second passed: the page may have made something else of it). `editing`: focused.
  const [local, setLocal] = createStore<Record<TextKind, string | null>>({ classes: null, css: null, sheet: null })
  const [editing, setEditing] = createStore<Record<TextKind, boolean>>({ classes: false, css: false, sheet: false })
  const viewText = (k: TextKind) => (k === "classes" ? view()?.classes.text : view()?.[k].text) ?? ""
  const shown = (k: TextKind) => local[k] ?? viewText(k)
  const settle: Record<TextKind, number> = { classes: 0, css: 0, sheet: 0 }
  /** The value last sent live (a step, a value shown from the list): the page has it already. */
  let liveSent: { id: number; prop: string; value: string } | null = null
  createEffect(() => {
    for (const k of ["classes", "css", "sheet"] as const) if (!editing[k] && local[k] !== null && local[k] === viewText(k)) setLocal(k, null)
  })
  // Undo, redo, a value set, a drag on the page: the batch's text wins, typed or not.
  // (A value just written from the computed list is shown as written until the view has it.)
  createEffect(on(() => view()?.force, () => batch(() => {
    liveSent = null
    setLocal({ classes: null, css: null, sheet: null })
    setVal((v) => (v?.until ? v : null))
  }), { defer: true }))

  const els: { classes?: HTMLInputElement; css?: HTMLTextAreaElement; sheet?: HTMLTextAreaElement } = {}
  /** The field's text as the page should have it now (from typing, or text put in by a key). */
  function typed(k: TextKind, hold = false) {
    const f = els[k]
    if (!f) return
    const v = clean(f.value)
    if (v !== f.value) {
      const at = (f.selectionStart ?? v.length) - (f.value.length - v.length)
      f.value = v
      f.setSelectionRange(at, at)
    }
    setLocal(k, v)
    if (k !== "sheet" && !sel()) return
    send({ type: "text", field: k, text: v, ...(k === "sheet" ? {} : { id: sel()!.id }), ...(hold ? { hold: true } : {}) })
  }
  const focusField = (k: TextKind) => setEditing(k, true)
  function leaveField(k: TextKind) {
    setEditing(k, false)
    closeList()
    if (local[k] === null) return
    send({ type: "commit" }) // the typing's step closes now, as when the overlay's own field is left
    clearTimeout(settle[k])
    settle[k] = window.setTimeout(() => !editing[k] && setLocal(k, null), 1000)
  }

  // ── computed values ──────────────────────────────────────────────────────────────────────────
  // The one being typed in (or stepped, or scrubbed), with its text; and those the browser refused,
  // marked until the selection changes or they are edited.
  const [val, setVal] = createSignal<{ prop: string; text: string; until?: number } | null>(null)
  const [bad, setBad] = createStore<Record<string, string>>({})
  createEffect(on(() => sel()?.id, () => batch(() => {
    liveSent = null
    setVal(null)
    setBad(Object.fromEntries(Object.keys(bad).map((k) => [k, undefined as unknown as string])))
  }), { defer: true }))
  /** Shown as written for a moment, until the view has the page's value for it. */
  const written = (prop: string, text: string) => {
    const until = Date.now() + 600
    setVal({ prop, text, until })
    setTimeout(() => setVal((v) => (v?.until === until ? null : v)), 650)
  }
  // (Asked through a selector, as the list's row is below: a value scrubbed or stepped is its
  // own row's to draw again, not all the rows'.)
  const isVal = createSelector(() => val()?.prop ?? "")
  const valueShown = (row: CanvasComputed) => {
    const v = isVal(row.prop) ? val() : null
    if (v && v.prop === row.prop && (!v.until || Date.now() < v.until)) return v.text
    return bad[row.prop] ?? row.value
  }
  /** `prop: value` into Element styles, an undo step; refused values are marked, not sent. */
  function setValue(row: CanvasComputed, text: string): boolean {
    const v = oneLine(clean(text))
    if (!v || v === row.value || !sel()) {
      setBad(row.prop, undefined as unknown as string)
      setVal(null)
      return false
    }
    if (!supports(row.prop, v)) {
      setBad(row.prop, v)
      setVal(null)
      return false
    }
    setBad(row.prop, undefined as unknown as string)
    send({ type: "value", id: sel()!.id, prop: row.prop, value: v })
    written(row.prop, v)
    return true
  }
  /** A step of ↑/↓ or of a scrub: live, as typing is. */
  function liveValue(row: CanvasComputed, text: string, hold = false) {
    setVal({ prop: row.prop, text })
    const v = oneLine(clean(text))
    if (!sel() || !v) return
    // A step to something the property does not take (a width under zero): marked as a typed
    // one is, and not sent. The next step that is taken clears the mark.
    if (!supports(row.prop, v)) return void setBad(row.prop, v)
    if (bad[row.prop] !== undefined) setBad(row.prop, undefined as unknown as string)
    send({ type: "value", id: sel()!.id, prop: row.prop, value: v, live: true, ...(hold ? { hold: true } : {}) })
    liveSent = { id: sel()!.id, prop: row.prop, value: v }
  }
  /** A computed row's field left with a value typed or stepped in it: written, unless it is the one
   *  just sent live, whose step then closes. (Not sent again: a value set makes the overlay put the
   *  batch's text into every field, and the view, still behind, would say the page has the old
   *  value. What the next field was given meanwhile, typing in Element styles, would be lost.) */
  function leaveValue(row: CanvasComputed, text: string) {
    const v = oneLine(clean(text)), s = liveSent
    if (s && s.id === sel()?.id && s.prop === row.prop && s.value === v) {
      liveSent = null
      send({ type: "commit" })
      return void written(row.prop, v)
    }
    setValue(row, text)
  }
  const rowOf = (prop: string) => view()?.computed.find((r) => r.prop === prop)

  // ── scrubbing: a drag on a computed row's name ──────────────────────────────────────────────
  // One unit a pixel (shift ten, alt a tenth); under three pixels it is a click, which copies the
  // value into Element styles. The whole drag is one undo step; Esc puts the value back.
  let scrub: { prop: string; id: number; x: number; last: number; acc: number; on: boolean; text: string; token: ReturnType<typeof numberAt> } | null = null
  let scrubbed = false
  function scrubDown(e: PointerEvent, row: CanvasComputed) {
    scrubbed = false
    if (e.button !== 0 || !sel()) return
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    scrub = { prop: row.prop, id: e.pointerId, x: e.clientX, last: e.clientX, acc: 0, on: false, text: "", token: null }
  }
  function scrubMove(e: PointerEvent) {
    const d = scrub
    if (!d || e.pointerId !== d.id) return
    const row = rowOf(d.prop)
    if (!row) return
    if (!d.on) {
      if (Math.abs(e.clientX - d.x) < 3) return
      d.text = valueShown(row)
      d.token = numberAt(d.text, 0, { first: true })
      if (!d.token) return void scrubEnd(e) // no number: the click copies the line
      send({ type: "commit" }) // what was typed before is a step of its own
      d.on = true
      ;(e.currentTarget as HTMLElement).classList.add("scrubbing")
    }
    d.acc += (e.clientX - d.last) * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1)
    d.last = e.clientX
    liveValue(row, d.text.slice(0, d.token!.start) + stepNumber(d.token, d.acc) + d.text.slice(d.token!.end), true)
  }
  function scrubEnd(e: PointerEvent) {
    const d = scrub
    if (!d || e.pointerId !== d.id) return
    scrub = null
    const btn = e.currentTarget as HTMLElement
    btn.classList.remove("scrubbing")
    if (btn.hasPointerCapture(d.id)) btn.releasePointerCapture(d.id)
    scrubbed = d.on
    if (!d.on) return
    send({ type: "commit" })
    const v = val()
    if (v) written(v.prop, v.text)
  }
  /** Esc during a scrub: the value from before it. */
  function cancelScrub(): boolean {
    const d = scrub
    if (!d || !d.on) return false
    scrub = null
    scrubbed = true
    document.querySelector(".cd-cp.scrubbing")?.classList.remove("scrubbing")
    send({ type: "revert" })
    setVal(null)
    return true
  }

  // ── suggestions ─────────────────────────────────────────────────────────────────────────────
  const [list, setList] = createSignal<List | null>(null)
  let rootEl!: HTMLDivElement
  let listEl: HTMLDivElement | undefined
  // The list can be every property the browser takes (some 560) or a design system's variables,
  // and eight show: only the rows in view are drawn, and a few around them. The rest is room
  // (the list is as tall as all of them, so it scrolls as it did), and a row's place is its
  // number times its height. What a row says is read from the parts of the list that stay as
  // they are while the arrows move through it (`list` itself is another object with every
  // step), and which row is highlighted is asked through a selector: an arrow key redraws the
  // row left and the row come to, not every row.
  const NONE: string[] = []
  const sugItems = createMemo(() => list()?.items ?? NONE)
  const sugVars = createMemo(() => list()?.vars)
  const sugKind = createMemo(() => list()?.kind)
  const sugMax = createMemo(() => list()?.at.max ?? 0)
  const sugOn = createSelector(() => list()?.on ?? -1)
  const sugRow = createSelector(() => list()?.row ?? "")
  const [sugTop, setSugTop] = createSignal(0)
  /** The rows drawn, by their numbers: the same list while the same rows are. */
  const sugRows = createMemo<number[]>((was) => {
    const n = sugItems().length
    const first = Math.max(0, Math.floor((sugTop() - SG_PAD) / SG_ROW))
    const a = Math.min(n, Math.max(0, first - SG_OVER)), b = Math.min(n, first + Math.ceil(sugMax() / SG_ROW) + 1 + SG_OVER)
    if (was.length === b - a && (a === b || was[0] === a)) return was
    return Array.from({ length: b - a }, (_, i) => a + i)
  }, [])
  const sugValue = (it: string) => {
    const v = sugVars()?.get(it)
    return v === undefined ? undefined : v.length > 40 ? `${v.slice(0, 39)}…` : v
  }
  const sugSwatch = (it: string) => (sugKind() === "value" && isColour(sugVars()?.get(it) ?? it) ? (sugVars()?.get(it) ?? it) : undefined)
  // The list is as wide as its widest row, drawn or not: the font is one width a letter, so the
  // widest of each shape (a swatch or none, a value or none) is the one with the most letters,
  // and those few are drawn with no height, for their width alone.
  const sugWidest = createMemo(() => {
    const most = new Map<string, { it: string; n: number }>()
    for (const it of sugItems()) {
      const v = sugValue(it)
      const shape = `${sugSwatch(it) === undefined ? "" : "s"}${v === undefined ? "" : "v"}`
      const n = it.length + (v?.length ?? 0)
      const m = most.get(shape)
      if (!m || n > m.n) most.set(shape, { it, n })
    }
    return [...most.values()].map((m) => m.it)
  })
  const isArea = (f: Element | null): f is HTMLTextAreaElement => f === els.css || f === els.sheet
  const rowProp = (f: Element | null) => (f instanceof HTMLInputElement && f.dataset.prop) || ""

  function contextOf(f: HTMLInputElement | HTMLTextAreaElement): Ctx {
    const p = rowProp(f)
    if (p) return valueContext(p, f.value, f.selectionEnd ?? f.value.length)
    if (f.selectionStart !== f.selectionEnd) return { kind: "none" }
    return caretContext(f.value, f.selectionStart ?? 0, f === els.sheet)
  }
  function varsFor(prop: string): Map<string, string> {
    const out = new Map<string, string>()
    for (const t of view()?.tokens ?? []) if (supports(prop, t.value)) out.set(`var(${t.name})`, t.value)
    return out
  }

  const palette = createMemo(() => (view()?.tokens ?? []).filter((t) => isColour(t.value)))

  function showPalette(field: HTMLInputElement) {
    closeList()
    field.focus({ preventScroll: true })
    field.setSelectionRange(0, field.value.length)
    const vars = new Map(palette().map((t) => [`var(${t.name})`, t.value]))
    openList(field, { kind: "value", prop: rowProp(field), s: 0, e: field.value.length }, [...vars.keys()], vars)
  }

  /** Open the list for what is at the caret, or change it; close it when there is nothing to offer. */
  function showList(f: HTMLInputElement | HTMLTextAreaElement, asked: boolean) {
    const ctx = contextOf(f)
    if (!wants(ctx, asked)) return closeList()
    let all: string[]
    let vars = new Map<string, string>()
    if (ctx.kind === "name") all = propertyNames()
    else {
      vars = varsFor(ctx.prop!)
      const names = [...vars.keys()]
      all = ctx.inVar || ctx.word!.startsWith("--") ? names : (withVars(valuesAt(valuesFor(ctx.prop!), f.value, ctx), names) as string[])
    }
    const items = matches(all, ctx.word!) as string[]
    if (!items.length || (!asked && items.length === 1 && items[0] === ctx.word)) return closeList()
    openList(f, ctx, items, vars)
  }

  function openList(f: HTMLInputElement | HTMLTextAreaElement, ctx: Ctx, items: string[], vars: Map<string, string>) {
    const was = list()
    if (was && was.field !== f) closeList()
    batch(() => {
      setList({
        field: f, row: rowProp(f), kind: ctx.kind as "name" | "value", prop: ctx.prop ?? "", items, on: 0, s: ctx.s!, e: ctx.e!, colon: !!ctx.colon, vars,
        live: false, typed: "", caret: 0, css: "", was: "", at: placeOf(f, ctx.s!),
      })
      setSugTop(0)
    })
    if (listEl) listEl.scrollTop = 0
  }

  /** Where the list goes: under the caret (a text box: where the token starts) or the field, inside
   *  the inspector's box; above it when there is less room below. */
  function placeOf(f: HTMLInputElement | HTMLTextAreaElement, s: number): List["at"] {
    const box = rootEl.getBoundingClientRect()
    const fr = f.getBoundingClientRect()
    const swatch = f.previousElementSibling
    const anchor = swatch?.classList.contains("cd-palette") ? swatch.getBoundingClientRect() : fr
    let left = anchor.left, top = fr.top, bottom = fr.bottom
    const at = isArea(f) ? caretRect(f, s) : null
    if (at) {
      left = at.left
      top = Math.min(Math.max(at.top, fr.top), fr.bottom)
      bottom = Math.min(Math.max(at.bottom, fr.top), fr.bottom)
    }
    const below = box.bottom - bottom - 6, above = top - box.top - 6
    const up = below < 120 && above > below
    return {
      x: Math.max(4, Math.min(left - box.left - (at ? 9 : 5), box.width - 220)),
      y: up ? box.bottom - top + 3 : bottom - box.top + 3,
      up,
      max: Math.max(48, Math.min(LIST_ROWS * 22 + 8, up ? above : below)),
    }
  }
  // Focusing a value can scroll the computed column after the click. Keep the
  // list next to that row as the column scrolls or the inspector changes size.
  const listField = createMemo(() => list()?.field)
  createEffect(() => {
    const field = listField()
    if (!field || !rowProp(field)) return
    const column = field.closest(".cd-comp")
    if (!column) return
    const reposition = () => {
      const current = list()
      if (current?.field !== field) return
      const rect = field.getBoundingClientRect()
      const bounds = column.getBoundingClientRect()
      if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) return closeList()
      const at = placeOf(field, current.s)
      if (at.x !== current.at.x || at.y !== current.at.y || at.max !== current.at.max || at.up !== current.at.up)
        setList({ ...current, at })
    }
    const observer = new ResizeObserver(reposition)
    observer.observe(column)
    observer.observe(rootEl)
    column.addEventListener("scroll", reposition)
    onCleanup(() => {
      observer.disconnect()
      column.removeEventListener("scroll", reposition)
    })
  })

  /** Where the letter at `offset` of a text box is, from the layer under it that mirrors its text. */
  function caretRect(area: HTMLTextAreaElement, offset: number): DOMRect | null {
    const layer = area.previousElementSibling
    if (!layer || layer.textContent !== `${area.value}\n`) return null
    const walk = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT)
    let left = offset
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const len = n.nodeValue!.length
      if (left < len) {
        const r = document.createRange()
        r.setStart(n, left)
        r.setEnd(n, left + 1)
        const rect = r.getClientRects()[0] ?? r.getBoundingClientRect()
        return rect.height || rect.width ? rect : null
      }
      left -= len
    }
    return null
  }

  function closeList() {
    const l = list()
    if (!l) return
    setList(null)
    if (l.live) send({ type: "commit" }) // what was shown stays: one step
  }

  /** Text in place of a field's token, the caret after it, and the page told as typing tells it. */
  function put(f: HTMLInputElement | HTMLTextAreaElement, s: number, e: number, text: string, hold: boolean) {
    f.setRangeText(text, s, e, "end")
    const p = rowProp(f)
    if (p) {
      const row = rowOf(p)
      if (row) liveValue(row, f.value, hold)
    } else typed(f === els.sheet ? "sheet" : "css", hold)
  }

  function highlight(i: number) {
    const l = list()
    if (!l) return
    const n = l.items.length
    const to = ((i % n) + n) % n
    setList({ ...l, on: to })
    if (listEl) {
      // The row into view (it may not be drawn yet: where it is, is its number).
      const top = SG_PAD + to * SG_ROW
      if (top < listEl.scrollTop + 4) listEl.scrollTop = top - 4
      else if (top + SG_ROW > listEl.scrollTop + listEl.clientHeight - 4) listEl.scrollTop = top + SG_ROW - listEl.clientHeight + 4
      setSugTop(listEl.scrollTop) // (drawn now, not when the scroll is told)
    }
    if (l.kind === "value") preview(l.items[to]!)
  }

  /** Show the highlighted value on the page in place of what was typed. Not an undo step until the list closes. */
  function preview(v: string) {
    const l = list()!
    const f = l.field
    const first = !l.live
    const next = { ...l, live: true }
    if (first) {
      next.typed = f.value.slice(l.s, l.e)
      next.caret = f.selectionEnd ?? 0
      next.css = view()?.css.text ?? ""
      next.was = l.row ? (rowOf(l.row)?.value ?? "") : ""
    }
    if (l.row) {
      f.setRangeText(v, l.s, l.e, "end")
      setVal({ prop: l.row, text: f.value })
      // A row's own value, come to on the way through the list, is not a change: nothing is declared for it.
      if (oneLine(f.value) === next.was) send({ type: "text", field: "css", id: sel()?.id ?? 0, text: next.css, hold: true })
      else liveValue(rowOf(l.row)!, f.value, true)
    } else put(f, l.s, l.e, v, true)
    next.e = l.s + v.length
    setList(next)
  }

  /** Escape: what was typed is back, in the field and on the page. */
  function revertList() {
    const l = list()
    if (!l || !l.live) return
    setList({ ...l, live: false })
    const f = l.field
    f.setRangeText(l.typed, l.s, l.e, "end")
    f.setSelectionRange(l.caret, l.caret)
    if (l.row) {
      setVal({ prop: l.row, text: f.value })
      send({ type: "text", field: "css", id: sel()?.id ?? 0, text: l.css })
    } else typed(f === els.sheet ? "sheet" : "css")
  }

  function accept(i: number) {
    const l = list()
    const item = l?.items[i]
    if (!l || item === undefined) return
    const f = l.field
    if (l.kind === "name") {
      setList(null)
      f.setRangeText(l.colon ? item : `${item}: `, l.s, l.e, "end")
      typed(f === els.sheet ? "sheet" : "css")
      if (!l.colon) showList(f, true) // its values, at once
      return
    }
    setList(null)
    f.setRangeText(item, l.s, l.e, "end")
    if (l.row) {
      const row = rowOf(l.row)
      if (row) setValue({ ...row, value: l.live ? l.was : row.value }, f.value)
      send({ type: "commit" })
    } else {
      typed(f === els.sheet ? "sheet" : "css")
      send({ type: "commit" })
    }
  }

  /** ↑/↓ with the list closed on a keyword (or a `var(--name)`): the next one, live. In a text box
   *  only one that is selected; in a computed row the one at the caret. */
  function cycle(f: HTMLInputElement | HTMLTextAreaElement, dir: 1 | -1): boolean {
    const area = isArea(f)
    const [a, b] = area ? picked(f) : [f.selectionEnd ?? f.value.length, f.selectionEnd ?? f.value.length]
    if (!area || a !== b) {
      const v = varToken(f.value, a, b)
      if (v) return walkScale(f, { s: v.s, e: v.e, name: v.name ?? "" }, -dir as 1 | -1, area) // (↑ is up the scale, as for a number; in a list it is back)
    }
    let ctx: Ctx
    if (area) {
      if (a === b) return false
      ctx = caretContext(f.value, b, f === els.sheet)
      if (ctx.kind !== "value" || a < ctx.s! || b > ctx.e!) return false
    } else ctx = contextOf(f)
    if (ctx.kind !== "value") return false
    const token = f.value.slice(ctx.s, ctx.e)
    if (!token || isNumber(token)) return false
    const next = stepKeyword(valuesAt(valuesFor(ctx.prop!), f.value, ctx), token, dir) as string | null
    if (!next) return false
    if (area) {
      f.setRangeText(next, ctx.s!, ctx.e!, "select")
      typed(f === els.sheet ? "sheet" : "css")
    } else put(f, ctx.s!, ctx.e!, next, false)
    return true
  }
  function walkScale(f: HTMLInputElement | HTMLTextAreaElement, v: { s: number; e: number; name: string }, dir: 1 | -1, area: boolean): boolean {
    const p = rowProp(f)
    const ctx = p ? caretContext(`${p}:${f.value}`, p.length + 1 + v.s, false) : caretContext(f.value, v.s, f === els.sheet)
    if (ctx.kind !== "value") return true
    const tokens = view()?.tokens ?? []
    const sizes = new Map(tokens.map((t) => [t.value, t.size ?? NaN]))
    const scale = scaleOf(tokens, v.name, (value: string) => supports(ctx.prop!, value), (value: string) => sizes.get(value) ?? NaN) as string[]
    const next = scale[scale.indexOf(v.name) + dir]
    if (!next) return true
    const text = `var(${next})`
    if (area) {
      f.setRangeText(text, v.s, v.e, "select")
      typed(f === els.sheet ? "sheet" : "css")
    } else {
      put(f, v.s, v.e, text, false)
      f.setSelectionRange(v.s, v.s + text.length)
    }
    return true
  }
  /** What is selected in a text box, less the spaces around it. */
  function picked(area: HTMLTextAreaElement): [number, number] {
    const text = area.value
    let a = area.selectionStart, b = area.selectionEnd
    while (a < b && /\s/.test(text[a]!)) a++
    while (b > a && /\s/.test(text[b - 1]!)) b--
    return [a, b]
  }
  /** ↑/↓ on a number: it moves by `delta`, its unit kept (in a text box only a selected one). */
  function stepField(f: HTMLInputElement | HTMLTextAreaElement, delta: number): boolean {
    const area = isArea(f)
    const text = f.value
    const [a, b] = area ? picked(f) : [f.selectionStart ?? 0, f.selectionEnd ?? 0]
    if (area && a === b) return false
    const t = numberAt(text, a, { to: b, context: f === els.sheet ? "sheet" : area ? "css" : "value", first: !area })
    if (!t) return false
    const next = stepNumber(t, delta)
    if (area) {
      f.setRangeText(next, t.start, t.end, "select")
      typed(f === els.sheet ? "sheet" : "css")
    } else {
      const row = rowOf(rowProp(f))
      if (row) liveValue(row, text.slice(0, t.start) + next + text.slice(t.end))
      f.value = text.slice(0, t.start) + next + text.slice(t.end)
      f.setSelectionRange(t.start, t.start + next.length)
    }
    return true
  }

  /** A key in a field that the list has the first say on. True when it was taken. */
  function listKey(e: KeyboardEvent, f: HTMLInputElement | HTMLTextAreaElement): boolean {
    if (e.isComposing) return false
    const k = e.key, plain = !e.ctrlKey && !e.metaKey && !e.altKey
    const arrow = k === "ArrowDown" ? 1 : k === "ArrowUp" ? -1 : 0
    const l = list()
    if (l && l.field !== f) closeList()
    if (l && l.field === f) {
      if (arrow && plain && !e.shiftKey) {
        highlight(l.on + arrow)
        return true
      }
      if ((k === "PageDown" || k === "PageUp") && plain && !e.shiftKey) {
        highlight(Math.max(0, Math.min(l.items.length - 1, l.on + (k === "PageDown" ? LIST_ROWS : -LIST_ROWS))))
        return true
      }
      if ((k === "Enter" || k === "Tab") && plain && !e.shiftKey) {
        // Enter after a whole keyword that longer ones start with is the new line it is elsewhere.
        if (k === "Enter" && !l.row && l.kind === "value" && !l.live && l.on === 0 && f.value.slice(l.s, l.e).toLowerCase() === l.items[0]) {
          closeList()
          return false
        }
        accept(l.on)
        return true
      }
      if (k === "Escape") {
        revertList()
        closeList()
        return true
      }
      if ((!plain && !/^(Control|Meta|Alt|Shift)$/.test(k)) || /^(Enter|Tab|Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/.test(k)) closeList()
      return false
    }
    if (e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && (e.code === "Space" || k === " ")) {
      showList(f, true)
      return true
    }
    if (arrow && plain && !e.shiftKey && cycle(f, arrow as 1 | -1)) return true
    return false
  }

  /** Every key in the inspector: the fields', the tree's, and the inspector's own. */
  function onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement
    const f = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement ? t : null
    const valueRow = rowProp(f)
    const textField = f && (isArea(f) || valueRow) ? f : null
    if (textField && listKey(e, textField)) return void e.preventDefault()
    if (e.key === "Escape") {
      e.preventDefault()
      if (cancelScrub()) return
      if (valueRow && f) {
        setVal(null)
        setBad(valueRow, undefined as unknown as string)
        f.blur()
      } else if (f) f.blur()
      else if (t.closest(".cd-tree, .cd-tab, .cd-fold")) t.blur()
      else send({ type: "escape" })
      return
    }
    if (e.key === "Enter" && !e.isComposing) {
      // In a field Enter is a new line (in the class line and a value: "done"); mod+Enter sends.
      // Outside a field it is the page's Enter: into the selection, with shift out of it.
      if (modKey(e)) {
        e.preventDefault()
        if (valueRow && f) {
          const row = rowOf(valueRow)
          if (row) setValue(row, f.value)
        }
        send({ type: "send", ...(e.altKey ? { bg: true } : {}) })
      } else if (f === els.classes) {
        e.preventDefault()
        send({ type: "commit" })
      } else if (valueRow && f) {
        e.preventDefault()
        const row = rowOf(valueRow)
        if (row) leaveValue(row, f.value)
      } else if (!f && !t.closest("button")) {
        e.preventDefault()
        send({ type: "step", ...(e.shiftKey ? { out: true } : {}) })
      }
      return
    }
    if (textField && (e.key === "ArrowUp" || e.key === "ArrowDown") && !e.isComposing) {
      // ↑/↓ step a number, as in DevTools: 1; shift 10; alt 0.1; mod 100.
      const by = stepSize({ shift: e.shiftKey, alt: e.altKey, mod: modKey(e) }) * (e.key === "ArrowUp" ? 1 : -1)
      if (stepField(textField, by) || valueRow) return void e.preventDefault()
    }
    if (modKey(e) && !e.altKey && e.key.toLowerCase() === "z") {
      e.preventDefault()
      send({ type: e.shiftKey ? "redo" : "undo" })
      liveSent = null
      if (valueRow) {
        // The field shows what the page has after it, not the text just taken back.
        setVal(null)
        setBad(valueRow, undefined as unknown as string)
      }
      return
    }
    if (isArea(f) && e.key === "Tab" && !e.shiftKey && !modKey(e)) {
      e.preventDefault()
      f.setRangeText("  ", f.selectionStart, f.selectionEnd, "end")
      typed(f === els.sheet ? "sheet" : "css")
      return
    }
    if (f) return
    if (t.classList.contains("cd-tree")) {
      if (/^Arrow(Up|Down|Left|Right)$/.test(e.key)) {
        e.preventDefault()
        send({ type: "walk", key: e.key as "ArrowUp" })
      } else if ((e.key === "Delete" || e.key === "Backspace") && sel()) {
        e.preventDefault()
        send({ type: "hide" })
      } else if (modKey(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "d" && sel()) {
        e.preventDefault()
        send({ type: "duplicate" })
      } else if (modKey(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "g" && sel()) {
        e.preventDefault()
        send({ type: "wrap" })
      }
    }
  }
  function onInput(e: InputEvent) {
    const f = e.target as HTMLInputElement | HTMLTextAreaElement
    if (e.isComposing) return
    if (f === els.classes) return typed("classes")
    const p = rowProp(f)
    if (p) {
      setVal({ prop: p, text: f.value })
      setBad(p, undefined as unknown as string)
    } else if (isArea(f)) typed(f === els.sheet ? "sheet" : "css")
    else return
    // Typing opens the list; anything else that changes the text only changes a list that is open.
    const typing = e.inputType === "insertText" || e.inputType === "insertCompositionText" || e.inputType === "insertReplacementText"
    const l = list()
    if (!typing && l?.field !== f) return
    if (l?.live) setList({ ...l, live: false }) // typed over a value being shown: that is what was typed now
    showList(f, false)
  }

  // ── the tree ────────────────────────────────────────────────────────────────────────────────
  let treeEl!: HTMLDivElement
  let shownRows = { first: -1, count: 0 }
  let treeRaf = 0
  /** Tell the overlay which rows show: it sends those, and a screenful around them. */
  function reportRows(force = false) {
    treeRaf = 0
    const first = Math.floor(treeEl.scrollTop / ROW), count = Math.max(1, Math.ceil(treeEl.clientHeight / ROW) + 1)
    if (!force && first === shownRows.first && count === shownRows.count) return
    shownRows = { first, count }
    send({ type: "tree", first, count })
  }
  const onTreeScroll = () => {
    if (!treeRaf) treeRaf = requestAnimationFrame(() => reportRows())
  }
  onMount(() => {
    const ro = new ResizeObserver(onTreeScroll)
    ro.observe(treeEl)
    reportRows(true)
    // A window that has no view (it is new, and what the overlay sent went to the one before it)
    // asks for it: the overlay sends only what changed, and nothing may change for a long time.
    if (!view()) dockAct({ panel: "canvas", act: { type: "whole" } })
    onCleanup(() => {
      ro.disconnect()
      cancelAnimationFrame(treeRaf)
      send({ type: "hover", id: 0 })
    })
  })
  // A new selection out of view: its row to the middle (the overlay sent the rows for that).
  createEffect(on(() => sel()?.id, () => {
    const t = view()?.tree
    if (!t || t.sel < 0 || !treeEl) return
    const top = treeEl.scrollTop / ROW, rows = treeEl.clientHeight / ROW
    if (t.sel < top || t.sel + 1 > top + rows) treeEl.scrollTop = Math.max(0, t.sel - Math.floor(shownRows.count / 2)) * ROW
  }))
  let hoverId = 0
  const hoverRow = (id: number) => {
    if (id === hoverId) return
    hoverId = id
    send({ type: "hover", id })
  }

  // ── the inspector folded to its header (under the page only: beside a phone's it is the column) ──
  const [shut, setShut] = createSignal(recall("canvas.shut") === "1")
  const folded = () => shut() && state.page.device !== "phone"
  const fold = () => {
    setShut(!shut())
    remember("canvas.shut", shut() ? "1" : "0")
  }

  const sheetRules = () => !!view()?.sheet.text.trim()

  // ── the handle between the tree and the styles ─────────────────────────────────────────────
  // Above the styles (the column, a narrow dock) it sets the tree's height, beside them its width;
  // which is the shape the inspector's own size asks for (container queries in canvas-dock.css).
  // Unset, the tree takes its share (38% above, 44% or a third beside); CSS keeps a kept size
  // inside the body as it changes.
  let bodyEl!: HTMLDivElement
  const [stacked, setStacked] = createSignal(false)
  const [treeH, setTreeH] = createSignal<number | undefined>(Number(recall("canvas.tree.h")) || undefined)
  const [treeW, setTreeW] = createSignal<number | undefined>(Number(recall("canvas.tree.w")) || undefined)
  // Which way the body is laid out is asked of the body itself when it matters (a drag, a key,
  // a double click): the signal is for what is drawn, and is a frame behind in an inspector that
  // has just come up, where a double click then reset the width and left the height as it was.
  const stackedNow = () => (bodyEl ? getComputedStyle(bodyEl).flexDirection === "column" : stacked())
  const axis = () => (stackedNow() ? ("h" as const) : ("w" as const))
  const limits = () => {
    const a = axis(), b = bodyEl.getBoundingClientRect()
    return { min: TREE_MIN[a], max: Math.max(TREE_MIN[a], (a === "h" ? b.height : b.width) - SIDE_MIN[a]) }
  }
  const treeSize = () => {
    const r = treeEl.getBoundingClientRect()
    return Math.round(axis() === "h" ? r.height : r.width)
  }
  const [gripNow, setGripNow] = createSignal(0)
  const setTree = (px: number | undefined, keep = true) => {
    const a = axis()
    const v = px === undefined ? undefined : Math.round(Math.min(limits().max, Math.max(limits().min, px)))
    ;(a === "h" ? setTreeH : setTreeW)(v)
    if (keep) remember(a === "h" ? "canvas.tree.h" : "canvas.tree.w", v === undefined ? "" : String(v))
    requestAnimationFrame(() => treeEl && setGripNow(treeSize()))
  }
  let gripFrom: { at: number; size: number; id: number } | undefined
  const [gripping, setGripping] = createSignal(false)
  const gripDown = (e: PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    gripFrom = { at: axis() === "h" ? e.clientY : e.clientX, size: treeSize(), id: e.pointerId }
    setGripping(true)
  }
  const gripMove = (e: PointerEvent) => {
    if (!gripFrom || e.pointerId !== gripFrom.id) return
    setTree(gripFrom.size + (axis() === "h" ? e.clientY : e.clientX) - gripFrom.at, false)
  }
  const gripEnd = () => {
    if (!gripFrom) return
    gripFrom = undefined
    setGripping(false)
    setTree(treeSize())
  }
  const gripKey = (e: KeyboardEvent) => {
    const fwd = axis() === "h" ? "ArrowDown" : "ArrowRight", back = axis() === "h" ? "ArrowUp" : "ArrowLeft"
    if (e.key === fwd) setTree(treeSize() + GRIP_STEP)
    else if (e.key === back) setTree(treeSize() - GRIP_STEP)
    else if (e.key === "Home") setTree(limits().min)
    else if (e.key === "End") setTree(limits().max)
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  onMount(() => {
    setStacked(stackedNow())
    const ro = new ResizeObserver(() => {
      setStacked(stackedNow())
      setGripNow(treeSize())
    })
    ro.observe(rootEl)
    onCleanup(() => ro.disconnect())
  })

  // ── the footer: the bar's part ──────────────────────────────────────────────────────────────
  const batchV = () => view()?.batch
  const edits = () => batchV()?.edits ?? 0
  const [noteFocused, setNoteFocused] = createSignal(false)
  const [noteLocal, setNoteLocal] = createSignal<string | null>(null)
  const note = () => noteLocal() ?? batchV()?.note ?? ""
  createEffect(() => {
    const l = noteLocal()
    if (l !== null && !noteFocused() && l === (batchV()?.note ?? "")) setNoteLocal(null)
  })
  let noteEl: HTMLInputElement | undefined
  const sendBatch = (bg: boolean) => {
    const text = noteEl?.value ?? note()
    if (text !== (batchV()?.note ?? "")) send({ type: "note", text })
    send({ type: "send", ...(bg ? { bg: true } : {}) })
    // Sent, the words are gone; refused, the view brings them back.
    if (edits()) {
      setNoteLocal("")
      setTimeout(() => !noteFocused() && setNoteLocal(null), HOLD_MS)
      noteEl?.blur()
    }
  }
  // The batch is sent from the panel's message box while that is on screen, the words typed there
  // its note (store.ts, offerPending): the footer's own note and Send are for when it is not.
  offerPending({
    key: "edit",
    items: () =>
      edits()
        ? [{ id: "edits", label: `${edits()} edit${edits() === 1 ? "" : "s"}`, title: "What you changed in Edit, not sent yet. × removes every edit (undoable)", remove: () => send({ type: "reset" }) }]
        : [],
    send: (words, bg) => {
      if (words !== (batchV()?.note ?? "")) send({ type: "note", text: words })
      send({ type: "send", ...(bg ? { bg: true } : {}) })
    },
  })
  /** In place of the note: a refusal (for a moment), or the state when the note is empty. */
  const line = () => {
    const b = batchV()
    if (!b || noteFocused()) return null
    if (b.msg) return { text: b.msg, warn: true }
    if (b.status && !note().trim()) return { text: b.status, warn: false }
    return null
  }
  const sendTitle = () => {
    const n = edits()
    return n
      ? `Send ${n === 1 ? "this edit" : `these ${n} edits`} to the agent as note ${nextNoteNumber()} (${keys("enter")} in the note, ${keys("mod", "enter")} anywhere else)`
      : "Nothing to send yet"
  }

  // ── the keys list: from the "?", inside the inspector's box ──
  const [helpOpen, setHelpOpen] = createSignal(false)
  // A row dragged up or down among its siblings: a line says where it would go. The siblings are
  // read off the rows the tree has (a row's parent is the nearest one above it that is less deep).
  const [dropAt, setDropAt] = createSignal<{ y: number; x: number } | null>(null)
  let rowDrag: { id: number; y0: number; on: boolean; before: number; ok: boolean } | null = null
  let dragged = false
  function slots(id: number) {
    const t = view()?.tree
    const rows = t?.rows ?? []
    const i = rows.findIndex((r) => r.id === id)
    const self = rows[i]
    if (!t || !self) return null
    const d = self.depth
    let p = i
    while (p >= 0 && rows[p]!.depth >= d) p--
    if (p < 0 && d > 0) return null // (its parent is not among the rows here)
    // (each slot: the row index its line is above, and the sibling it is before; 0: last)
    const out: { at: number; before: number }[] = []
    let end = rows.length
    for (let j = p + 1; j < rows.length; j++) {
      const r = rows[j]!
      if (r.depth < d) {
        end = j
        break
      }
      if (r.depth === d) out.push({ at: j, before: r.id })
    }
    const next = out[out.findIndex((o) => o.before === id) + 1]?.before ?? 0
    out.push({ at: end, before: 0 })
    return { first: t.first, depth: d, out, self: id, next }
  }
  function rowDown(e: PointerEvent, id: number) {
    if (e.button !== 0 || (e.target as Element).closest(".cd-tw, .cd-teye")) return
    rowDrag = { id, y0: e.clientY, on: false, before: 0, ok: false }
    dragged = false
  }
  function rowMove(e: PointerEvent) {
    const g = rowDrag
    if (!g) return
    // The button came up somewhere the rows do not hear it (outside the tree, say): the drag is
    // over, and the bare pointer that comes back must not go on with it.
    if (!(e.buttons & 1)) {
      rowDrag = null
      dragged = false
      return void setDropAt(null)
    }
    if (!g.on) {
      if (Math.abs(e.clientY - g.y0) < 5) return
      g.on = dragged = true
      ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    }
    const s = slots(g.id)
    if (!s) return void setDropAt(null)
    const box = treeEl.getBoundingClientRect()
    const y = e.clientY - box.top + treeEl.scrollTop
    let best = s.out[0]!
    for (const o of s.out) if (Math.abs((s.first + o.at) * ROW - y) < Math.abs((s.first + best.at) * ROW - y)) best = o
    g.before = best.before
    g.ok = best.before !== s.self && best.before !== s.next // (where it is already: no move)
    setDropAt({ y: (s.first + best.at) * ROW, x: 4 + s.depth * 12 + 16 })
  }
  function rowUp() {
    const g = rowDrag
    rowDrag = null
    setDropAt(null)
    if (g?.on && g.ok) send({ type: "move", id: g.id, before: g.before })
  }
  // A row's menu (right click): what the keys do on the tree, to be found without knowing them.
  // Drawn inside the inspector, which is the window's own: over the page it would be under it.
  const [rowMenu, setRowMenu] = createSignal<{ x: number; y: number; id: number; hid: boolean; copy: boolean } | null>(null)
  let menuEl: HTMLDivElement | undefined
  function openRowMenu(e: MouseEvent, row: { id: number; hid?: true; copy?: true }) {
    e.preventDefault()
    // Opening a context menu must never commit a pending move.
    if (view()?.moving) return send({ type: "escape" })
    if (!selected(row.id)) send({ type: "select", id: row.id })
    const box = rootEl!.getBoundingClientRect()
    const W = 200, H = 218
    setRowMenu({
      x: Math.max(4, Math.min(e.clientX - box.left, box.width - W - 4)),
      y: Math.max(4, Math.min(e.clientY - box.top, box.height - H - 4)),
      id: row.id,
      hid: !!row.hid,
      copy: !!row.copy,
    })
    queueMicrotask(() => menuEl?.querySelector("button")?.focus())
  }
  // A range keeps its anchor until the command is chosen. Wait for the clicked
  // row's own source hints before opening it, even when it isn't the anchor.
  const [zedRow, setZedRow] = createSignal<number>()
  createEffect(() => {
    const id = zedRow()
    if (id === undefined) return
    if (sel()?.id === id) {
      setZedRow(undefined)
      openSelectionInZed()
      return
    }
    const timer = setTimeout(() => {
      setZedRow(undefined)
      setNotice("Couldn’t select that element. Select it again to open its source.")
    }, 3000)
    onCleanup(() => clearTimeout(timer))
  })
  function menuDo(act: CanvasAct) {
    setRowMenu(null)
    send(act)
    treeEl?.focus()
  }
  createEffect(() => {
    if (!rowMenu()) return
    const away = (e: Event) => !menuEl?.contains(e.target as Node) && setRowMenu(null)
    window.addEventListener("pointerdown", away, true)
    window.addEventListener("blur", away)
    onCleanup(() => {
      window.removeEventListener("pointerdown", away, true)
      window.removeEventListener("blur", away)
    })
  })
  let helpBtn: HTMLButtonElement | undefined
  let helpEl: HTMLDivElement | undefined
  /** Under the header, no taller than the inspector's box leaves it. (`open`: read for the
   *  list it places, so the place is worked out again when it opens.) */
  const popAt = (open: boolean) => {
    if (!open || !rootEl) return {}
    const head = rootEl.querySelector(".cd-head")?.getBoundingClientRect().height ?? 0
    return { top: `${head + 4}px`, "max-height": `${Math.max(60, rootEl.getBoundingClientRect().height - head - 12)}px` }
  }

  // ── the edits list: from the count, inside the inspector's box ──
  // Open while the view has it (CanvasBatch.list): the overlay makes it only then, since each row
  // is measured with the batch off and on. A row selects its element on the page (the
  // stylesheet's shows Global); its × takes that one edit out, as an undo step.
  const editList = () => batchV()?.list
  let countBtn: HTMLButtonElement | undefined
  let editsEl: HTMLDivElement | undefined
  const showEdits = (open: boolean) => {
    if (open) setHelpOpen(false)
    if (open !== !!editList()) send({ type: "edits", open })
  }
  let wantSheet = false
  createEffect(() => {
    const g = global() // (read first: the effect follows it, whatever wantSheet is now)
    if (wantSheet && g && els.sheet) {
      wantSheet = false
      els.sheet.focus({ preventScroll: true })
    }
  })
  const goTo = (row: CanvasEdit) => {
    if (row.id) send({ type: "select", id: row.id, show: true })
    else if (row.key === "sheet") {
      // The stylesheet is the batch's, not an element's: it lives under Global.
      wantSheet = true
      send({ type: "global", on: true })
    }
  }

  const outside = (e: PointerEvent) => {
    const t = e.target as Node
    if (helpOpen() && !helpEl?.contains(t) && !helpBtn?.contains(t)) setHelpOpen(false)
    if (editList() && !editsEl?.contains(t) && !countBtn?.contains(t)) showEdits(false)
  }
  onMount(() => document.addEventListener("pointerdown", outside, true))
  onCleanup(() => document.removeEventListener("pointerdown", outside, true))
  // The two boxes' words, which their headings no longer say, said with the keys: before the
  // computed values' own keys.
  const KEYS = (() => {
    const all = editKeys(mac()), at = all.findIndex(([k]) => k.includes("computed value"))
    const boxes: Array<[string, string]> = [
      ["Element styles", "this element only · & nests a rule: &:hover { … }"],
      ["a computed value", "edit it to override: it goes into Element styles"],
    ]
    all.splice(at < 0 ? all.length : at, 0, ...boxes)
    return all
  })()

  return (
    <div
      class="cd"
      classList={{ shut: folded() }}
      ref={rootEl}
      style={{ "--cd-tree-h": treeH() ? `${treeH()}px` : undefined, "--cd-tree-w": treeW() ? `${treeW()}px` : undefined }}
      onKeyDown={(e) => {
        if (rowMenu()) {
          const items = [...(menuEl?.querySelectorAll("button") ?? [])]
          const at = items.indexOf(document.activeElement as HTMLButtonElement)
          if (e.key === "Escape") {
            e.preventDefault()
            setRowMenu(null)
            treeEl?.focus()
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault()
            items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus()
          }
          return // (Enter and Space press the item that has the focus)
        }
        if (e.key === "Escape" && helpOpen()) {
          e.preventDefault()
          setHelpOpen(false)
          helpBtn?.focus()
          return
        }
        if (e.key === "Escape" && editList()) {
          e.preventDefault()
          showEdits(false)
          countBtn?.focus()
          return
        }
        onKey(e)
      }}
      onInput={onInput}
    >
      <header class="cd-head">
        <span class="cd-title">Inspector</span>
        <span class="cd-path" title={sel() ? `${sel()!.label}${sel()!.tag !== sel()!.label ? ` · ${sel()!.tag}` : ""}` : ""}>
          {view()?.moving ? "Choose a destination · Esc cancels" : view()?.range?.length ? `${view()!.range!.length} selected · ${keys("mod", "G")} to group` : sel() ? `${sel()!.label}${sel()!.hidden ? " · hidden" : ""}` : "Nothing selected"}
        </span>
        <button class="icon-btn small cd-zed" aria-label="Choose source in Zed" disabled={!state.site?.directory}
          title={`Open in Zed · Choose source (${keys("mod", "shift", "O")} opens the first source)`}
          onClick={() => openSelectionInZed(true)}>
          <Icon name="zed" />
        </button>
        <button
          type="button"
          class="btn cd-states"
          aria-pressed={!!view()?.states}
          disabled={!sel() && !view()?.states}
          title={view()?.states ? "Back to the page (S)" : sel() ? "Compare states, try different text and switch backgrounds (S)" : "Select an element to see its states (S)"}
          onClick={() => send({ type: "states" })}
        >
          States
        </button>
        <span class="cd-batch">
        <button
          type="button"
          class="icon-btn labelled cd-count"
          ref={countBtn}
          disabled={!edits()}
          aria-expanded={!!editList()}
          title={edits() ? "Show what is in this batch" : "Nothing edited yet"}
          onClick={() => showEdits(!editList())}
        >
          {edits() ? `${edits()} edit${edits() === 1 ? "" : "s"}` : "No edits"}
          <Show when={edits()}>
            <Icon name={editList() ? "up" : "down"} />
          </Show>
        </button>
        <span class="cd-acts">
          <button type="button" class="icon-btn cd-undo" aria-label="Undo" title={`Undo (${keys("mod", "Z")})`} disabled={!batchV()?.undo} onClick={() => send({ type: "undo" })}>
            <FIcon name="undo" />
          </button>
          <button type="button" class="icon-btn cd-redo" aria-label="Redo" title={`Redo (${keys("mod", "shift", "Z")})`} disabled={!batchV()?.redo} onClick={() => send({ type: "redo" })}>
            <FIcon name="redo" />
          </button>
          <button type="button" class="btn cd-reset" title="Remove every unsent edit (undoable)" disabled={!edits()} onClick={() => send({ type: "reset" })}>
            Reset
          </button>
        </span>
        </span>
        <div
          class="cd-tabs"
          role="tablist"
          aria-label="What the styles are for"
          onKeyDown={(e) => {
            // ← and → change the side, as on any pair of tabs (and as the page's own inspector did).
            if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return
            const on = e.key === "ArrowRight"
            if (!on && !sel()) return
            e.preventDefault()
            send({ type: "global", on })
            e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[on ? 1 : 0]?.focus()
          }}
        >
          <button
            type="button"
            role="tab"
            class="cd-tab"
            aria-selected={!global()}
            disabled={!sel()}
            title={sel() ? "Classes, styles and computed values of the selection" : "Select an element"}
            onClick={() => send({ type: "global", on: false })}
          >
            Element
          </button>
          <button type="button" role="tab" class="cd-tab" aria-selected={global()} title="New rules for the page, sent with this batch" onClick={() => send({ type: "global", on: true })}>
            Global
            <Show when={sheetRules()}>
              <i class="cd-dot" aria-label="has rules" />
            </Show>
          </button>
        </div>
        <button
          type="button"
          class="icon-btn cd-help"
          ref={helpBtn}
          aria-label="Keys and gestures"
          aria-expanded={helpOpen()}
          title="Keys and gestures"
          onClick={() => {
            if (!helpOpen()) showEdits(false)
            setHelpOpen(!helpOpen())
          }}
        >
          <FIcon name="help" />
        </button>
        <button type="button" class="icon-btn small cd-fold" aria-label={folded() ? "Open the inspector" : "Fold the inspector"} title={folded() ? "Open the inspector" : "Fold the inspector"} onClick={fold}>
          <Icon name={folded() ? "up" : "down"} />
        </button>
      </header>
      <div class="cd-body" ref={bodyEl}>
        <div
          class="cd-tree thin-scroll"
          ref={treeEl}
          tabindex="0"
          role="tree"
          aria-multiselectable="true"
          aria-label="Page elements"
          onScroll={onTreeScroll}
          onMouseLeave={() => hoverRow(0)}
        >
          <div class="cd-tspace" style={{ height: `${(view()?.tree.total ?? 0) * ROW}px` }}>
            <Show when={dropAt()}>{(d) => <div class="cd-tdrop" style={{ top: `${d().y - 1}px`, left: `${d().x}px` }} />}</Show>
            <div class="cd-trows" style={{ transform: `translateY(${(view()?.tree.first ?? 0) * ROW}px)` }}>
              <For each={view()?.tree.rows ?? []}>
                {(row) => (
                  <div
                    class="cd-trow"
                    role="treeitem"
                    aria-selected={selected(row.id)}
                    aria-expanded={row.kids === "none" ? undefined : row.kids === "open"}
                    classList={{ on: selected(row.id), hov: isHov(row.id), ed: !!row.ed, hid: !!row.hid }}
                    style={{ "padding-left": `min(${4 + row.depth * 12}px, 45%)` }}
                    title={`${row.tag}${row.idName}${row.cls}`}
                    onMouseMove={() => hoverRow(row.id)}
                    onContextMenu={(e) => openRowMenu(e, row)}
                    onPointerDown={(e) => rowDown(e, row.id)}
                    onPointerMove={rowMove}
                    onPointerUp={rowUp}
                    onPointerCancel={() => ((rowDrag = null), setDropAt(null))}
                    onClick={(e) => {
                      if (dragged) return void (dragged = false)
                      if ((e.target as Element).closest(".cd-teye")) send({ type: "show", id: row.id })
                      else if ((e.target as Element).closest(".cd-tw")) send({ type: "open", id: row.id })
                      else send({ type: "select", id: row.id, extend: e.shiftKey })
                    }}
                    onDblClick={(e) => !(e.target as Element).closest(".cd-tw") && send({ type: "open", id: row.id })}
                  >
                    <span class="cd-tw" classList={{ open: row.kids === "open", none: row.kids === "none" }}>
                      <Icon name="right" />
                    </span>
                    <span class="cd-tt">{row.tag}</span>
                    <span class="cd-ti">{row.idName}</span>
                    <span class="cd-tc">{row.cls}</span>
                    <Show when={row.text}>
                      <span class="cd-tx">{row.text}</span>
                    </Show>
                    <Show when={row.hid}>
                      <button type="button" class="cd-teye" tabindex="-1" aria-label="Show again" title="Hidden · show again">
                        <Icon name="eye" />
                      </button>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </div>
        </div>
        <Show when={rowMenu()}>
          {(m) => (
            <div class="cd-menu" role="menu" aria-label="Element" ref={menuEl} style={{ left: `${m().x}px`, top: `${m().y}px` }}>
              <button type="button" role="menuitem" onClick={() => {
                const id = m().id
                setRowMenu(null)
                treeEl?.focus()
                if (sel()?.id !== id) send({ type: "select", id })
                setZedRow(id)
              }}>
                Open in Zed <span class="cd-mk">{keys("mod", "shift", "O")}</span>
              </button>
              <button type="button" role="menuitem" onClick={() => menuDo({ type: "duplicate" })}>
                Duplicate <span class="cd-mk">{keys("mod", "D")}</span>
              </button>
              <button type="button" role="menuitem" onClick={() => menuDo({ type: "wrap" })}>
                {view()?.range?.length ? "Group in a div" : "Wrap in a div"} <span class="cd-mk">{keys("mod", "G")}</span>
              </button>
              <button type="button" role="menuitem" onClick={() => menuDo({ type: "insert-div" })}>
                Insert div inside
              </button>
              <button type="button" role="menuitem" onClick={() => menuDo({ type: "move-into" })}>
                Move into…
              </button>
              <button type="button" role="menuitem" onClick={() => menuDo({ type: "states" })}>
                {view()?.states ? "Back to the page" : "States"} <span class="cd-mk">S</span>
              </button>
              <button type="button" role="menuitem" onClick={() => menuDo({ type: "hold-hover" })}>
                {view()?.held ? "Let go of hover" : "Hold hover"} <span class="cd-mk">H</span>
              </button>
              <button type="button" role="menuitem" onClick={() => menuDo(m().hid ? { type: "show", id: m().id } : { type: "hide" })}>
                {m().hid ? "Show again" : m().copy ? "Remove" : "Hide"} <Show when={!m().hid}><span class="cd-mk">Delete</span></Show>
              </button>
            </div>
          )}
        </Show>
        <div
          class="cd-grip"
          classList={{ active: gripping() }}
          role="separator"
          aria-orientation={stacked() ? "horizontal" : "vertical"}
          aria-label={stacked() ? "Resize the tree and the styles" : "Resize the tree"}
          aria-valuenow={gripNow()}
          title="Drag to resize · double-click: back to the default"
          tabindex="0"
          onPointerDown={gripDown}
          onPointerMove={gripMove}
          onPointerUp={gripEnd}
          onPointerCancel={gripEnd}
          onLostPointerCapture={gripEnd}
          onDblClick={() => setTree(undefined)}
          onKeyDown={gripKey}
        />
        <div class="cd-side">
          <div class="cd-pane cd-el thin-scroll" role="tabpanel" hidden={global()}>
            <div class="cd-col cd-in thin-scroll">
              <label class="cd-sec" for="cd-cls">
                Classes
              </label>
              <input
                id="cd-cls"
                class="cd-cls"
                classList={{ bad: !!view()?.classes.long }}
                ref={(el) => (els.classes = el)}
                type="text"
                spellcheck={false}
                autocomplete="off"
                disabled={!sel()}
                title={view()?.classes.long ? "Too long: more than 1000 characters. Not applied" : ""}
                placeholder={sel() ? "No classes · type to add" : "Select an element to edit its classes"}
                value={shown("classes")}
                onFocus={() => focusField("classes")}
                onBlur={() => leaveField("classes")}
              />
              <label class="cd-sec" for="cd-css">
                Element styles
              </label>
              <CssBox
                id="cd-css"
                text={shown("css")}
                answer={view()?.css}
                disabled={!sel()}
                placeholder="Type CSS for this element, e.g. padding: 20px"
                ref={(el) => (els.css = el)}
                onFocus={() => focusField("css")}
                onBlur={() => leaveField("css")}
                onMouseDown={closeList}
              />
            </div>
            <div class="cd-col cd-comp thin-scroll">
              <div class="cd-sec">
                Computed <i>edit to override</i>
              </div>
              <Index each={view()?.computed ?? []}>
                {(row) => (
                  <div class="cd-crow" classList={{ mine: !!row().mine }}>
                    <button
                      type="button"
                      class="cd-cp"
                      tabindex="-1"
                      title="Click to copy into Element styles · drag to change the number"
                      onPointerDown={(e) => scrubDown(e, row())}
                      onPointerMove={scrubMove}
                      onPointerUp={scrubEnd}
                      onPointerCancel={scrubEnd}
                      onClick={() => {
                        if (scrubbed) return void (scrubbed = false)
                        if (setValue({ ...row(), value: "" }, row().value)) els.css?.focus({ preventScroll: true })
                      }}
                    >
                      {row().prop}
                    </button>
                    <Show when={(row().prop === "color" || row().prop === "background-color") && palette().length}>
                      <button
                        type="button"
                        class="cd-palette"
                        tabindex="-1"
                        title="Choose a project colour"
                        aria-label={`Choose a project colour for ${row().prop}`}
                        style={{ "background-color": row().value }}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => showPalette(e.currentTarget.nextElementSibling as HTMLInputElement)}
                      />
                    </Show>
                    <input
                      class="cd-cval"
                      classList={{ bad: bad[row().prop] !== undefined }}
                      data-prop={row().prop}
                      type="text"
                      role="combobox"
                      aria-autocomplete="list"
                      aria-expanded={sugRow(row().prop)}
                      aria-controls="cd-sug"
                      aria-label={row().prop}
                      spellcheck={false}
                      autocomplete="off"
                      title={bad[row().prop] !== undefined ? `invalid value for ${row().prop}: not written` : valueShown(row())}
                      value={valueShown(row())}
                      onMouseDown={closeList}
                      onBlur={(e) => {
                        if (list()?.field === e.currentTarget) {
                          const live = list()!.live
                          setList(null)
                          if (live) send({ type: "commit" })
                        }
                        const v = val()
                        if (v && v.prop === row().prop && !v.until) leaveValue(row(), e.currentTarget.value)
                      }}
                    />
                    <Show when={row().tokens}>
                      <button
                        type="button"
                        class="cd-ctok"
                        tabindex="-1"
                        title={row().tokenTitle ?? ""}
                        onClick={() => {
                          if (setValue({ ...row(), value: "" }, row().tokens!.map((n) => `var(${n})`).join(" "))) els.css?.focus({ preventScroll: true })
                        }}
                      >
                        {row().tokens!.join(" ")}
                      </button>
                    </Show>
                  </div>
                )}
              </Index>
            </div>
          </div>
          <div class="cd-pane cd-gl thin-scroll" role="tabpanel" hidden={!global()}>
            <label class="cd-sec" for="cd-free">
              Stylesheet <i>new rules, sent with this batch</i>
            </label>
            <CssBox
              id="cd-free"
              text={shown("sheet")}
              answer={view()?.sheet}
              disabled={false}
              placeholder="New rules, e.g. .name { … }"
              ref={(el) => (els.sheet = el)}
              onFocus={() => focusField("sheet")}
              onBlur={() => leaveField("sheet")}
              onMouseDown={closeList}
            />
          </div>
        </div>
      </div>
      {/* The batch's count, undo and Reset are in the header; its note and Send are the panel's
          message box's while that is on screen. What is left here: the line that says why a send
          was refused, and the note and Send when there is no message box. */}
      <Show when={!composerUp() || line()}>
      <footer class="cd-foot" aria-label="This batch">
        <span class="cd-note-slot">
          <Show
            when={!line()}
            fallback={
              <span class="cd-msg" classList={{ warn: line()!.warn }} role="status" title={line()!.text}>
                {line()!.text}
              </span>
            }
          >
            <Show when={!composerUp()}>
            <input
              ref={noteEl}
              class="input cd-note"
              type="text"
              spellcheck={false}
              autocomplete="off"
              aria-label="Note"
              placeholder={NOTE_OPTIONAL}
              value={note()}
              onFocus={() => {
                setNoteFocused(true)
                setNoteLocal(noteEl!.value)
              }}
              onBlur={() => {
                setNoteFocused(false)
                setTimeout(() => !noteFocused() && setNoteLocal(null), HOLD_MS)
              }}
              onInput={(e) => {
                e.stopPropagation() // (not the inspector's fields' typing)
                setNoteLocal(e.currentTarget.value)
                send({ type: "note", text: e.currentTarget.value })
              }}
              onKeyDown={(e) => {
                e.stopPropagation()
                if (e.key === "Enter" && !e.isComposing && !e.shiftKey) {
                  e.preventDefault()
                  sendBatch(e.altKey)
                } else if (e.key === "Escape") noteEl!.blur()
              }}
            />
            </Show>
          </Show>
        </span>
        <Show when={!composerUp()}>
        <button type="button" class="btn primary cd-send" disabled={!edits()} title={sendTitle()} onClick={(e) => sendBatch(e.altKey)}>
          Send
        </button>
        </Show>
      </footer>
      </Show>
      <Show when={helpOpen()}>
        <div class="cd-keys thin-scroll" ref={helpEl} role="dialog" aria-label="Keys and gestures" style={popAt(helpOpen())}>
          <For each={KEYS}>
            {([k, v]) => (
              <div class="cd-krow">
                <span class="cd-kk">
                  <Kbd keys={k} />
                </span>
                <span class="cd-kv">{v}</span>
              </div>
            )}
          </For>
        </div>
      </Show>
      <Show when={editList()}>
        {(rows) => (
          <div class="cd-edits thin-scroll" ref={editsEl} role="dialog" aria-label="Unsent edits" style={popAt(!!editList())}>
            <For each={rows()}>
              {(row) => (
                <div class="cd-erow" title={`${row.label} — ${row.text}`}>
                  <button type="button" class="cd-ego" disabled={!row.id && row.key !== "sheet"} onClick={() => goTo(row)}>
                    <span class="cd-elabel">{row.label}</span>
                    <span class="cd-etext">— {row.text}</span>
                  </button>
                  <button type="button" class="icon-btn small cd-ex" aria-label="Remove this edit" title="Remove this edit" onClick={() => send({ type: "unedit", key: row.key })}>
                    <Icon name="close" />
                  </button>
                </div>
              )}
            </For>
          </div>
        )}
      </Show>
      <Show when={list()}>
        {(l) => (
          <div
            class="cd-sug thin-scroll"
            id="cd-sug"
            role="listbox"
            aria-label={l().kind === "name" ? "CSS properties" : `Values of ${l().prop}`}
            ref={listEl}
            style={{
              left: `${l().at.x}px`,
              top: l().at.up ? "auto" : `${l().at.y}px`,
              bottom: l().at.up ? `${l().at.y}px` : "auto",
              "max-height": `${l().at.max}px`,
            }}
            onScroll={(e) => setSugTop(e.currentTarget.scrollTop)}
            onMouseDown={(e) => {
              e.preventDefault() // the field keeps the focus
              const row = (e.target as Element).closest<HTMLElement>(".cd-sg")
              if (row && e.button === 0) accept(Number(row.dataset.i))
            }}
          >
            <div class="cd-sgw" aria-hidden="true">
              <For each={sugWidest()}>
                {(it) => (
                  <div>
                    <Show when={sugSwatch(it) !== undefined}>
                      <i class="cd-swatch" />
                    </Show>
                    <span class="cd-sgn">{it}</span>
                    <Show when={sugValue(it) !== undefined}>
                      <span class="cd-sgv">{sugValue(it)}</span>
                    </Show>
                  </div>
                )}
              </For>
            </div>
            <div class="cd-sgs" role="presentation" style={{ height: `${sugItems().length * SG_ROW}px`, "padding-top": `${(sugRows()[0] ?? 0) * SG_ROW}px` }}>
              <For each={sugRows()}>
                {(i) => {
                  const it = () => sugItems()[i] ?? ""
                  return (
                    <div class="cd-sg" classList={{ on: sugOn(i) }} role="option" aria-selected={sugOn(i)} aria-posinset={i + 1} aria-setsize={sugItems().length} data-i={i}>
                      <Show when={sugSwatch(it())}>
                        {(colour) => <i class="cd-swatch" style={{ background: colour() }} />}
                      </Show>
                      <span class="cd-sgn">{it()}</span>
                      <Show when={sugValue(it()) !== undefined}>
                        <span class="cd-sgv">{sugValue(it())}</span>
                      </Show>
                    </div>
                  )
                }}
              </For>
            </div>
          </div>
        )}
      </Show>
    </div>
  )
}

/** A CSS box: the text area, the layer under it that underlines what the page did not take, and
 *  the line under it that says why. The marks are the view's, for the text the view has: while
 *  newer typing is on its way, those before where the texts part stay. */
function CssBox(props: {
  id: string
  text: string
  answer: CanvasText | undefined
  disabled: boolean
  placeholder: string
  ref: (el: HTMLTextAreaElement) => void
  onFocus: () => void
  onBlur: () => void
  onMouseDown: () => void
}): JSX.Element {
  let area!: HTMLTextAreaElement
  let layer!: HTMLPreElement
  // The last answer that was for the text as it was then.
  const [seen, setSeen] = createSignal<CanvasText>({ text: "", marks: [], error: "" })
  createEffect(() => {
    const a = props.answer
    if (a && a.text === props.text) setSeen({ text: a.text, marks: a.marks.map((m) => ({ ...m })), error: a.error })
  })
  // The field's value is set only when it differs: setting it moves the caret to the end.
  createEffect(() => {
    if (area.value !== props.text) area.value = props.text
  })
  const parts = createMemo(() => {
    const text = props.text, a = seen()
    let same = 0
    while (same < text.length && same < a.text.length && text[same] === a.text[same]) same++
    const out: Array<{ t: string; why?: string }> = []
    let at = 0
    for (const m of a.marks) {
      if (m.s < at || m.e > same) continue
      out.push({ t: text.slice(at, m.s) }, { t: text.slice(m.s, m.e), why: m.why })
      at = m.e
    }
    out.push({ t: `${text.slice(at)}\n` })
    return out
  })
  return (
    <>
      <div class="cd-ed">
        <pre class="cd-hl" aria-hidden="true" ref={layer}>
          <For each={parts()}>{(p) => (p.why ? <u title={p.why}>{p.t}</u> : p.t)}</For>
        </pre>
        <textarea
          id={props.id}
          class="cd-css"
          ref={(el) => {
            area = el
            props.ref(el)
          }}
          spellcheck={false}
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-controls="cd-sug"
          disabled={props.disabled}
          placeholder={props.placeholder}
          onFocus={props.onFocus}
          onBlur={props.onBlur}
          onMouseDown={props.onMouseDown}
          onScroll={() => (layer.scrollTop = area.scrollTop)}
        />
      </div>
      <Show when={seen().error}>
        <p class="cd-err">{seen().error}</p>
      </Show>
    </>
  )
}
