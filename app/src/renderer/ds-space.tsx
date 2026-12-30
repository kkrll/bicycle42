// The page's design system, where the page was: Desktop | Phone | Design system in the top bar
// (Device "ds" in shared/types.ts). The variables the page's stylesheets declare, drawn as what
// they are: a family of colours as a ramp, a size as a bar of that length, a shadow as a shadow.
// One is chosen at a time: beside the list it says where it is declared and how much it is used,
// and its value is changed there, a colour with a picker that works in OKLCH (colour.ts).
//
// The variables are the overlay's (overlay/src/tokens/host.js; TokensView in
// overlay/protocol-tokens.ts), read while this view is up ("view" until "stop"). A value set here
// is the page's at once and nowhere else, and it is one rule's: the declaration in effect, or the
// one chosen under "Declared in" (another theme's keeps its own). "Send to agent" says the
// changes to the agent in words, as a message, and the agent writes them into the code. Like a
// dock it keeps nothing of the page's: what is drawn is what the overlay last said, as text.
import { For, Index, Show, batch, createComputed, createEffect, createMemo, createSelector, createSignal, mapArray, on, onCleanup, onMount, untrack } from "solid-js"
import { unwrap } from "solid-js/store"
import type { Lch, Token, TokenKind, TokensAct } from "../../../overlay/protocol-tokens"
import type { PromptFile } from "../shared/types"
import { GROUPS, aliasName, contrastOf, cssOf, families, stepFor, stepOf, suggest, type Family, type Suggestion } from "./ds-suggest"
import { NOTATIONS, contrast, fromOklch, inSrgb, maxChroma, notationOf, rgbOfLch, write, writeBare, type Notation, type Oklch } from "./colour"
import { lchOfCss } from "./colour-dom"
import { Icon } from "./icons"
import { b42, composerUp, dockAct, dockPing, dockViews, message, offerPending, state, type PendingItem } from "./store"
import "./ds-space.css"

const send = (act: TokensAct) => dockAct({ panel: "tokens", act })

// ── a colour, as the page's engine read it ──────────────────────────────────────────────────────
/** A variable's colour: the page's own reading, or (a mock, an older overlay) the window's. */
const lchOf = (t: Token): Lch | null => t.lch ?? lchOfCss(cssOf(t))
const BLACK = { r: 0, g: 0, b: 0, a: 1 }, WHITE = { r: 1, g: 1, b: 1, a: 1 }
/** Black or white ink, whichever reads on the colour (over the window's paper, when it is see-through). */
function inkOn(lch: Lch | null | undefined): string {
  if (!lch || lch[3] < 0.5) return "var(--foreground)"
  const c = rgbOfLch(lch)
  return contrast(c, BLACK) >= contrast(c, WHITE) ? "#000" : "#fff"
}
/** A value as a CSS colour: a variable that holds only a colour's numbers, in its function. */
const wrap = (t: Token, value: string) => (t.bare && !value.includes("var(") ? `${t.bare.fn}(${value})` : value)

// ── one rule of a variable's: what an edit is made to ───────────────────────────────────────────
/** A rule's place in `where`, or the root element's own slot (no rule is named for it). */
type At = number | "root"
const edited = (t: Token) => t.set !== undefined || t.where.some((w) => w.set !== undefined)
/** Where an edit goes when none is chosen: the declaration in effect on the root element; a
 *  component's own variable, its first rule (a value on the root element would not reach it). */
function firstAt(t: Token): At {
  const on = t.where.findIndex((w) => w.on)
  return on >= 0 ? on : t.local && t.where.length ? 0 : "root"
}
/** What is written at a place now, what was (once a value is set there), and the rule's name. */
function slotOf(t: Token, at: At): { at: At; scope?: string; value: string; was?: string } {
  const w = at === "root" ? undefined : t.where[at]
  if (!w) return { at: "root", value: t.set ?? t.value, ...(t.set !== undefined ? { was: t.was ?? "" } : {}) }
  return { at, scope: w.scope, value: w.set ?? w.value, ...(w.set !== undefined ? { was: w.was ?? w.value } : {}) }
}
/** As the list says a variable: what is written where an edit would go. */
const written = (t: Token) => slotOf(t, firstAt(t)).value

const NAME_COLLATOR = new Intl.Collator("en", { numeric: true })
const STEM_END = /[-_][^-_]*$/

const KINDS: Array<{ kind: TokenKind; title: string }> = [
  { kind: "colour", title: "Colours" },
  { kind: "size", title: "Sizes" },
  { kind: "font", title: "Type" },
  { kind: "shadow", title: "Shadows" },
  { kind: "time", title: "Durations" },
  { kind: "ease", title: "Easings" },
  { kind: "number", title: "Numbers" },
  { kind: "other", title: "Other" },
]

/** A number to between `min` and `max` places: as short as it can be said, never jumping in width
 *  for a round one. */
function places(x: number, min: number, max: number): string {
  let s = x.toFixed(max)
  while (s.length > 0 && s.endsWith("0") && s.length - s.indexOf(".") - 1 > min) s = s.slice(0, -1)
  return s.endsWith(".") ? s.slice(0, -1) : s
}

// ── the picker ──────────────────────────────────────────────────────────────────────────────────
/** A colour's picker: its notation, the colour large (and what it was), three sliders in OKLCH
 *  and the alpha, and what it is used with. `bare`: the variable holds a colour's numbers only
 *  (`0 0% 100%`), is written that way, and has no alpha of its own (its uses add theirs). */
function Picker(props: {
  /** The variable and the rule: another one is read afresh. */
  id: string
  /** As it is written there now, and the colour that is. */
  value: string
  lch: Lch
  /** What was written there before a value was set, and that as a colour to draw. */
  was?: string
  wasPaint?: string
  bare?: Token["bare"]
  /** The written value a reference leads to (the first that is no `var()`), now and before a
   *  value was set: the notation the colour is in. */
  noted?: string
  wasNoted?: string
  /** What there is to say of the colour's gamut, or nothing: said by the view, under everything
   *  (a line that came and went here would move what is under it). */
  onGamut?: (words: string) => void
  /** The variables rules use it with: it is the text on them ("fg") or the ground under them. */
  pairs: ReadonlyArray<{ other: Token; role: "fg" | "bg" }>
  onSet: (value: string) => void
  onChoose: (name: string) => void
}) {
  const [o, setO] = createSignal<Oklch>({ l: 0.5, c: 0, h: 0 })
  const [alpha, setAlpha] = createSignal(1)
  const [notation, setNotation] = createSignal<Notation>("hex")
  // What this picker wrote comes back from the page a frame or more later, and not in step: the
  // value of two frames ago may arrive after the next was written. Read as a new value, it would
  // pull the sliders back under the hand (and a grey would lose its hue, every round trip move
  // them a hair). So: what was written and not yet seen back is no reason to read again, and
  // nothing is read while a slider is held.
  let last = "", lastId = "", seen: string | undefined
  let root!: HTMLDivElement
  // (Counted, not only kept: a drag out and back writes the same text twice, and each comes back.)
  const emitted = new Map<string, number>()
  const took = (value: string) => {
    const n = emitted.get(value)
    if (!n) return false
    if (n > 1) emitted.set(value, n - 1)
    else emitted.delete(value)
    return true
  }
  let held = false, late = false, settle = 0
  onCleanup(() => clearTimeout(settle))
  /** The sliders were moved since the colour was read. */
  let touched = false
  const read = () => {
    const [l, c, h, a] = props.lch
    // (A grey keeps the hue the sliders had.)
    setO({ l, c, h: c === 0 ? untrack(o).h : h })
    setAlpha(props.bare ? 1 : a)
    setNotation(notationOf(props.noted ?? props.value))
    touched = false
  }
  /** The colour given is the one the sliders say, as near as a notation's rounding leaves it:
   *  this picker's own value come back, not another colour. */
  const own = () => {
    const [l, c, h, a] = props.lch, now = o()
    const turn = Math.abs(((h - now.h + 540) % 360) - 180)
    return Math.abs(l - now.l) < 0.012 && Math.abs(c - now.c) < 0.012 && (Math.max(c, now.c) < 0.02 || turn < 4) && (!!props.bare || Math.abs(a - alpha()) < 0.012)
  }
  createEffect(
    on(
      // (The colour too: the same text comes to another one when the page changes its theme under
      // a `light-dark()`, or the variable it refers to is changed elsewhere.)
      () => [props.id, props.value, props.lch.join(" ")] as const,
      ([id, value]) => {
        const same = value === seen
        seen = value
        if (id !== lastId) {
          lastId = id
          last = ""
          emitted.clear()
          late = false
          return read()
        }
        if (same) {
          // Only the colour changed. (Its own value's colour arriving a moment after the text: not one.)
          if (own()) return
          if (held) return void (late = true)
          last = ""
          emitted.clear()
          return read()
        }
        if (value === last) {
          emitted.clear()
          // (Its last word back, and the sliders elsewhere: they were read from an older one.)
          if (!held && !own()) read()
          return
        }
        if (took(value)) return
        if (held) return void (late = true)
        last = ""
        emitted.clear()
        read()
      },
    ),
  )
  const release = () => {
    if (!held) return
    held = false
    // (With values still on their way back, what is here now is an older one of this picker's
    // own: the last will come, and is the one to go by.)
    if (late && !emitted.size && (props.value !== last || !own())) read()
    // (Values written in one frame go as one, and one that ends where it began brings nothing
    // back: what is still counted a moment after the hand has left will not come. Then what the
    // page says is gone by.)
    else if (emitted.size) {
      clearTimeout(settle)
      settle = window.setTimeout(() => {
        if (held || !emitted.size) return
        emitted.clear()
        if (props.value !== last || !own()) {
          last = ""
          read()
        }
      }, 600)
    }
    late = false
  }
  onMount(() => {
    window.addEventListener("pointerup", release)
    window.addEventListener("pointercancel", release)
  })
  onCleanup(() => {
    window.removeEventListener("pointerup", release)
    window.removeEventListener("pointercancel", release)
  })

  const said = () => (props.bare ? writeBare(props.bare.fn, !!props.bare.commas, o()) : write(notation(), o(), alpha()))
  const emit = () => {
    const text = said()
    if (text === props.value && !emitted.size) return
    last = text
    emitted.set(text, (emitted.get(text) ?? 0) + 1)
    props.onSet(text)
  }
  const change = (part: Partial<Oklch>) => {
    touched = true
    setO({ ...o(), ...part })
    emit()
  }
  /** Another notation for the same colour. Nothing is changed by choosing the one it is in, and
   *  an untouched colour brought back to the notation it was written in is put back as it was. */
  const renote = (nt: Notation) => {
    if (nt === notation()) return
    setNotation(nt)
    if (!touched && nt === notationOf(props.wasNoted ?? props.was ?? props.noted ?? props.value)) {
      if (props.was !== undefined) props.onSet("")
      return
    }
    emit()
  }
  const l = createMemo(() => o().l)
  const c = createMemo(() => o().c)
  const h = createMemo(() => o().h)
  const hChroma = createMemo(() => Math.max(c(), 0.08))
  const now = () => write("oklch", o(), alpha())
  const mine = (): Lch => [l(), c(), h(), alpha()]
  const out = createMemo(() => !inSrgb(fromOklch({ l: l(), c: c(), h: h() })))
  const srgbMark = createMemo(() => maxChroma(l(), h()) / 0.37)
  const solidHex = createMemo(() => write("hex", { l: l(), c: c(), h: h() }))
  const stops = (f: (x: number) => string, steps = 8) => Array.from({ length: steps + 1 }, (_, i) => f(i / steps)).join(", ")
  const track = {
    l: createMemo(() => {
      const ch = c(), hu = h()
      return `linear-gradient(to right, ${stops((x) => write("hex", { l: x, c: ch, h: hu }))})`
    }),
    c: createMemo(() => {
      const li = l(), hu = h()
      return `linear-gradient(to right, ${stops((x) => write("hex", { l: li, c: x * 0.37, h: hu }))})`
    }),
    h: createMemo(() => {
      const li = l(), ch = hChroma()
      return `linear-gradient(to right, ${stops((x) => write("hex", { l: li, c: ch, h: x * 360 }), 24)})`
    }),
    a: createMemo(() => `linear-gradient(to right, transparent, ${solidHex()})`),
  }
  const solid = createMemo(() => rgbOfLch([l(), c(), h(), 1]))
  const gamut = () => (!out() ? "" : !props.bare && (notation() === "oklch" || notation() === "oklab") ? "Outside sRGB: a wide-gamut screen shows it, others the nearest they can." : `Outside sRGB: written as the nearest ${props.bare?.fn ?? notation()} can say.`)
  createEffect(() => props.onGamut?.(gamut()))
  onCleanup(() => props.onGamut?.(""))
  /** The notations are one stop of Tab: the arrows go to the next and choose it, as a radio's do. */
  const notationKey = (e: KeyboardEvent & { currentTarget: HTMLElement }) => {
    const i = NOTATIONS.indexOf(notation()), n = NOTATIONS.length
    const to = e.key === "ArrowRight" || e.key === "ArrowDown" ? (i + 1) % n : e.key === "ArrowLeft" || e.key === "ArrowUp" ? (i + n - 1) % n : e.key === "Home" ? 0 : e.key === "End" ? n - 1 : -1
    if (to < 0 || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    renote(NOTATIONS[to]!)
    ;(e.currentTarget.children[to] as HTMLElement | undefined)?.focus()
  }
  return (
    <div class="ds-picker" ref={root} onPointerDown={(e) => (held = e.target instanceof HTMLInputElement && e.target.type === "range")}>
      <Show when={!props.bare}>
        <div class="ds-notations" role="radiogroup" aria-label="Written as" onKeyDown={notationKey}>
          <For each={NOTATIONS}>
            {(nt) => (
              <button type="button" class="ds-chip" role="radio" aria-checked={notation() === nt} tabindex={notation() === nt ? 0 : -1} onClick={() => renote(nt)}>
                {nt}
              </button>
            )}
          </For>
        </div>
      </Show>
      <div class="ds-big">
        <Show when={props.was !== undefined}>
          <button
            type="button"
            class="ds-big-half ds-big-was"
            style={{ background: props.wasPaint, color: inkOn(props.wasPaint ? lchOfCss(props.wasPaint) : null) }}
            title="Put it back"
            onClick={() => {
              props.onSet("")
              // (This half goes with what it puts back: the keys are left on the first slider.)
              root.querySelector<HTMLElement>('input[type="range"]')?.focus()
            }}
          >
            <span class="ds-big-label">Was</span>
            <span class="ds-big-value">{props.was}</span>
          </button>
        </Show>
        <div class="ds-big-half" style={{ background: now(), color: inkOn(mine()) }}>
          <span class="ds-big-label" title={gamut() || undefined}>
            {/* (A notation's name in capitals, as on its chip: HEX, OKLCH.) */}
            {(props.bare?.fn ?? notation()).toUpperCase()}
            {out() ? " · outside sRGB" : ""}
          </span>
          <span class="ds-big-value">{said()}</span>
        </div>
      </div>
      <Slider label="Lightness" short="L" value={l()} max={1} step={0.001} scale={100} by={1} min={1} most={2} track={track.l()} onInput={(l) => change({ l })} />
      <Slider label="Chroma" short="C" value={c()} max={0.37} step={0.001} by={0.005} min={3} most={4} track={track.c()} mark={srgbMark()} onInput={(c) => change({ c })} />
      <Slider label="Hue" short="H" value={h()} max={360} step={0.5} by={1} min={0} most={1} wraps track={track.h()} onInput={(h) => change({ h })} />
      <Show when={!props.bare}>
        <Slider
          label="Alpha"
          short="A"
          value={alpha()}
          max={1}
          step={0.01}
          by={0.01}
          min={2}
          most={3}
          track={track.a()}
          chequer
          onInput={(a) => {
            touched = true
            setAlpha(a)
            emit()
          }}
        />
      </Show>
      <Show
        when={props.pairs.length}
        fallback={
          <p class="ds-contrast">
            <span style={{ background: solidHex(), color: "#fff" }}>Aa</span>
            {contrast(solid(), WHITE).toFixed(1)} with white
            <span style={{ background: solidHex(), color: "#000" }}>Aa</span>
            {contrast(solid(), BLACK).toFixed(1)} with black
          </p>
        }
      >
        <ul class="ds-pairs" aria-label="Contrast where rules use it">
          <For each={props.pairs}>
            {(p) => {
              const theirs = () => lchOf(p.other)
              const ratio = () => (theirs() ? (p.role === "fg" ? contrastOf(mine(), theirs()!) : contrastOf(theirs()!, mine())) : 0)
              return (
                <li class="ds-pair" classList={{ low: ratio() < 4.5 }} title={ratio() < 4.5 ? "Under 4.5 to 1: too little for body text" : "4.5 to 1 or more"}>
                  <span class="ds-pair-aa" style={p.role === "fg" ? { background: cssOf(p.other), color: now() } : { background: now(), color: cssOf(p.other) }}>
                    Aa
                  </span>
                  <span class="ds-pair-words">
                    {p.role === "fg" ? "on " : ""}
                    <button type="button" class="ds-sug-name" onClick={() => props.onChoose(p.other.name)}>
                      {p.other.name}
                    </button>
                    {p.role === "bg" ? " on it" : ""}
                  </span>
                  {/* (Never rounded up over the threshold it is under.) */}
                  <span class="ds-pair-ratio">
                    {(Math.floor(ratio() * 10) / 10).toFixed(1)}
                    <Show when={ratio() < 4.5}>
                      <span class="sr-only"> (too little for text)</span>
                    </Show>
                  </span>
                </li>
              )
            }}
          </For>
        </ul>
      </Show>
    </div>
  )
}

/** One channel: its track, and its number as a field. Arrows step it on both (`by`, in the
 *  number's own unit: ten times with Shift, a tenth with Alt), and the hue goes round. */
function Slider(props: {
  label: string
  short: string
  value: number
  max: number
  step: number
  /** The number shown is the value times this (lightness: 0…100). */
  scale?: number
  by: number
  /** Decimal places shown: at least, at most. */
  min: number
  most: number
  wraps?: boolean
  track: string
  /** Where sRGB ends on the track, 0…1. */
  mark?: number
  chequer?: boolean
  onInput: (value: number) => void
}) {
  const scale = () => props.scale ?? 1
  const said = () => places(props.value * scale(), props.min, props.most)
  /** A number in the shown unit, kept on the track (the hue: brought round). */
  const put = (shown: number) => {
    const top = props.max * scale()
    const v = props.wraps ? ((shown % top) + top) % top : Math.min(top, Math.max(0, shown))
    props.onInput(Number(v.toFixed(6)) / scale())
  }
  /** What is typed, in the shown unit: a comma for the point, a percent sign as CSS reads one for
   *  this channel (none for the hue), and for the lightness the form the colour's own text has it
   *  in above (`0.57`: with a point and no more than 1) as well as the one shown here (57). */
  const typedOf = (text: string): number => {
    const t = text.trim().replace(",", "."), percent = t.endsWith("%")
    const x = t ? Number(percent ? t.slice(0, -1) : t) : NaN
    if (!Number.isFinite(x)) return NaN
    if (percent) return props.wraps ? NaN : scale() !== 1 ? x : (x / 100) * (props.max === 1 ? 1 : 0.4)
    return scale() !== 1 && t.includes(".") && x >= 0 && x <= 1 ? x * scale() : x
  }
  const nudge = (e: KeyboardEvent & { currentTarget: HTMLInputElement }, field: boolean) => {
    const dir = e.key === "ArrowUp" || (!field && e.key === "ArrowRight") ? 1 : e.key === "ArrowDown" || (!field && e.key === "ArrowLeft") ? -1 : 0
    if (!dir || e.ctrlKey || e.metaKey) return
    // (The slider's own step would be taken as well.)
    e.preventDefault()
    const typed = field && e.currentTarget.value.trim() !== said() ? typedOf(e.currentTarget.value) : NaN
    const from = Number.isFinite(typed) ? typed : props.value * scale()
    put(from + dir * props.by * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1))
    if (!field) return
    // (Chosen again: what is typed next is the next number, not figures after this one.)
    show()
    e.currentTarget.select()
  }
  // The field says the number, but not over what is being typed into it: a colour that changes
  // meanwhile (another view's, the page's own) is shown once the typing is given up or the field
  // left. `shown`: what the field last said itself.
  let field!: HTMLInputElement
  let shown = ""
  const show = () => {
    const whole = document.activeElement === field && field.selectionStart === 0 && field.selectionEnd === field.value.length
    shown = said()
    if (field.value === shown) return
    field.value = shown
    if (whole) field.select()
  }
  createEffect(() => {
    said()
    if (document.activeElement === field && field.value !== shown) return
    show()
  })
  const commit = (el: HTMLInputElement) => {
    const typed = typedOf(el.value)
    if (Number.isFinite(typed) && el.value.trim() !== said()) put(typed)
    show()
  }
  /** A figure typed on the slider is typed into its number: the field takes the keys (and the
   *  figure, which is put in where the keys are when the key has been heard). */
  const typeOn = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !/^[\d.,]$/.test(e.key)) return
    field.focus()
    field.select()
  }
  return (
    <div class="ds-slider">
      <span class="ds-slider-name" title={props.label} aria-hidden="true">
        {props.short}
      </span>
      <span class="ds-slider-track" classList={{ chequer: props.chequer }} style={{ "--track": props.track }}>
        <input type="range" aria-label={props.label} min="0" max={props.max} step={props.step} value={props.value} onInput={(e) => props.onInput(Number(e.currentTarget.value))} onKeyDown={(e) => (nudge(e, false), typeOn(e))} />
        <Show when={props.mark !== undefined && props.mark < 0.995}>
          <i class="ds-slider-mark" style={{ left: `${props.mark! * 100}%` }} title="sRGB ends here" />
        </Show>
      </span>
      <input
        class="ds-slider-said"
        inputmode="decimal"
        spellcheck={false}
        autocomplete="off"
        aria-label={`${props.label}, as a number`}
        // (Not a stop of Tab: the slider before it is, and takes the arrows and the figures.)
        tabindex="-1"
        ref={field}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => commit(e.currentTarget)}
        onBlur={show}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            // What is being typed is given up, and nothing else: the next Escape leaves the column.
            if (e.currentTarget.value === said()) return
            e.preventDefault()
            e.stopPropagation()
            show()
            return e.currentTarget.select()
          }
          if (e.key !== "Enter") return nudge(e, true)
          commit(e.currentTarget)
          e.currentTarget.select()
        }}
      />
    </div>
  )
}

// ── the view ────────────────────────────────────────────────────────────────────────────────────
export function DsSpace() {
  const view = () => dockViews.tokens
  onMount(() => {
    send({ type: "view" })
    if (dockViews.tokens === undefined) dockAct({ panel: "tokens", act: { type: "whole" } })
  })
  onCleanup(() => send({ type: "stop" }))
  // A new page's overlay reads nothing until asked again.
  createEffect(on(() => view() === null, (fresh) => fresh && send({ type: "view" }), { defer: true }))

  // What is typed into Find is looked for a moment after the last key: a list of thousands is
  // not gone through once a letter.
  const [typed, setTyped] = createSignal("")
  const [q, setQ] = createSignal("")
  let finding = 0
  const find = (text: string) => {
    setTyped(text)
    clearTimeout(finding)
    finding = window.setTimeout(() => setQ(text), 80)
  }
  onCleanup(() => clearTimeout(finding))
  /** What is typed is looked for now (Enter, or the tab left): not a moment later. */
  const findNow = (text: string) => {
    clearTimeout(finding)
    batch(() => (setTyped(text), setQ(text)))
  }
  const words = createMemo(() => q().trim().toLowerCase().split(/\s+/).filter(Boolean))

  const [chosen, setChosen] = createSignal<string>()
  /** The rule chosen under "Declared in", of the variable it was chosen for. */
  const [aimed, setAimed] = createSignal<{ name: string; at: At }>()
  const [error, setError] = createSignal("")
  /** What was said to the agent: an edit's key → the value it was told. */
  const [told, setTold] = createSignal<ReadonlyMap<string, string>>(new Map())

  const all = () => view()?.tokens ?? []
  const byName = createMemo(() => new Map(all().map((t) => [t.name, t])))
  const shown = createMemo(() => {
    const w = words()
    if (!w.length) return all()
    return all().filter((t) => w.every((x) => t.name.toLowerCase().includes(x) || t.value.toLowerCase().includes(x)))
  })
  // The sections are the same ones for as long as the view is up, and a ramp the same one while
  // its variables are: what is typed into Find takes rows out, and builds none again.
  const ramps = new Map<string, Family>()
  const sections = KINDS.map((k) => ({
    ...k,
    data: createMemo(() => {
      const list = shown().filter((t) => t.kind === k.kind)
      // (Not colours: those of one name together, --space-* then --radius-*, a scale in its order.)
      if (k.kind !== "colour" && list.length > 1) {
        const keyed = list.map((t) => ({ t, stem: t.name.replace(STEM_END, ""), size: t.size ?? Infinity }))
        keyed.sort((a, b) => (a.stem === b.stem ? 0 : NAME_COLLATOR.compare(a.stem, b.stem)) || a.size - b.size || NAME_COLLATOR.compare(a.t.name, b.t.name))
        for (let i = 0; i < keyed.length; i++) list[i] = keyed[i]!.t
      }
      const f = families(list)
      if (ramps.size > 2000) ramps.clear()
      return {
        list,
        rest: f.rest,
        ramps: f.ramps.map((r) => {
          const key = `${k.kind} ${r.tokens.map((t) => t.name).join(" ")}`
          const old = ramps.get(key)
          if (old && old.tokens.every((t, i) => t === r.tokens[i])) return old
          ramps.set(key, r)
          return r
        }),
      }
    }),
  }))
  // "Read the page again": it says it is reading until the page has (the list stays as it is
  // meanwhile), as the top bar's Reload does. A page that reads the same again says nothing, so
  // it is asked a second thing, which it answers after the first; and the turn is seen for a
  // moment even when the answer is there at once (a press with nothing to show for it otherwise).
  const [reading, setReading] = createSignal(false)
  let readingNo = 0, readingFor = 0
  const readAgain = () => {
    const no = ++readingNo, from = performance.now()
    setReading(true)
    send({ type: "refresh" })
    const done = () => {
      if (no !== readingNo) return
      clearTimeout(readingFor)
      readingFor = window.setTimeout(() => no === readingNo && setReading(false), Math.max(0, 400 - (performance.now() - from)))
    }
    // (No answer in a second: a long reading, asked after again; given up at eight, as Reload's is.)
    const ask = (): unknown => dockPing("tokens").then((ms) => (ms !== undefined || performance.now() - from > 8000 || no !== readingNo ? done() : ask()))
    ask()
  }
  onCleanup(() => (readingNo++, clearTimeout(readingFor)))
  /** Variables | Suggestions: what the list shows. */
  const [tab, setTab] = createSignal<"variables" | "suggestions">("variables")
  /** The other tab starts with Find empty: what was looked for among the one's names is not looked
   *  for among the other's words (a tab that counts ten over a list that says none of them). */
  const show = (to: "variables" | "suggestions") => {
    if (to === tab()) return
    batch(() => (findNow(""), setTab(to)))
  }
  /** Every value set here and not put back: one a rule (or the root element's slot). */
  type Change = { key: string; t: Token; at: At; scope?: string; from: string; to: string }
  // What was read, as one line per variable, each kept by a computation of its own: a value set
  // (sixty a second under a slider) updates only the changed token's line and its entry in
  // `editedByToken`, without concatenating thousands of strings or scanning all tokens on every
  // tick. The full snapshot `read()` is joined only when debounced `work()` runs.
  const editedByToken = new Map<Token, { index: () => number; list: Change[] }>()
  const [editRev, setEditRev] = createSignal(0)
  const [readRev, setReadRev] = createSignal(0)
  const lines = createMemo(
    mapArray(all, (t, index) => {
      const line = createMemo(() => (edited(t) ? `${t.name}*${t.set ?? ""}*${t.where.map((w) => w.set ?? "").join("*")}` : `${t.name} ${t.value} ${t.uses} ${t.where.length}`))
      createComputed(on(line, () => setReadRev((n) => n + 1), { defer: true }))
      const own = createMemo((): Change[] | null => {
        if (!edited(t)) return null
        const raw = unwrap(t)
        const out: Change[] = []
        t.where.forEach((w, i) => w.set !== undefined && w.set !== (w.was ?? w.value) && out.push({ key: `${t.name}\n${i}`, t: raw, at: i, scope: w.scope, from: w.was ?? w.value, to: w.set }))
        if (t.set !== undefined) out.push({ key: `${t.name}\nroot`, t: raw, at: "root", from: t.was ?? "", to: t.set })
        return out.length ? out : null
      })
      createComputed(() => {
        const list = own()
        if (list) {
          editedByToken.set(t, { index, list })
          setEditRev((n) => n + 1)
        } else if (editedByToken.delete(t)) {
          setEditRev((n) => n + 1)
        }
      })
      onCleanup(() => {
        if (editedByToken.delete(t)) setEditRev((n) => n + 1)
      })
      return line
    }),
  )
  const around = createMemo(() => {
    const v = view()
    return v ? `${v.unread}\n${JSON.stringify(v.loose)}\n${JSON.stringify(v.pairs ?? [])}` : ""
  })
  createComputed(on([lines, around], () => setReadRev((n) => n + 1), { defer: true }))
  const read = () => (view() ? `${lines().map((line) => line()).join("\n")}\n${around()}` : "")
  // The suggestions are worked out from all of it (and leave out a variable with a value set
  // here: ds-suggest.ts): once what was read has stood still for a moment, not once a frame.
  // And never under the hand: not while a slider is held, and when the window has nothing else
  // to do (a few thousand variables compared with each other is a tenth of a second).
  const [suggestions, setSuggestions] = createSignal<Suggestion[]>([])
  const REST = 600
  let basis = "", settling = 0, idling = 0, sliding = false
  const work = () => {
    idling = 0
    if (sliding) return
    const now = untrack(read)
    if (now === basis) return
    basis = now
    // (The view as it is kept, not through the store that tells who reads what.)
    const v = unwrap(untrack(view))
    // (Their rows are made again by this: the keys, on a control in one, stay on the same control.)
    const on = document.activeElement?.closest<HTMLElement>(".ds-sug")
    const nth = on ? [...on.querySelectorAll("button")].indexOf(document.activeElement as HTMLButtonElement) : -1
    setSuggestions(v ? suggest(v.tokens, v.loose, v.pairs ?? []) : [])
    if (!on || on.isConnected) return
    const same = [...list.querySelectorAll<HTMLElement>(".ds-sug")].find((x) => x.dataset.sug === on.dataset.sug)?.querySelectorAll("button")
    const to = same?.[nth] ?? same?.[0]
    to ? to.focus({ preventScroll: true }) : backToList()
  }
  const settle = (ms: number) => {
    clearTimeout(settling)
    if (idling) cancelIdleCallback(idling)
    idling = 0
    settling = window.setTimeout(() => (idling = requestIdleCallback(work, { timeout: 2000 })), ms)
  }
  createEffect(() => {
    readRev()
    const has = !!view()
    // (The first reading, and a page gone: at once.)
    if (!has || !basis) {
      clearTimeout(settling)
      const held = sliding
      sliding = false
      work()
      sliding = held
    } else settle(REST)
  })
  const slid = () => {
    if (!sliding) return
    sliding = false
    settle(REST)
  }
  onMount(() => {
    window.addEventListener("pointerup", slid)
    window.addEventListener("pointercancel", slid)
  })
  onCleanup(() => {
    clearTimeout(settling)
    if (idling) cancelIdleCallback(idling)
    window.removeEventListener("pointerup", slid)
    window.removeEventListener("pointercancel", slid)
  })
  /** Under their headings, in the headings' order; a heading shows its first few. */
  const FEW = 5
  const sugGroups = createMemo(() => {
    const w = words()
    const by = new Map<string, Suggestion[]>()
    for (const x of suggestions()) {
      const text = `${x.title} ${x.names.join(" ")}`.toLowerCase()
      if (tab() === "suggestions" && !w.every((y) => text.includes(y))) continue
      by.set(x.group, [...(by.get(x.group) ?? []), x])
    }
    return [...GROUPS.filter((g) => by.has(g)), ...[...by.keys()].filter((g) => !GROUPS.includes(g))].map((title) => ({ title, all: by.get(title)! }))
  })
  const sugFound = () => sugGroups().reduce((n, g) => n + g.all.length, 0)
  const [wide, setWide] = createSignal<ReadonlySet<string>>(new Set())
  /** The suggestions picked for the agent, by id; and those it was told. */
  const [picked, setPicked] = createSignal<ReadonlySet<string>>(new Set())
  const [said, setSaid] = createSignal<ReadonlySet<string>>(new Set())
  const toSay = () => suggestions().filter((x) => picked().has(x.id) && !said().has(x.id))
  const pick = (id: string) => {
    const next = new Set(picked())
    if (!next.delete(id)) next.add(id)
    setPicked(next)
  }

  const token = () => byName().get(chosen() ?? "")
  const isChosen = createSelector(chosen)
  /** Where an edit of the chosen variable goes. */
  const at = (): At => {
    const t = token(), a = aimed()
    if (!t) return "root"
    if (a && a.name === t.name && (a.at === "root" ? !t.where.some((w) => w.on) : a.at < t.where.length)) return a.at
    return firstAt(t)
  }
  const slot = (): ReturnType<typeof slotOf> => {
    const t = token()
    return t ? slotOf(t, at()) : { at: "root", value: "" }
  }
  /** A written value as a colour: another variable's, when it refers to one. */
  const lchOfText = (t: Token, text: string): Lch | null => {
    const other = byName().get(aliasName(text) ?? "")
    return other ? lchOf(other) : lchOfCss(wrap(t, text))
  }
  /** …and as CSS the window can draw (its engine has none of the page's variables). */
  const paintOf = (t: Token, text: string): string => {
    const other = byName().get(aliasName(text) ?? "")
    return other ? cssOf(other) : text.includes("var(") ? "transparent" : wrap(t, text)
  }
  /** The colour at a place: the page's reading where it gave one. */
  const lchAt = (t: Token, a: At): Lch | null => {
    const w = a === "root" ? undefined : t.where[a]
    if (!w) return lchOf(t)
    // (What is in effect is what the variable comes to; not when the page's own rule holds it.)
    if (w.on && !t.held) return lchOf(t)
    if (w.set === undefined && w.lch) return w.lch
    return lchOfText(t, w.set ?? w.value)
  }
  /** The variable this place refers to and nothing else (`var(--other)`), when it is listed. */
  const refers = () => {
    const t = token(), s = slot()
    // (As it was before a value was set here: said for as long as the variable is shown, so that
    // nothing over the sliders comes or goes with the first value they send.)
    return t ? byName().get(aliasName(s.was ?? s.value) ?? "") : undefined
  }
  /** What a written value leads to: through the variables it refers to, the first that is none. */
  const literal = (text: string): string => {
    for (let i = 0; i < 8; i++) {
      const other = byName().get(aliasName(text) ?? "")
      if (!other) break
      text = written(other)
    }
    return text
  }
  /** What the picker has to say of the colour's gamut: said at the column's foot. */
  const [gamut, setGamut] = createSignal("")
  /** No rule of its own is in effect on the root element: a value can still be set there. */
  const rootRow = () => {
    const t = token()
    return !!t && !t.where.some((w) => w.on) && (!t.local || t.set !== undefined || !t.where.length)
  }
  const pairsOf = createMemo(() => {
    const t = token()
    if (!t || t.kind !== "colour") return []
    const out: Array<{ other: Token; role: "fg" | "bg" }> = []
    for (const p of view()?.pairs ?? []) {
      if (p.fg !== t.name && p.bg !== t.name) continue
      const other = byName().get(p.fg === t.name ? p.bg : p.fg)
      if (other && other !== t && lchOf(other)) out.push({ other, role: p.fg === t.name ? "fg" : "bg" })
      if (out.length === 5) break
    }
    return out
  })

  // A value set: the page's at the next frame (a slider says sixty a second, the page one), and
  // the next one only once the page has done with the last: a page that takes thirty
  // milliseconds to restyle for a variable was sent sixty a second, and fell further behind the
  // hand the longer the drag. What is set meanwhile waits here, the newest value of each.
  const waiting = new Map<string, TokensAct>()
  let frame = 0, asked = false, gone = false
  const flush = () => {
    frame = 0
    if (asked || !waiting.size) return
    for (const act of waiting.values()) send(act)
    waiting.clear()
    asked = true
    // (Answered after the values, which the page takes in order; or by no one, in a second.)
    void dockPing("tokens").then(() => {
      asked = false
      if (waiting.size && !gone) frame ||= requestAnimationFrame(flush)
    })
  }
  /** A value that is what the rule already writes (a step up and one down, the old value typed
   *  again, a slider brought back): no change, and nothing to tell. The same text, or for a
   *  colour the same colour in the same notation (`oklch(0.570 0.190 145)` for `oklch(0.57 0.19 145)`). */
  const noChange = (name: string, value: string, where: At) => {
    const t = byName().get(name)
    if (!t || !value) return false
    const w = where === "root" ? undefined : t.where[where]
    const was = where === "root" ? t.was : (w?.was ?? w?.value)
    if (was === undefined || (where === "root" ? t.set === undefined : false)) return false
    // (Space within quotes is the string's own; and a letter's case may be what is meant: a
    // name written `RED` is another animation's than `red`, whatever colour both read as.)
    const flat = (x: string) => (/["']/.test(x) ? x.trim() : x.replace(/\s+/g, " ").trim())
    if (flat(was) === flat(value)) return true
    if (flat(was).toLowerCase() === flat(value).toLowerCase()) return false
    if (t.kind !== "colour" || notationOf(was) !== notationOf(value)) return false
    const a = lchOfText(t, was), b = lchOfText(t, value)
    return !!a && !!b && Math.abs(a[0] - b[0]) < 5e-5 && Math.abs(a[1] - b[1]) < 5e-5 && Math.abs(a[3] - b[3]) < 5e-4 && (a[1] < 2e-4 || Math.abs(((a[2] - b[2] + 540) % 360) - 180) < 5e-3)
  }
  const set = (name: string, value: string, where: At) => {
    if (noChange(name, value, where)) value = ""
    waiting.set(`${name}\n${where}`, { type: "set", name, value, ...(where === "root" ? {} : { scope: where }) })
    frame ||= requestAnimationFrame(flush)
  }
  // (The view shut with values still waiting for the page's answer: they go, the last word said.)
  onCleanup(() => {
    cancelAnimationFrame(frame)
    gone = true
    if (asked) for (const act of waiting.values()) send(act)
  })

  const changes = createMemo(() => {
    lines()
    editRev()
    if (!editedByToken.size) return []
    if (editedByToken.size === 1) return editedByToken.values().next().value!.list
    return [...editedByToken.values()].sort((a, b) => a.index() - b.index()).flatMap((x) => x.list)
  })
  const unsent = createMemo(() => changes().filter((c) => told().get(c.key) !== c.to))

  /** One change, as the agent is told it: the rule it is for, and the others to leave alone. */
  const lineOf = (c: Change) => {
    const code = (s: string) => `\`${s}\``
    const where = c.scope !== undefined ? ` in ${code(c.scope)}` : c.t.where.length ? " on the root element (none of its rules is in effect there)" : " (no rule I could read declares it)"
    const others = c.t.where.filter((w, i) => i !== c.at && w.set === undefined)
    const leave = others.length ? ` (leave ${others.slice(0, 4).map((w) => `${code(w.scope)} ${code(w.value)}`).join(", ")}${others.length > 4 ? ` and ${others.length - 4} more` : ""} as ${others.length === 1 ? "it is" : "they are"})` : ""
    // A reference made a value: the value is what is meant, unless it is exactly another
    // variable's colour (then that one is).
    const ref = aliasName(c.from)
    let own = ""
    if (ref && !aliasName(c.to)) {
      // (The palette's variable that is exactly that colour in that rule: ds-suggest.ts.)
      const lch = c.t.kind === "colour" ? lchOfText(c.t, c.to) : null
      const step = lch ? stepFor(unwrap(view())?.tokens ?? [], lch, c.scope, c.t.bare, c.t.name) : undefined
      own = step ? ` (that is ${code(step.name)}: write ${code(`var(${step.name})`)})` : ` (a value of its own now, no longer a reference: leave ${code(ref)} as it is)`
    }
    return `- ${code(c.t.name)}${where}: ${code(c.from)} → ${code(c.to)}${own}${leave}`
  }
  function tell(words = "", pictures: PromptFile[] = []) {
    const list = unsent(), more = toSay()
    if (!list.length && !more.length) return
    const parts: string[] = words.trim() ? [words.trim()] : []
    if (list.length)
      parts.push(
        `Change ${list.length === 1 ? "this CSS variable" : "these CSS variables"} in the code. I set ${list.length === 1 ? "it" : "them"} on the live page at ${state.page.url}; make the source say the same, each in the rule named and no other.\n\n${list.map(lineOf).join("\n")}`,
      )
    if (more.length) parts.push(`${list.length ? "Also, about" : "About"} the design tokens of ${state.page.url}, as its stylesheets have them:\n\n${more.map((x) => `- ${x.say}`).join("\n")}`)
    setError("")
    return b42.invoke("send", parts.join("\n\n"), pictures).then(
      () => {
        setTold(new Map([...told(), ...list.map((c) => [c.key, c.to] as const)]))
        setSaid(new Set([...said(), ...more.map((x) => x.id)]))
      },
      (err) => {
        setError(message(err))
        throw err
      },
    )
  }
  const choose = (name: string | undefined, where?: At) => {
    setChosen(name)
    setAimed(name !== undefined && where !== undefined ? { name, at: where } : undefined)
    if (name !== undefined) setCursor(name)
  }
  /** What waits to go: each changed value, then each suggestion added. It goes from the panel's
   *  message box (store.ts, offerPending), with what is typed there. */
  // (A chip that says the same is the same one: the list is made again when anything read has
  // changed, or the suggestions are worked out again, and a chip made again would drop the keys
  // that are on it.)
  let chips = new Map<string, PendingItem>()
  const items = createMemo((): PendingItem[] => {
    const now: PendingItem[] = [
      ...unsent().map((c) => ({
        id: c.key,
        // (A colour's chip draws the colour: its name is enough beside it, and several fit a row.)
        label: `${c.t.name}${c.t.kind === "colour" ? "" : `: ${c.to}`}${c.scope !== undefined && c.t.where.length > 1 ? ` · ${c.scope}` : ""}`,
        title: `${c.t.name}${c.scope !== undefined ? ` in ${c.scope}` : ""}: ${c.from} → ${c.to}`,
        ...(c.t.kind === "colour" ? { swatch: paintOf(c.t, c.to) } : {}),
        remove: () => set(c.t.name, "", c.at),
        removeLabel: `Put back ${c.t.name}`,
        open: () => choose(c.t.name, c.at),
      })),
      ...toSay().map((x) => ({ id: x.id, label: x.short, title: x.title, ...(x.swatches[0] ? { swatch: x.swatches[0] } : {}), remove: () => pick(x.id) })),
    ]
    const next = new Map<string, PendingItem>()
    const out = now.map((item) => {
      const says = `${item.id}\n${item.label}\n${item.title}\n${item.swatch}`
      const one = chips.get(says) ?? item
      next.set(says, one)
      return one
    })
    chips = next
    return out
  })
  offerPending({ key: "ds", pictures: true, items, send: (words, _background, pictures) => tell(words, pictures) })
  const canTell = () => state.connection.status === "online" && !!state.session

  // ── the keys: the list is one stop of Tab, the arrows move in it ───────────────────────────────
  let list!: HTMLDivElement
  let detail!: HTMLElement
  let head!: HTMLElement
  /** The variable the arrows are on: the list's one tab stop. Moving it chooses nothing. */
  const [cursor, setCursor] = createSignal<string>()
  const stop = createMemo(() => {
    const names = new Set(shown().map((t) => t.name))
    for (const name of [cursor(), chosen()]) if (name !== undefined && names.has(name)) return name
    // (The first as it is drawn: a ramp's step before a card.)
    for (const s of sections) {
      const d = s.data()
      const first = d.ramps[0]?.tokens[0] ?? (s.kind === "colour" ? d.rest[0] : d.list[0])
      if (first) return first.name
    }
    return undefined
  })
  const isStop = createSelector(stop)
  const inList = (name: string | undefined) => (name === undefined ? null : list.querySelector<HTMLElement>(`[data-token="${CSS.escape(name)}"]`))
  /** The one above or below: of the nearest line of them that way, the nearest across. */
  const across = (all: HTMLElement[], i: number, dir: 1 | -1) => {
    const r = all[i]!.getBoundingClientRect(), x = r.left + r.width / 2
    let best: HTMLElement | undefined, far = Infinity, line: number | undefined
    for (let j = i + dir; j >= 0 && j < all.length && Math.abs(j - i) <= 96; j += dir) {
      const b = all[j]!.getBoundingClientRect()
      if (dir > 0 ? b.top < r.bottom - 1 : b.bottom > r.top + 1) continue
      if (line === undefined) line = b.top
      else if (Math.abs(b.top - line) > 1) break
      const d = Math.abs(b.left + b.width / 2 - x)
      if (d < far) (far = d), (best = all[j])
    }
    return best
  }
  /** Into the column: to a colour's first slider, to the Value field of anything else. */
  const intoDetail = () =>
    queueMicrotask(() => {
      const to = detail.querySelector<HTMLInputElement>('.ds-slider input[type="range"]') ?? detail.querySelector<HTMLInputElement>(".ds-value")
      to?.focus()
      if (to?.type !== "range") to?.select()
    })
  /** (A list with nothing in it to take the keys: Find, over it.) */
  const backToList = () => (inList(chosen()) ?? inList(stop()) ?? list.querySelector<HTMLElement>("button") ?? head.querySelector<HTMLElement>(".ds-find input"))?.focus()
  /** Another variable, chosen from the column (the one this refers to, one it is used with): the
   *  keys go where Enter on a swatch puts them. What was pressed is gone with the one it was in. */
  const go = (name: string) => {
    choose(name)
    intoDetail()
  }
  // A control that goes with what it did (a Put back whose row goes too, anything the page's
  // answer takes away) would leave the keys on nothing: they are put on the column's first
  // control, or back in the list when the column has emptied.
  let keysOn: HTMLElement | undefined
  createEffect(() => {
    const t = token()
    chosen()
    at()
    if (t) {
      void t.set
      void t.kind
      void t.bare
      void t.local
      void t.value
      void t.lch
      for (const w of t.where) {
        void w.set
        void w.value
        void w.on
      }
      refers()
      pairsOf()
    }
    if (!keysOn) return
    queueMicrotask(() => {
      const was = keysOn
      if (!was || was.isConnected || (document.activeElement && document.activeElement !== document.body)) return
      keysOn = undefined
      if (token()) (detail.querySelector<HTMLElement>('.ds-slider input[type="range"]') ?? detail.querySelector<HTMLElement>(".ds-value"))?.focus()
      else backToList()
    })
  })
  const listKey = (e: KeyboardEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-token]")
    if (!el || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault()
      choose(el.dataset.token)
      return intoDetail()
    }
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return
    e.preventDefault()
    const every = [...list.querySelectorAll<HTMLElement>("[data-token]")], i = every.indexOf(el)
    const to = e.key === "ArrowRight" ? every[i + 1] : e.key === "ArrowLeft" ? every[i - 1] : e.key === "Home" ? every[0] : e.key === "End" ? every.at(-1) : across(every, i, e.key === "ArrowDown" ? 1 : -1)
    if (!to) return
    setCursor(to.dataset.token)
    to.focus()
  }
  const close = () => {
    backToList()
    choose(undefined)
  }
  // A narrow view: the column lies over the list's foot as a sheet. The list is told its height,
  // so that it scrolls clear of it, and what is chosen is brought out from under it.
  const sheet = () => getComputedStyle(detail).position === "absolute"
  onMount(() => {
    const body = detail.parentElement!
    let told = 0
    // (Said a frame later: what is said changes the column's own padding, which is seen here again.)
    const tell = () => {
      told = 0
      body.style.setProperty("--sheet", `${sheet() && token() ? detail.offsetHeight : 0}px`)
      // (The room kept for the column's scrollbar, where a scrollbar takes any: ds-space.css.)
      if (detail.offsetWidth) body.style.setProperty("--bar", `${detail.offsetWidth - detail.clientWidth}px`)
    }
    const seen = new ResizeObserver(() => (told ||= requestAnimationFrame(tell)))
    seen.observe(detail)
    onCleanup(() => {
      seen.disconnect()
      cancelAnimationFrame(told)
    })
  })
  createEffect(
    on(chosen, (name) => {
      if (name === undefined) return
      requestAnimationFrame(() => {
        if (!sheet()) return
        detail.parentElement!.style.setProperty("--sheet", `${detail.offsetHeight}px`)
        inList(name)?.scrollIntoView({ block: "nearest" })
      })
    }),
  )
  /** The rules under "Declared in" are one stop of Tab: up and down go to the next and choose it. */
  const whereKey = (e: KeyboardEvent & { currentTarget: HTMLElement }) => {
    if (!(e.target instanceof HTMLElement) || !e.target.matches("button.ds-where-pick") || e.altKey || e.ctrlKey || e.metaKey) return
    const picks = [...e.currentTarget.querySelectorAll<HTMLElement>("button.ds-where-pick")], i = picks.indexOf(e.target)
    const to = e.key === "ArrowDown" || e.key === "ArrowRight" ? picks[(i + 1) % picks.length] : e.key === "ArrowUp" || e.key === "ArrowLeft" ? picks[(i + picks.length - 1) % picks.length] : e.key === "Home" ? picks[0] : e.key === "End" ? picks.at(-1) : undefined
    if (!to) return
    e.preventDefault()
    to.click()
    to.focus()
  }
  /** After a rule's Put back (the button goes with what it put back): the keys stay on its row. */
  const afterPutBack = (from: HTMLElement) => (from.closest(".ds-where-row")?.querySelector<HTMLElement>("button.ds-where-pick") ?? detail.querySelector<HTMLElement>(".ds-value"))?.focus()

  // ── the Value field ───────────────────────────────────────────────────────────────────────────
  const [refused, setRefused] = createSignal("")
  createEffect(on(() => [chosen(), at()], () => setRefused(""), { defer: true }))
  /** What is typed is set, unless the variable is a colour and this is none: a value the page
   *  cannot read would only take the colour away. */
  /** The text last refused, and whether the refusal was on leaving the field (not seen yet). */
  let refusedText = "", unseen = false
  // The field says the value, but not over what is being typed into it: a value that comes
  // meanwhile (a slider's own of a moment ago, another view's, the page's) would take the typing
  // away, or be typed onto. It is shown when the typing is given up (Escape) or the field left.
  // `valueShown`: what the field last said itself, or this view last wrote from it; `valueSent`:
  // a value written from it and not yet come back (older ones on their way are not shown over it).
  let valueEl: HTMLInputElement | undefined
  let valueShown = "", valueFor = "", valueSent: string | undefined, valueWait = 0
  const showValue = () => {
    const el = valueEl
    clearTimeout(valueWait)
    valueSent = undefined
    if (!el) return
    const whole = document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length
    valueShown = slot().value
    if (el.value === valueShown) return
    el.value = valueShown
    if (whole) el.select()
  }
  /** The field has the keys and says something else than it last said or wrote: it is being typed in. */
  const typedOn = () => !!valueEl && document.activeElement === valueEl && valueEl.value !== valueShown
  /** What was written is waited for no longer, and the field is left as it is. */
  const heard = () => {
    clearTimeout(valueWait)
    valueSent = undefined
  }
  const valueField = (el: HTMLInputElement) => {
    valueEl = el
    valueFor = ""
    createEffect(() => {
      const id = `${chosen()}\n${at()}`, value = slot().value
      if (id === valueFor) {
        if (valueSent !== undefined && value !== valueSent) return
        // (Typed on since it was written: the value that comes back is not said over the typing.)
        if (typedOn()) return void heard()
      }
      valueFor = id
      showValue()
    })
    onCleanup(() => {
      clearTimeout(valueWait)
      if (valueEl === el) valueEl = undefined
    })
  }
  /** A value written from the field: the field keeps saying it until the page does. */
  const sendValue = (el: HTMLInputElement, name: string, v: string, where: At) => {
    valueShown = el.value
    valueSent = v
    clearTimeout(valueWait)
    // (Not for good: a page that makes something else of it is believed.)
    valueWait = window.setTimeout(() => (typedOn() ? heard() : showValue()), 1500)
    set(name, v, where)
  }
  const typeValue = (el: HTMLInputElement, leaving = false) => {
    const t = token()
    if (!t) return
    const s = slot(), v = el.value.trim()
    if (v === s.value) return showValue(), setRefused("")
    if (v && t.kind === "colour" && !CSS.supports("color", wrap(t, v))) {
      // (The text stays, to be put right; said again on leaving, it is no news.)
      unseen = leaving && !(refused() && v === refusedText)
      refusedText = v
      return setRefused(t.bare ? `Not a colour's numbers, as ${t.bare.fn}() takes them. Nothing is set.` : "Not a colour CSS can read. Nothing is set.")
    }
    setRefused("")
    // (Emptied: what was is put back, and said when it comes.)
    if (v) sendValue(el, t.name, v, s.at)
    else if (s.was !== undefined) (valueShown = el.value), set(t.name, v, s.at)
    // (Emptied where nothing was set: there is nothing to put back, and the value is said again.)
    else showValue()
  }
  /** What is typed and not taken is given up: the field says the value again. */
  const untype = (_el: HTMLInputElement) => {
    showValue()
    setRefused("")
  }
  /** A size, a number or a time that is one number (and a unit): up and down step it by one, ten
   *  with Shift, a tenth with Alt, the unit kept, and the page has it at its next frame. */
  const stepValue = (e: KeyboardEvent & { currentTarget: HTMLInputElement }) => {
    const t = token(), el = e.currentTarget
    if (!t || e.ctrlKey || e.metaKey || !["size", "number", "time"].includes(t.kind)) return false
    const m = /^(-?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/i.exec(el.value.trim())
    if (!m) return false
    e.preventDefault()
    // (A size with no unit is no length, or 0: a step would write one the page cannot read.)
    if (!m[2] && t.kind === "size") return false
    // (A number with no unit, a line height or a weight's factor: by a tenth, one, a hundredth.)
    const fine = !m[2] && t.kind === "number" ? 0.1 : 1
    const by = (e.key === "ArrowUp" ? 1 : -1) * fine * (e.shiftKey ? 10 : e.altKey ? 0.1 : 1)
    el.value = `${Number((Number(m[1]) + by).toFixed(4))}${m[2]}`
    setRefused("")
    // (Against the value on its way too: a step back to what the page still says is a step.)
    if (el.value !== (valueSent ?? slot().value)) sendValue(el, t.name, el.value, slot().at)
    el.select()
    return true
  }

  const Swatch = (p: { t: Token; label: string; class?: string }) => (
    <button
      type="button"
      class={`ds-swatch ${p.class ?? ""}`}
      classList={{ on: isChosen(p.t.name), set: edited(p.t) }}
      style={{ "--c": cssOf(p.t), color: inkOn(lchOf(p.t)) }}
      title={`${p.t.name}: ${p.t.value}`}
      data-token={p.t.name}
      tabindex={isStop(p.t.name) ? 0 : -1}
      aria-label={p.t.name}
      aria-pressed={isChosen(p.t.name)}
      onClick={() => choose(p.t.name)}
    >
      <span class="ds-swatch-label">{p.label}</span>
    </button>
  )
  const Row = (p: { t: Token; children?: any }) => (
    <button type="button" class="ds-row" classList={{ on: isChosen(p.t.name), set: edited(p.t) }} data-token={p.t.name} tabindex={isStop(p.t.name) ? 0 : -1} aria-pressed={isChosen(p.t.name)} onClick={() => choose(p.t.name)}>
      <span class="ds-row-name" title={p.t.name}>
        {p.t.name}
      </span>
      {p.children}
      <span class="ds-row-value" title={written(p.t)}>
        {written(p.t)}
      </span>
    </button>
  )
  /** What a suggestion is about, drawn: one colour; two side by side and touching, so that a hair
   *  between them shows; a pair that is read together, the text's colour on the ground's. */
  const SugSwatches = (p: { x: Suggestion }) => (
    <Show
      when={p.x.id.startsWith("contrast ") && p.x.swatches.length === 2}
      fallback={
        <span class="ds-sug-swatches" classList={{ two: p.x.swatches.length === 2 }}>
          <For each={p.x.swatches.slice(0, 2)}>{(c) => <i style={{ "--c": c }} />}</For>
        </span>
      }
    >
      <span class="ds-sug-swatches">
        <i class="aa" style={{ "--c": p.x.swatches[1], color: p.x.swatches[0] }}>
          Aa
        </i>
      </span>
    </Show>
  )

  return (
    <div class="ds-view">
    <section class="ds" aria-label="Design system">
      <header class="ds-head" ref={head}>
        <h2 class="ds-title">
          Design system
          <Show when={view()}>
            <span class="ds-count">
              {all().length}
              {view()!.partial ? "+" : ""} variables
            </span>
          </Show>
        </h2>
        <div class="devices ds-tabs" role="radiogroup" aria-label="Show">
          <button type="button" role="radio" class="device" aria-checked={tab() === "variables"} onClick={() => show("variables")}>
            Variables
          </button>
          <button type="button" role="radio" class="device" aria-checked={tab() === "suggestions"} onClick={() => show("suggestions")}>
            Suggestions
            <Show when={suggestions().length}>
              {/* (What the list shows: with something looked for among them, how many of them it is.) */}
              <span class="ds-count">{tab() === "suggestions" && words().length ? `${sugFound()} of ${suggestions().length}` : suggestions().length}</span>
            </Show>
          </button>
        </div>
        <label class="ds-find">
          <Icon name="search" />
          <input
            type="search"
            placeholder={tab() === "suggestions" ? "Find a suggestion" : "Find a variable"}
            aria-label={tab() === "suggestions" ? "Find a suggestion" : "Find a variable"}
            value={typed()}
            onInput={(e) => find(e.currentTarget.value)}
            onKeyDown={(e) => {
              // Enter or down: to the first of what is found (looked for now, not a moment later).
              if ((e.key !== "Enter" && e.key !== "ArrowDown") || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return
              e.preventDefault()
              findNow(e.currentTarget.value)
              const to = tab() === "suggestions" ? (list.querySelector<HTMLElement>(".ds-sug .icon-btn") ?? list.querySelector<HTMLElement>(".ds-sug button")) : list.querySelector<HTMLElement>("[data-token]")
              if (!to) return
              if (to.dataset.token !== undefined) setCursor(to.dataset.token)
              to.focus()
            }}
          />
        </label>
        <button type="button" class="icon-btn" aria-label="Read the page again" title={reading() ? "Reading the page…" : "Read the page again"} aria-busy={reading()} onClick={readAgain}>
          <Icon name={reading() ? "spinner" : "reload"} />
        </button>
        {/* With the panel shut there is no message box to send from: sent from here, without words. */}
        <Show when={!composerUp() && items().length}>
          <button type="button" class="btn primary" disabled={!canTell()} title={canTell() ? "Send to the agent, which writes it into the code. Open the panel to add words" : "No agent to tell"} onClick={() => void tell()?.catch(() => {})}>
            <Icon name="send" />
            Send · {items().length}
          </button>
        </Show>
      </header>
      <Show when={error()}>
        <p class="form-error ds-error">{error()}</p>
      </Show>
      <div class="ds-body">
        <div class="ds-list" ref={list} aria-busy={reading()} onKeyDown={listKey}>
          <Show when={tab() === "suggestions" && view()}>
            <Show when={suggestions().length} fallback={<p class="ds-empty">Nothing to suggest: no value is written out where a variable would say it.</p>}>
              <Show when={!sugGroups().length}>
                <p class="ds-empty">No suggestion says that.</p>
              </Show>
              <For each={sugGroups()}>
                {(g) => (
                  <section class="ds-section">
                    <h3 class="ds-section-title">
                      {g.title} <span class="ds-count">{g.all.length}</span>
                    </h3>
                    <ul class="ds-sugs">
                      <For each={wide().has(g.title) ? g.all : g.all.slice(0, FEW)}>
                        {(x) => (
                          <li class="ds-sug" data-sug={x.id} classList={{ picked: picked().has(x.id) }}>
                            <SugSwatches x={x} />
                            <div class="ds-sug-words">
                              <p class="ds-sug-title">{x.title}</p>
                              <Show when={x.names.length} fallback={<p class="ds-sug-detail">{x.detail}</p>}>
                                <p class="ds-sug-detail">
                                  <For each={x.names.slice(0, 12)}>
                                    {(n) => (
                                      <button type="button" class="ds-sug-name" onClick={() => choose(n)}>
                                        {n}
                                      </button>
                                    )}
                                  </For>
                                  <Show when={x.names.length > 12}>
                                    <span>+{x.names.length - 12} more</span>
                                  </Show>
                                  <Show when={x.id.startsWith("use ")}>
                                    <span>{x.detail}</span>
                                  </Show>
                                </p>
                              </Show>
                            </div>
                            <Show when={!said().has(x.id)} fallback={<span class="ds-sug-sent">Sent</span>}>
                              <button
                                type="button"
                                class="icon-btn"
                                aria-pressed={picked().has(x.id)}
                                aria-label={picked().has(x.id) ? "Take out of what is sent" : "Add to what is sent"}
                                title={picked().has(x.id) ? "Take out of what is sent" : "Add to what is sent"}
                                onClick={() => pick(x.id)}
                              >
                                <Icon name={picked().has(x.id) ? "check" : "plus"} />
                              </button>
                            </Show>
                          </li>
                        )}
                      </For>
                    </ul>
                    <Show when={g.all.length > FEW}>
                      <button type="button" class="text-btn ds-more" onClick={() => setWide((w) => { const n = new Set(w); if (!n.delete(g.title)) n.add(g.title); return n })}>
                        {wide().has(g.title) ? "Show fewer" : `Show all ${g.all.length}`}
                      </button>
                    </Show>
                  </section>
                )}
              </For>
            </Show>
          </Show>
          <Show when={!view()}>
            <p class="ds-empty">Reading the page's stylesheets…</p>
          </Show>
          <Show when={tab() === "variables"}>
          <Show when={view() && !all().length}>
            <div class="ds-empty">
              <p class="chat-empty-lead">This page declares no variables.</p>
              <p>
                Its stylesheets set no custom properties (<code>--name</code>).
                {view()!.unread ? ` ${view()!.unread} of them ${view()!.unread === 1 ? "is" : "are"} from another address and can't be read.` : ""}
              </p>
            </div>
          </Show>
          <Show when={all().length && !shown().length}>
            <p class="ds-empty">Nothing is called that.</p>
          </Show>
          <For each={sections}>
            {(s) => (
              <Show when={s.data().list.length}>
              <section class="ds-section">
                <h3 class="ds-section-title">
                  {s.title} <span class="ds-count">{s.data().list.length}</span>
                </h3>
                <Show
                  when={s.kind === "colour"}
                  fallback={
                    <div class="ds-rows">
                      <For each={s.data().list}>
                        {(t) => (
                          <Row t={t}>
                            <Show when={s.kind === "size"}>
                              <span class="ds-bar">
                                <i style={{ width: Number.isFinite(t.size) ? `${Math.max(1, t.size!)}px` : "0" }} />
                              </span>
                              <span class="ds-row-px">{t.size !== undefined && !/^-?[\d.]+px$/.test(t.value) ? `${Number(t.size.toFixed(2))} px` : ""}</span>
                            </Show>
                            <Show when={s.kind === "shadow"}>
                              <span class="ds-shadow">
                                <i style={{ "box-shadow": t.value }} />
                              </span>
                            </Show>
                            <Show when={s.kind === "font"}>
                              <span class="ds-font" style={{ "font-family": t.value }}>
                                Ag
                              </span>
                            </Show>
                          </Row>
                        )}
                      </For>
                    </div>
                  }
                >
                  <For each={s.data().ramps}>
                    {(f) => (
                      <div class="ds-ramp">
                        <span class="ds-ramp-name">{f.base}</span>
                        <div class="ds-ramp-steps">
                          <For each={f.tokens}>{(t) => <Swatch t={t} label={stepOf(t, f.base)} class="step" />}</For>
                        </div>
                      </div>
                    )}
                  </For>
                  <div class="ds-cards">
                    <For each={s.data().rest}>
                      {(t) => (
                        // The whole card chooses, its name and value as its swatch does; the
                        // swatch is the one control (and takes the keys, as it does when pressed).
                        <div
                          class="ds-card"
                          onClick={(e) => {
                            if ((e.target as HTMLElement).closest(".ds-swatch")) return
                            choose(t.name)
                            e.currentTarget.querySelector<HTMLElement>(".ds-swatch")?.focus({ preventScroll: true })
                          }}
                        >
                          <Swatch t={t} label="" />
                          <span class="ds-card-name" title={t.name}>
                            {t.name}
                          </span>
                          <span class="ds-card-value" title={written(t)}>
                            {written(t)}
                          </span>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </section>
              </Show>
            )}
          </For>
          </Show>
          <Show when={view()?.unread && all().length}>
            <p class="ds-note ds-foot">
              {view()!.unread} {view()!.unread === 1 ? "stylesheet is" : "stylesheets are"} from another address: what {view()!.unread === 1 ? "it declares" : "they declare"} is listed with no rule to name.
            </p>
          </Show>
        </div>
        {/* The column is there before anything is chosen: choosing never moves what is under the
            pointer. (A narrow view has no room for it: there it lies over the list's foot.) */}
        <aside
          class="ds-detail"
          classList={{ empty: !token() }}
          ref={detail}
          aria-label={token()?.name ?? "The chosen variable"}
          onKeyDown={(e) => {
            if (e.key !== "Escape" || !token()) return
            e.preventDefault()
            // (A sheet over the list is put away; the column stays, and the keys go back to the list.)
            if (sheet()) close()
            else backToList()
          }}
          onPointerDown={(e) => (sliding = e.target instanceof HTMLInputElement && e.target.type === "range")}
          onFocusIn={(e) => (keysOn = e.target as HTMLElement)}
          onFocusOut={(e) => {
            // (Left for somewhere else, or for nothing by a press on no control: not lost. One taken
            // away with the keys on it says it has lost them while it is still there: asked a
            // moment later, when it is gone.)
            const from = e.target as HTMLElement
            queueMicrotask(() => {
              if (from.isConnected && keysOn === from) keysOn = undefined
            })
          }}
        >
          <Show
            when={token()}
            fallback={
              <div class="ds-detail-none">
                <p class="chat-empty-lead">Choose a variable</p>
                <p>Its value, the rules that declare it, and what it is used with.</p>
              </div>
            }
          >
            {(t) => (
              <>
                <header class="ds-detail-head">
                  <h3 class="ds-detail-name">{t().name}</h3>
                  <button type="button" class="icon-btn" aria-label="Close" title="Close" onClick={close}>
                    <Icon name="close" />
                  </button>
                </header>
                <p class="ds-detail-facts">
                  {t().uses ? `Used by ${t().uses} ${t().uses === 1 ? "rule" : "rules"}` : "No rule uses it"}
                  {t().local ? " · a component's own" : ""}
                </p>
                <div class="ds-detail-main">
                  <Show when={refers()}>
                    {(other) => (
                      <div class="ds-refers">
                        {/* Both are laid out, one shown: the notice is as tall with either. */}
                        <p class="ds-refers-words">
                          <span aria-hidden={slot().was !== undefined} classList={{ off: slot().was !== undefined }}>
                            Refers to <code>{other().name}</code>. Changed here, it becomes a value of its own.
                          </span>
                          <span aria-hidden={slot().was === undefined} classList={{ off: slot().was === undefined }}>
                            Was a reference to <code>{other().name}</code>; now a value of its own.
                          </span>
                        </p>
                        <button type="button" class="btn" title={`${other().uses} ${other().uses === 1 ? "rule uses" : "rules use"} ${other().name}`} onClick={() => go(other().name)}>
                          Change {other().name}
                        </button>
                      </div>
                    )}
                  </Show>
                  <Show when={t().kind === "colour" && lchAt(t(), at())}>
                    {(lch) => (
                      <Picker
                        id={`${t().name}\n${at()}`}
                        value={slot().value}
                        lch={lch()}
                        was={slot().was}
                        wasPaint={slot().was !== undefined ? paintOf(t(), slot().was!) : undefined}
                        bare={t().bare}
                        noted={literal(slot().value)}
                        wasNoted={slot().was !== undefined ? literal(slot().was!) : undefined}
                        onGamut={setGamut}
                        pairs={pairsOf()}
                        onSet={(v) => set(t().name, v, at())}
                        onChoose={go}
                      />
                    )}
                  </Show>
                  <label class="ds-field">
                    <span class="ds-field-name">
                      Value
                      <Show when={slot().scope !== undefined && t().where.length > 1}>
                        {" in "}
                        {/* (The rule's own name, as it is written: one line, the whole of it on hover.) */}
                        <span class="ds-field-scope" title={slot().scope}>
                          {slot().scope}
                        </span>
                      </Show>
                    </span>
                    <input
                      class="input ds-value"
                      spellcheck={false}
                      autocomplete="off"
                      aria-invalid={!!refused()}
                      ref={valueField}
                      onInput={() => setRefused("")}
                      onChange={(e) => typeValue(e.currentTarget, document.activeElement !== e.currentTarget || !document.hasFocus())}
                      onBlur={(e) => {
                        // (A refusal made on the way out is left to be seen, with what was typed.)
                        if (refused()) !unseen && untype(e.currentTarget)
                        // (What came while it was typed in is said now; not over a value just written.)
                        else if (valueSent === undefined) showValue()
                        unseen = false
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          // What is being typed is given up, and nothing else: the next Escape leaves the column.
                          if (e.currentTarget.value === slot().value && !refused()) return
                          e.preventDefault()
                          e.stopPropagation()
                          untype(e.currentTarget)
                          return e.currentTarget.select()
                        }
                        if (e.key === "ArrowUp" || e.key === "ArrowDown") return void stepValue(e)
                        if (e.key !== "Enter") return
                        // (Kept in the field, its text chosen: the next value is typed over it.)
                        e.preventDefault()
                        typeValue(e.currentTarget)
                        e.currentTarget.select()
                      }}
                    />
                  </label>
                  <Show when={refused()}>
                    <p class="form-error ds-refused" role="alert">
                      {refused()}
                    </p>
                  </Show>
                  {/* (Under the sliders and the field: it comes with the first value set.) */}
                  <Show when={t().held}>
                    <p class="ds-held">
                      <Icon name="alert" />
                      The page's own rule still wins: this value is not showing.
                    </p>
                  </Show>
                  <Show when={t().registered}>
                    {(r) => (
                      <p class="ds-note">
                        Registered: <code>{r().syntax}</code>, {r().inherits ? "inherits" : "does not inherit"}
                        {r().initial !== undefined ? (
                          <>
                            , initial <code>{r().initial}</code>
                          </>
                        ) : null}
                      </p>
                    )}
                  </Show>
                  <h4 class="ds-field-name" id="ds-where-title">
                    Declared in
                  </h4>
                  <Show when={!t().where.length}>
                    <p class="ds-note">No rule this window can read declares it.</p>
                  </Show>
                  <ul class="ds-where" role={rootRow() || t().where.length > 1 ? "radiogroup" : undefined} aria-labelledby="ds-where-title" onKeyDown={whereKey}>
                    <Index each={t().where}>
                      {(w, i) => {
                        // (The rule a change goes to has the way to what it refers to over the picker.)
                        const other = () => (at() === i && refers() ? undefined : byName().get(aliasName(w().set ?? w().value) ?? ""))
                        const words = () => (
                          <>
                            <span class="ds-where-scope">
                              {w().scope}
                              {/* (Not on the rule being changed while the page's own still wins: said under the field.) */}
                              <Show when={w().on && !(t().held && (at() === i || w().set !== undefined))}>
                                <span class="ds-where-live">in effect</span>
                              </Show>
                            </span>
                            <span class="ds-where-value">{w().set ?? w().value}</span>
                            <Show when={w().set !== undefined}>
                              <span class="ds-where-was">was {w().was ?? w().value}</span>
                            </Show>
                          </>
                        )
                        return (
                          <li class="ds-where-row" classList={{ on: at() === i }}>
                            {/* One rule and no other place: nothing to choose, and no dot to choose with. */}
                            <Show when={rootRow() || t().where.length > 1} fallback={<div class="ds-where-pick only">{words()}</div>}>
                              <button type="button" class="ds-where-pick" role="radio" aria-checked={at() === i} tabindex={at() === i ? 0 : -1} title="Change this rule's value" onClick={() => setAimed({ name: t().name, at: i })}>
                                {words()}
                              </button>
                            </Show>
                            <Show when={other()}>
                              {(o) => (
                                <button type="button" class="ds-alias" aria-label={`Go to ${o().name}`} title={`Go to ${o().name}`} onClick={() => go(o().name)}>
                                  <i style={{ background: o().kind === "colour" ? cssOf(o()) : "transparent" }} />
                                  <Icon name="right" />
                                </button>
                              )}
                            </Show>
                            <Show when={w().set !== undefined}>
                              <button
                                type="button"
                                class="text-btn"
                                title={`Put back ${w().was ?? w().value}`}
                                onClick={(e) => {
                                  set(t().name, "", i)
                                  afterPutBack(e.currentTarget)
                                }}
                              >
                                Put back
                              </button>
                            </Show>
                          </li>
                        )
                      }}
                    </Index>
                    <Show when={rootRow()}>
                      <li class="ds-where-row" classList={{ on: at() === "root" }}>
                        <Show
                          when={t().where.length}
                          fallback={
                            <div class="ds-where-pick only">
                              <span class="ds-where-scope">the root element</span>
                              <span class="ds-where-value">{t().set ?? (t().value || "not set")}</span>
                              <Show when={t().set !== undefined && t().was}>
                                <span class="ds-where-was">was {t().was}</span>
                              </Show>
                            </div>
                          }
                        >
                        <button type="button" class="ds-where-pick" role="radio" aria-checked={at() === "root"} tabindex={at() === "root" ? 0 : -1} title="Set a value on the root element" onClick={() => setAimed({ name: t().name, at: "root" })}>
                          <span class="ds-where-scope">the root element</span>
                          <span class="ds-where-value">{t().set ?? (t().value || "not set")}</span>
                          <Show when={t().set !== undefined && t().was}>
                            <span class="ds-where-was">was {t().was}</span>
                          </Show>
                        </button>
                        </Show>
                        <Show when={t().set !== undefined}>
                          <button
                            type="button"
                            class="text-btn"
                            title="Put it back"
                            onClick={(e) => {
                              set(t().name, "", "root")
                              afterPutBack(e.currentTarget)
                            }}
                          >
                            Put back
                          </button>
                        </Show>
                      </li>
                    </Show>
                  </ul>
                  {/* Last: it comes and goes as the sliders move, and nothing is under it. */}
                  <Show when={t().kind === "colour" && gamut()}>
                    <p class="ds-note ds-gamut">{gamut()}</p>
                  </Show>
                </div>
              </>
            )}
          </Show>
        </aside>
      </div>
    </section>
    </div>
  )
}
