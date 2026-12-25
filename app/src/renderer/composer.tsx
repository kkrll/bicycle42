// The message box: text, pictures, the `/` and `@` menus, recall of earlier messages, and how a
// message is delivered while the agent is working.
//
// Mentions live beside the text as ranges. The textarea stays a plain textarea (selection, undo,
// IME and paste all keep working); a mirror behind it paints a tint under each `@name`, so a
// mention reads as a chip without the box becoming an editor of its own.
import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js"
import type { Mention, MentionOption, ModelInfo, PromptFile, SendOptions, SlashCommand } from "../shared/types"
import { labelText, modelLabel } from "../shared/models"
import { Icon, type IconName } from "./icons"
import { SuggestMenu, type MenuItem } from "./menu"
import { ContextMeter } from "./meter"
import {
  act,
  awayHost,
  chat,
  dockAct,
  followUp,
  isLeftOut,
  keys,
  mac,
  message,
  b42,
  offerPending,
  offline,
  pendingSources,
  setComposerReady,
  togglePending,
  setNotice,
  state,
  type FollowUp,
  type PendingSource,
} from "./store"

// ── a line of news under the box ────────────────────────────────────────────────────────────────

const [hint, setHint] = createSignal("")
let hintTimer = 0

/** Says something short under the message box for a few seconds: "Note 5 is out of the queue."
 *  Something that has to be read before acting (what /undo will take back) stays longer. */
export function announce(words: string, ms = 4000): void {
  setHint(words)
  clearTimeout(hintTimer)
  hintTimer = window.setTimeout(() => setHint(""), ms)
}

// ── model, effort ─────────────────────────────────────────────────────────────────────────

/** The open conversation's model as the agent says it (`session.model`), else the one new
 *  conversations start with: its entry in the agent's list, when it has one. */
export function currentModel(): ModelInfo | undefined {
  const c = state.session?.model ?? state.defaultModel
  return c && state.models.find((m) => m.providerID === c.providerID && m.id === c.id)
}

/** The conversation keeps its model. Only its reasoning level is adjustable here. */
function ModelPicker() {
  const info = createMemo(currentModel)
  const current = () => state.session?.model ?? state.defaultModel
  const variant = () => current()?.variant ?? ""
  const levels = () => state.session?.model ? info()?.variants ?? [] : []
  const effort = (v: string) => v ? v.charAt(0).toUpperCase() + v.slice(1) : "Default"
  const [saving, setSaving] = createSignal(false)
  const [open, setOpen] = createSignal(false)
  let trigger!: HTMLButtonElement
  let pop!: HTMLDivElement
  const label = () => {
    const name = info()?.name ?? current()?.id.split("/").pop()
    if (!name) return "Model"
    const plain = name.replace(/\s*\((recommended|default)\)\s*$/i, "").trim() || name
    return /^default$/i.test(plain) ? "Default model" : plain
  }
  const extra = createMemo(() => {
    const m = info()
    if (!m) return ""
    const l = modelLabel(m, state.models)
    return [l.provider, l.tags].filter(Boolean).join(" · ")
  })
  const help = () => {
    const m = info()
    const what = m ? labelText(modelLabel(m, state.models)) : label()
    return `Model: ${what}${levels().length ? " · Reasoning: " + effort(variant()) : ""}`
  }
  const close = () => {
    pop.hidePopover()
    trigger.focus()
  }
  createEffect(on(() => state.session?.id, () => pop?.hidePopover(), { defer: true }))
  const choose = async (v: string) => {
    const m = state.session?.model
    if (!m || saving()) return
    if (v === variant()) return close()
    const session = state.session?.id
    setSaving(true)
    try {
      await b42.invoke("setModel", { providerID: m.providerID, id: m.id, ...(v ? { variant: v } : {}) })
      if (session === state.session?.id && pop?.matches(":popover-open")) close()
    } catch (err) {
      setNotice(message(err))
    } finally {
      setSaving(false)
    }
  }
  const navigate = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      close()
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      const rows = [...pop.querySelectorAll("button")]
      const i = rows.indexOf(e.target as HTMLButtonElement)
      rows[(i + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]?.focus()
    } else if (e.key === "Enter" && e.repeat) e.preventDefault()
  }
  return (
    <div class="pickers">
      <Show when={state.models.length || current()}>
        <button
          ref={trigger}
          class="pick model"
          disabled={!levels().length}
          title={help()}
          aria-label={help()}
          aria-haspopup={levels().length ? "dialog" : undefined}
          aria-expanded={levels().length ? open() : undefined}
          popovertarget="composer-reasoning"
        >
          <span class="pick-text">
            <span class="pick-long">{label()}</span>
            <Show when={extra()}><span class="pick-extra">{extra()}</span></Show>
          </span>
          <Show when={levels().length}>
            <span class="pick-level">{effort(variant())}</span>
            <Icon name="down" />
          </Show>
        </button>
        <Show when={levels().length}>
          <div
            id="composer-reasoning"
            class="model-pop thin-scroll"
            ref={pop}
            popover="auto"
            role="dialog"
            aria-label="Reasoning"
            aria-busy={saving()}
            onKeyDown={navigate}
            onToggle={() => {
              const visible = pop.matches(":popover-open")
              setOpen(visible)
              if (visible) pop.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
            }}
            onFocusOut={(e) => {
              if (e.relatedTarget && !pop.contains(e.relatedTarget as Node) && e.relatedTarget !== trigger) pop.hidePopover()
            }}
          >
            <p class="model-heading">Reasoning</p>
            <For each={["", ...levels()]}>
              {(v) => (
                <button aria-pressed={variant() === v} onClick={() => choose(v)}>
                  {effort(v)}
                  <Show when={variant() === v}><Icon name="check" /></Show>
                </button>
              )}
            </For>
          </div>
        </Show>
      </Show>
    </div>
  )
}

/** Why the composer cannot send right now, or "" when it can. */
function blocked(): string {
  if (state.session) return ""
  const c = state.connection.status
  if (c === "offline") return "Not connected to the agent."
  if (c !== "online") return "Connecting…"
  if (!state.site?.directory) return "Open the repo first."
  // Main explains a conversation that would not open with a marker in the (session-less) transcript.
  return chat.items.length ? "No conversation is open." : "Starting a conversation…"
}

// ── pictures ────────────────────────────────────────────────────────────────────────────────────

const MAX_IMAGES = 4

/** A picture as a JPEG data URI, at most 1600 px on its long side. */
async function shrink(file: File): Promise<string | undefined> {
  try {
    const bmp = await createImageBitmap(file)
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height))
    const c = document.createElement("canvas")
    c.width = Math.max(1, Math.round(bmp.width * k))
    c.height = Math.max(1, Math.round(bmp.height * k))
    const g = c.getContext("2d")!
    g.fillStyle = "white" // JPEG has no transparency
    g.fillRect(0, 0, c.width, c.height)
    g.drawImage(bmp, 0, 0, c.width, c.height)
    return c.toDataURL("image/jpeg", 0.85)
  } catch {
    return undefined
  }
}

const isImage = (f: File) => f.type.startsWith("image/")
const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files")
const jpegName = (name: string) => (name.replace(/\.[^.]*$/, "") || "image") + ".jpg"

// ── mentions ────────────────────────────────────────────────────────────────────────────────────

type Tracked = Mention & { label: string }

/** Characters that would make `@name` part of a longer word. */
const WORDISH = /[\w.\-/]/

/** The text changed from `before` to `after`: move the mentions behind the edit, drop the ones it
 *  touched, and drop any whose text no longer reads `@label`. One contiguous edit is assumed,
 *  which is what typing, deleting, pasting and undo produce. */
function follow(before: string, after: string, list: Tracked[]): Tracked[] {
  if (!list.length || before === after) return list
  const max = Math.min(before.length, after.length)
  let p = 0
  while (p < max && before[p] === after[p]) p++
  let s = 0
  while (s < max - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++
  const editEnd = before.length - s
  const delta = after.length - before.length
  return list
    .flatMap((m) => (m.end <= p ? [m] : m.start >= editEnd ? [{ ...m, start: m.start + delta, end: m.end + delta }] : []))
    .filter((m) => after.slice(m.start, m.end) === `@${m.label}` && !WORDISH.test(after[m.end] ?? ""))
}

const GROUPS: Record<MentionOption["kind"], { name: string; icon: IconName; order: number }> = {
  file: { name: "Files", icon: "file", order: 0 },
  folder: { name: "Files", icon: "folder", order: 0 },
  skill: { name: "Skills", icon: "skill", order: 1 },
  agent: { name: "Agents", icon: "agent", order: 2 },
}

/** "src/components" for "src/components/Hero.tsx"; files at the top have none. */
const folderOf = (path: string) => path.replace(/\/+$/, "").replace(/\/?[^/]*$/, "") || undefined

type Trigger = { kind: "slash" | "mention"; start: number; end: number; query: string }

/** Earlier messages typed in this conversation, newest first, for the arrow keys. */
function recallable(): string[] {
  const out: string[] = []
  for (let i = chat.items.length - 1; i >= 0; i--) {
    const item = chat.items[i]!
    if (item.kind !== "user" || item.note || !item.text.trim()) continue
    if (out[out.length - 1] !== item.text) out.push(item.text)
  }
  return out
}

// ── the box ─────────────────────────────────────────────────────────────────────────────────────

/** What each view's unsent work is called in the box. */
const SOURCE_NAMES: Record<PendingSource["key"], string> = { edit: "Edit", motion: "Motion", ds: "Design System" }

export function Composer(props: { ref: (el: HTMLTextAreaElement) => void; onSent: () => void; modelSettings: () => void }) {
  const [text, setText] = createSignal("")
  const [caret, setCaret] = createSignal(0)
  const [mentions, setMentions] = createSignal<Tracked[]>([])
  const [error, setError] = createSignal("")
  const [images, setImages] = createSignal<PromptFile[]>([])
  const [dropping, setDropping] = createSignal(false)
  const [commands, setCommands] = createSignal<SlashCommand[]>([])
  const [options, setOptions] = createSignal<MentionOption[]>([])
  /** The query the mention options answer. */
  const [answered, setAnswered] = createSignal<string | null>(null)
  const [active, setActive] = createSignal(0)
  /** The menu the reviewer closed with Esc, as "kind:start", so it stays closed while they type on. */
  const [dismissed, setDismissed] = createSignal("")
  /** Which earlier message the arrows recalled, -1 when the box holds a draft. */
  let browsing = -1
  let field!: HTMLTextAreaElement
  let mirror!: HTMLDivElement
  let picker!: HTMLInputElement

  const say = announce

  /** Every change to the text goes through here, so the mentions follow it. */
  const draft = (next: string, at = next.length, focus = false) => {
    setMentions(follow(text(), next, mentions()))
    setText(next)
    // The textarea's value is bound to text(); the caret is placed once it has the new value.
    field.value = next
    field.setSelectionRange(at, at)
    setCaret(at)
    if (focus) field.focus()
  }

  // ── a reply about a note ──
  // A note's "Follow up" starts a reply of its own: what was in the box (words, mentions,
  // pictures) is put aside and comes back once the reply is sent or let go (its × or Esc). The
  // note is named in a tab over the box, and said to the agent before the words. Unsent work of
  // the views (Edit, Motion, DS) does not go with a reply: it waits for the next message.
  type Draft = { text: string; mentions: Tracked[]; images: PromptFile[] }
  /** `armed`: its conversation is the open one (the note's may still be opening). */
  const [reply, setReply] = createSignal<(FollowUp & { armed: boolean }) | null>(null)
  let aside: Draft | null = null
  const take = (): Draft => ({ text: text(), mentions: mentions(), images: images() })
  const put = (d: Draft | null, focus = false) => {
    draft(d?.text ?? "", d?.text.length ?? 0, focus)
    setMentions(d?.mentions ?? [])
    setImages(d?.images ?? [])
  }
  const startReply = (f: FollowUp) => {
    // Another note's Follow up during a reply: the reply is about that note now; what was put
    // aside stays put aside.
    if (!reply()) {
      aside = take()
      browsing = -1
      put(null)
    }
    setReply({ ...f, armed: !f.session || state.session?.id === f.session })
    setError("")
    field.focus()
  }
  /** Lets the reply go: what was put aside comes back. */
  const endReply = (focus = false) => {
    if (!reply()) return
    setReply(null)
    const back = aside
    aside = null
    browsing = -1
    put(back, focus)
  }
  createEffect(on(followUp, (f) => f && startReply(f), { defer: true }))
  // A reply belongs to its conversation: once that is open, leaving it lets the reply go.
  createEffect(
    on(
      () => state.session?.id,
      (id) => {
        const r = reply()
        if (!r?.session) return
        if (id === r.session) !r.armed && setReply({ ...r, armed: true })
        else if (r.armed) endReply()
      },
      { defer: true },
    ),
  )

  // ── the agent's commands, once per conversation ──

  createEffect(
    on(
      () => state.session?.id,
      (id) => {
        setCommands([])
        if (id)
          b42
            .invoke("commands")
            .then((list) => state.session?.id === id && setCommands(list))
            .catch(() => setCommands([]))
      },
    ),
  )

  // ── what the text before the caret asks for ──
  const trigger = createMemo<Trigger | null>(() => {
    const t = text()
    const c = caret()
    const before = t.slice(0, c)
    const slash = /^\/(\S*)$/.exec(before)
    if (!reply() && slash && commands().length) return { kind: "slash", start: 0, end: c, query: slash[1]! }
    const at = /(?:^|\s)@([^\s@]*)$/.exec(before)
    if (!at) return null
    const start = c - at[1]!.length - 1
    // Right behind a mention that is already made: nothing to ask.
    if (mentions().some((m) => m.start === start)) return null
    return { kind: "mention", start, end: c, query: at[1]! }
  })

  // Mention lookups: one in flight per pause in typing, and only the newest answer counts.
  let asked = 0
  let wait = 0
  onCleanup(() => clearTimeout(wait))
  createEffect(
    on(
      () => (trigger()?.kind === "mention" ? trigger()!.query : null),
      (query) => {
        clearTimeout(wait)
        if (query === null) return
        const ticket = ++asked
        wait = window.setTimeout(() => {
          b42
            .invoke("mentions", query)
            .then((list) => ticket === asked && (setOptions(list), setAnswered(query)))
            .catch(() => ticket === asked && (setOptions([]), setAnswered(query)))
        }, 120)
      },
    ),
  )

  const items = createMemo<MenuItem[]>(() => {
    const t = trigger()
    if (!t) return []
    if (t.kind === "slash") {
      const q = t.query.toLowerCase()
      const starts = commands().filter((c) => c.name.toLowerCase().startsWith(q))
      const rest = commands().filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q))
      // The app's own commands stay above the agent's, each group best match first.
      const own = (c: SlashCommand) => (c.builtin ? 0 : 1)
      return [...starts, ...rest]
        .map((c, i) => ({ c, i }))
        .sort((a, b) => own(a.c) - own(b.c) || a.i - b.i)
        .map(({ c }) => ({ key: c.name, label: `/${c.name}`, detail: c.description, group: c.builtin ? "Built in" : "From this project" }))
    }
    return options()
      .map((o, i) => ({ o, i }))
      .sort((a, b) => GROUPS[a.o.kind].order - GROUPS[b.o.kind].order || a.i - b.i)
      .map(({ o }) => ({
        key: `${o.kind}:${o.id}`,
        label: o.label,
        detail: o.detail ?? (o.kind === "file" || o.kind === "folder" ? folderOf(o.id) : undefined),
        path: !o.detail && (o.kind === "file" || o.kind === "folder"),
        icon: GROUPS[o.kind].icon,
        group: GROUPS[o.kind].name,
      }))
  })
  /** The mention options in the order `items` shows them. */
  const sortedOptions = createMemo(() =>
    options()
      .map((o, i) => ({ o, i }))
      .sort((a, b) => GROUPS[a.o.kind].order - GROUPS[b.o.kind].order || a.i - b.i)
      .map(({ o }) => o),
  )

  const menu = createMemo(() => {
    const t = trigger()
    if (!t || dismissed() === `${t.kind}:${t.start}` || blocked()) return null
    return t
  })
  // A new list starts at its first row.
  createEffect(on(() => items().map((i) => i.key).join("\n"), () => setActive(0)))
  // Esc closes a menu until the reviewer starts another one somewhere else.
  createEffect(on(() => (trigger() ? `${trigger()!.kind}:${trigger()!.start}` : ""), (key) => key !== dismissed() && setDismissed("")))

  const pick = (index: number) => {
    const t = menu()
    if (!t) return
    const t0 = text()
    if (t.kind === "slash") {
      const name = commands().find((c) => `/${c.name}` === items()[index]?.label)?.name
      if (!name) return
      const rest = t0.slice(t.end).replace(/^\S*\s*/, "")
      draft(`/${name} ${rest}`, name.length + 2)
      return
    }
    const option = sortedOptions()[index]
    if (!option) return
    const after = t0.slice(t.end).replace(/^[^\s@]*/, "")
    const spaced = /^\s/.test(after) ? after : ` ${after}`
    const token = `@${option.label}`
    draft(t0.slice(0, t.start) + token + spaced, t.start + token.length + 1)
    setMentions([...mentions(), { kind: option.kind, id: option.id, start: t.start, end: t.start + token.length, label: option.label }].sort((a, b) => a.start - b.start))
  }

  // ── the tint under each mention ──
  const segments = createMemo(() => {
    const t = text()
    const out: { text: string; mention: boolean }[] = []
    let at = 0
    for (const m of mentions()) {
      if (m.start > at) out.push({ text: t.slice(at, m.start), mention: false })
      out.push({ text: t.slice(m.start, m.end), mention: true })
      at = m.end
    }
    // A trailing newline needs something after it, or the mirror is a line short.
    out.push({ text: t.slice(at) + "​", mention: false })
    return out
  })

  // ── sending ──
  const busy = () => !!state.session?.busy
  /** There is a run to stop: the agent works, and is not paused (offline, at work nowhere). */
  const stoppable = () => busy() && !(offline() && !awayHost())
  /** The views' unsent work that goes with the next message: none with a reply, and none the
   *  reviewer left out. */
  const going = () => (reply() ? [] : pendingSources().filter((src) => !isLeftOut(src)))
  /** Something is in the box to send. */
  const typed = () => !!text().trim() || !!images().length || going().length > 0
  // Edit's unsent edits outside Edit: its inspector, which offers them there, is not up, so they
  // are offered from here. The chip says they are waiting, opens Edit, and Send sends them.
  offerPending({
    key: "edit",
    items: () => {
      const n = state.review.mode === "edit" ? 0 : state.review.edits
      return n
        ? [{
            id: "edits",
            label: `${n} edit${n === 1 ? "" : "s"}`,
            title: "What you changed in Edit, not sent yet: press to see them there. × removes every edit",
            open: () => void act("setMode", "edit"),
            remove: () => dockAct({ panel: "canvas", act: { type: "reset" } }),
          }]
        : []
    },
    send: (words, bg) => {
      dockAct({ panel: "canvas", act: { type: "note", text: words } })
      dockAct({ panel: "canvas", act: { type: "send", ...(bg ? { bg: true } : {}) } })
    },
  })
  // What a view has unsent goes from here (store.ts, offerPending): the docks hear whether it can.
  createEffect(() => setComposerReady(!blocked()))
  onCleanup(() => setComposerReady(false))
  const send = (steer: boolean) => {
    const raw = text()
    const body = raw.trim()
    const r = reply()
    const unsent = going()
    // (Pictures alone can be sent: they go with a few words that say so.) A reply waits for its
    // conversation to be open.
    if ((!body && !unsent.length && !images().length) || blocked() || (r && !r.armed)) return
    const lead = raw.length - raw.trimStart().length
    const marks = mentions().map((m) => ({ kind: m.kind, id: m.id, start: m.start - lead, end: m.end - lead, label: m.label }))
    const pictures = images()
    // A reply is words about its note, never one of the commands.
    const command = r ? null : /^\/(\S+)(?:\s+([\s\S]*))?$/.exec(body)
    const known = command ? commands().find((c) => c.name === command[1]) : undefined
    const name = known?.name ?? ""
    const args = command?.[2] ?? ""
    const delivery = busy() ? (steer ? "steer" : "queue") : undefined
    const options = (shift: number): SendOptions => {
      const list: Mention[] = marks
        .filter((m) => m.start >= shift)
        .map((m) => ({ kind: m.kind, id: m.id, start: m.start - shift, end: m.end - shift }))
      return { ...(list.length ? { mentions: list } : {}), ...(delivery ? { delivery } : {}) }
    }
    // A view's unsent work: it goes with these words as its note, each view's the way it sends
    // (a design system's values as a message, Edit's and Motion's as their notes). The first takes
    // the words, and the pictures only if its send carries them: rather than lose them, they stay
    // in the box and a line says so.
    if (unsent.length && !known) {
      const first = unsent[0]!
      const carried = first.pictures ? pictures : []
      if (pictures.length && !carried.length) say(`Your pictures stay in the box: ${SOURCE_NAMES[first.key]}'s note goes without them.`, 8000)
      browsing = -1
      draft("")
      if (carried.length) setImages([])
      setError("")
      props.onSent()
      unsent.forEach((source, i) => {
        Promise.resolve()
          .then(() => source.send(i ? "" : body, false, i ? [] : carried))
          .catch((err) => {
            setError(message(err))
            if (!i && !text()) draft(raw)
            if (!i && carried.length && !images().length) setImages(carried)
          })
      })
      return
    }
    const saved = mentions()
    browsing = -1
    setError("")
    // A reply sent: what was put aside for it comes back.
    if (r) endReply()
    else {
      draft("")
      setImages([])
    }
    props.onSent()
    const words = body || (pictures.length > 1 ? "See the pictures" : "See the picture")
    // A reply names its note first; its mentions move behind those words.
    const about = r ? `About note ${r.n} (“${r.quote}”): ` : ""
    // Sending while the agent works is fine: the message queues. If it fails, the words come back.
    const call = name
      ? b42.invoke("runCommand", name, args, pictures, options(body.length - args.length))
      : b42.invoke("send", about + words, pictures, options(-about.length))
    call.then(
      (result) => {
        // A built-in's answer: what it did, and maybe words for the box (the message /undo took
        // back, or the confirmation to send next), unless something was typed meanwhile.
        if (!result || typeof result !== "object") return
        if (result.say) say(result.say, result.draft ? 30_000 : 6000)
        if (result.draft && !text() && !reply()) draft(result.draft, result.draft.length, true)
      },
      (err) => {
        // One of the app's own commands that the agent would not do ("nothing to redo", "the
        // agent is working"): its reason is news, not a failed message to send again.
        if (known?.builtin) return say(message(err), 8000)
        fail(err)
      },
    )
    const fail = (err: unknown) => {
      setError(message(err))
      if (r) {
        // The reply comes back as a reply, in its conversation; what is in the box now is put
        // aside again. (Not over another reply, nor in another conversation.)
        if (reply() || (r.session && state.session?.id !== r.session)) return
        aside = take()
        setReply({ ...r, armed: true })
        put({ text: raw, mentions: saved, images: pictures })
        return
      }
      if (reply()) return
      if (!text()) {
        draft(raw)
        setMentions(saved)
      }
      if (!images().length) setImages(pictures)
    }
  }

  // ── pictures ──
  const attach = (files: File[]) => {
    const pictures = files.filter(isImage)
    if (files.length && !pictures.length) return say("Only pictures can be attached.")
    const target = reply()
    const room = MAX_IMAGES - images().length
    if (pictures.length > room) say(`Up to ${MAX_IMAGES} pictures per message.`)
    for (const f of pictures.slice(0, Math.max(0, room)))
      void shrink(f).then((uri) => {
        if (!uri) return say(`Couldn't read ${f.name || "that picture"}.`)
        // Decoding may finish after Follow up switched drafts.
        const image = { name: jpegName(f.name || "image"), uri }
        if (!target && aside) {
          if (aside.images.length < MAX_IMAGES) aside.images.push(image)
        } else if (target?.at === reply()?.at && images().length < MAX_IMAGES) setImages([...images(), image])
      })
  }
  const paste = (e: ClipboardEvent) => {
    const files = [...(e.clipboardData?.files ?? [])].filter(isImage)
    if (!files.length) return // plain text pastes as usual
    e.preventDefault()
    attach(files)
  }
  // Leaving a child of the box fires dragleave too; count the way in and out.
  let depth = 0
  const dragEnter = (e: DragEvent) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    depth++
    setDropping(true)
  }
  const dragLeave = () => {
    depth = Math.max(0, depth - 1)
    if (!depth) setDropping(false)
  }
  const drop = (e: DragEvent) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    depth = 0
    setDropping(false)
    if (blocked()) return
    attach([...(e.dataTransfer?.files ?? [])])
    field.focus()
  }

  // ── keys ──
  const mod = (e: KeyboardEvent) => (mac() ? e.metaKey : e.ctrlKey)
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return
    // A held key must not send a command it just picked or accept a freshly drafted /undo yes.
    if (e.key === "Enter" && e.repeat && !e.shiftKey) {
      e.preventDefault()
      return
    }
    const m = menu()
    if (m) {
      const n = items().length
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault()
        if (n) setActive((active() + (e.key === "ArrowDown" ? 1 : -1) + n) % n)
        return
      }
      if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && !mod(e) && n) {
        e.preventDefault()
        pick(active())
        return
      }
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        setDismissed(`${m.kind}:${m.start}`)
        return
      }
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const list = recallable()
      const t = text()
      const recalled = browsing >= 0 && t === list[browsing]
      if (!(t === "" && browsing < 0 && e.key === "ArrowUp") && !recalled) return
      // Inside a recalled message of several lines the arrows move the caret first.
      const up = e.key === "ArrowUp"
      if (recalled && (up ? t.slice(0, field.selectionStart).includes("\n") : t.slice(field.selectionEnd).includes("\n"))) return
      const next = browsing + (up ? 1 : -1)
      if (next >= list.length) return
      e.preventDefault()
      browsing = next
      draft(next < 0 ? "" : list[next]!)
      return
    }
    if (e.key === "Escape" && browsing >= 0) {
      e.preventDefault()
      e.stopPropagation()
      browsing = -1
      draft("")
      return
    }
    // Esc lets a reply go, and what was put aside for it comes back.
    if (e.key === "Escape" && reply()) {
      e.preventDefault()
      e.stopPropagation()
      endReply(true)
      return
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      // mod+Enter steers only where the agent can take a message into the run under way.
      send(mod(e) && !!state.can?.steer)
    }
  }

  /** The model sees no pictures: a note's screenshots would not reach it. Not said while the
   *  last thing in the conversation is the line saying its provider refused it: that line offers
   *  another model already. */
  const blind = () => {
    const found = currentModel()
    const last = chat.items[chat.items.length - 1]
    if (last?.kind === "marker" && last.refused) return undefined
    return found && !found.images ? found : undefined
  }
  const menuId = "composer-menu"
  // What goes with the message, as chips in rows over the box; past three rows the rest is
  // scrolled to, and a count says there is more. (Measured without the count, which takes room
  // from the chips: with it there, whether they fit would depend on whether it is.)
  const pendingItems = createMemo(() => pendingSources().flatMap((src) => src.items()))
  let pendingList: HTMLDivElement | undefined
  let pendingCount: HTMLSpanElement | undefined
  const countPending = () => {
    if (!pendingList?.isConnected || !pendingCount) return
    pendingCount.hidden = true
    pendingCount.hidden = pendingList.scrollHeight <= pendingList.clientHeight + 1
  }
  /** More rows than show: the last ones do (the newest, and the row that stands on the box). */
  let pendingHad = 0
  const pendingEnd = () => {
    const n = pendingItems().length
    if (reply() && pendingList?.isConnected) pendingList.scrollTop = 0
    else if (n > pendingHad && pendingList?.isConnected) pendingList.scrollTop = pendingList.scrollHeight
    pendingHad = n
  }
  const pendingRoom = new ResizeObserver(countPending)
  /** How many of the chips go with the next message. */
  const goingCount = createMemo(() => going().reduce((n, src) => n + src.items().length, 0))
  createEffect(() => {
    pendingItems()
    reply()
    pendingRoom.disconnect()
    if (pendingList?.isConnected && pendingList.parentElement) pendingRoom.observe(pendingList.parentElement)
    countPending()
    pendingEnd()
  })
  onCleanup(() => pendingRoom.disconnect())

  return (
    <div class="composer">
      <Show when={error()}>
        <p class="form-error">{error()}</p>
      </Show>
      <Show when={pendingSources().length || reply()}>
        <div class="composer-pending-row" classList={{ replying: !!reply() }}>
        <div class="composer-pending" aria-label={reply() ? "Reply and waiting edits" : "Pending edits"} ref={pendingList}>
          {/* The note this message replies about: its × lets the reply go (as Esc does), and what
              was typed before comes back. */}
          <Show when={reply()}>
            {(r) => (
              <span
                class="pending-chip reply-chip"
                data-note={r().note}
                classList={{ waiting: !r().armed }}
                title={`A reply about note ${r().n}: “${r().quote}”. ${r().armed ? "" : "Its conversation is opening. "}What you were typing comes back once it is sent, or with × or Esc.`}
              >
                <span class="badge reply-badge">{r().n}</span>
                <span class="pending-label">
                  Reply · <span class="reply-quote">{r().quote}</span>
                </span>
                <button
                  type="button"
                  class="icon-btn small pending-x reply-x"
                  aria-label={`Cancel the reply about note ${r().n}`}
                  title={`Cancel the reply (${keys("Esc")})`}
                  onClick={() => endReply(true)}
                >
                  <Icon name="close" />
                </button>
              </span>
            )}
          </Show>
          {/* Each view's unsent work, its chips together. With a reply it waits for the next
              message; otherwise it can be left out of the messages sent, and stays in its view. */}
          <For each={pendingSources()}>
            {(src) => {
              const name = SOURCE_NAMES[src.key]
              const out = () => !!reply() || isLeftOut(src)
              return (
                <span class="pending-group" classList={{ out: out(), held: !!reply() }} data-kind={src.key}>
                  <For each={src.items()}>
                    {(item) => (
                      <span class="pending-chip" title={out() ? `${item.title ?? item.label}. Not with ${reply() ? "this reply" : "your messages"}: it waits in ${name}.` : (item.title ?? item.label)}>
                        <Show when={item.swatch}>
                          <i class="pending-swatch" style={{ "--c": item.swatch }} />
                        </Show>
                        <Show when={item.open} fallback={<span class="pending-label">{item.label}</span>}>
                          <button type="button" class="pending-label pending-open" onClick={() => item.open!()}>
                            {item.label}
                          </button>
                        </Show>
                        <Show when={item.remove}>
                          <button
                            type="button"
                            class="icon-btn small pending-x"
                            aria-label={item.removeLabel ?? `Take out: ${item.label}`}
                            title={item.removeLabel}
                            onClick={() => {
                              item.remove!()
                              // (The chip goes, and its button with it: the keys are left in the box.)
                              field.focus()
                            }}
                          >
                            <Icon name="close" />
                          </button>
                        </Show>
                      </span>
                    )}
                  </For>
                  <Show when={!reply()}>
                    <button
                      type="button"
                      class="pending-skip"
                      data-out={isLeftOut(src) ? "" : undefined}
                      aria-label={isLeftOut(src) ? `Send ${name}'s work with this message` : `Leave ${name}'s work out of this message`}
                      title={
                        isLeftOut(src)
                          ? `Left out: it waits in ${name}, unsent. Press to send it with your next message`
                          : `Don't send it with your messages: it stays in ${name}, unsent, until you put it back in`
                      }
                      onClick={() => {
                        togglePending(src)
                        field.focus()
                      }}
                    >
                      {isLeftOut(src) ? "Include" : "Leave out"}
                    </button>
                  </Show>
                </span>
              )
            }}
          </For>
        </div>
        {/* More of them than the rows show: how many there are in all, said quietly after them. */}
        <span class="pending-count" hidden ref={pendingCount}>
          {reply() || !goingCount() ? `${pendingItems().length} waiting` : `${goingCount()} to send`}
        </span>
        </div>
      </Show>
      <div
        class="composer-box"
        classList={{ dropping: dropping(), tabbed: pendingSources().length > 0 || !!reply() }}
        onDragEnter={dragEnter}
        onDragOver={(e) => hasFiles(e) && e.preventDefault()}
        onDragLeave={dragLeave}
        onDrop={drop}
      >
        <Show when={menu()}>
          {(m) => (
            <SuggestMenu
              id={menuId}
              label={m().kind === "slash" ? "Commands" : "Files, skills and agents"}
              items={items()}
              active={active()}
              empty={m().kind === "slash" ? "No command by that name." : answered() === m().query ? "Nothing by that name." : "Looking…"}
              onActive={setActive}
              onPick={(i) => {
                pick(i)
                field.focus()
              }}
            />
          )}
        </Show>
        <div class="composer-field">
          <div class="composer-mirror" aria-hidden="true" ref={mirror}>
            <For each={segments()}>{(s) => (s.mention ? <mark>{s.text}</mark> : s.text)}</For>
          </div>
          <textarea
            ref={(el) => {
              field = el
              props.ref(el)
            }}
            rows="1"
            aria-label="Message to the agent"
            aria-autocomplete="list"
            aria-controls={menu() ? menuId : undefined}
            aria-activedescendant={menu() && items().length ? `${menuId}-${active()}` : undefined}
            placeholder={blocked() || (reply() ? (reply()!.armed ? `Reply about note ${reply()!.n}. Esc to cancel` : "Opening its conversation…") : "Ask anything. / for commands, @ for files")}
            disabled={!!blocked()}
            value={text()}
            onInput={(e) => {
              browsing = -1
              const el = e.currentTarget
              setMentions(follow(text(), el.value, mentions()))
              setText(el.value)
              setCaret(el.selectionStart)
            }}
            onKeyUp={(e) => setCaret(e.currentTarget.selectionStart)}
            onMouseUp={(e) => setCaret(e.currentTarget.selectionStart)}
            onBlur={() => setDismissed(trigger() ? `${trigger()!.kind}:${trigger()!.start}` : "")}
            onFocus={() => setDismissed("")}
            onScroll={(e) => (mirror.scrollTop = e.currentTarget.scrollTop)}
            onPaste={paste}
            onKeyDown={onKeyDown}
          />
        </div>
        <Show when={images().length}>
          <div class="composer-images">
            <For each={images()}>
              {(im, i) => (
                <button
                  class="composer-image"
                  title="Remove this picture"
                  aria-label={`Remove picture ${i() + 1}`}
                  onClick={() => {
                    setImages(images().filter((x) => x !== im))
                    field.focus()
                  }}
                >
                  <img src={im.uri} alt="" />
                  <span class="composer-image-x">
                    <Icon name="close" />
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>
        <div class="composer-row">
          <button
            class="icon-btn"
            title="Attach pictures"
            aria-label="Attach pictures"
            disabled={!!blocked() || images().length >= MAX_IMAGES}
            onClick={() => picker.click()}
          >
            <Icon name="attach" />
          </button>
          <input
            ref={picker}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              attach([...(e.currentTarget.files ?? [])])
              e.currentTarget.value = ""
              field.focus()
            }}
          />
          <ModelPicker />
          <ContextMeter />
          {/* Keep Send under the pointer after a click. Stop has its own place on the left. */}
          <div class="send-slot">
            <Show when={stoppable()}>
              <button class="btn stop-btn" title="Stop the agent" aria-label="Stop" onClick={() => act("stop")}>
                <Icon name="stop" />
              </button>
            </Show>
            <button
              class="icon-btn send"
              title={busy() ? `Send when it's free (${keys("enter")})${state.can?.steer ? ` · ${keys("mod", "enter")} interrupts now` : ""}` : `Send (${keys("enter")})`}
              aria-label="Send"
              disabled={!typed() || !!blocked() || reply()?.armed === false}
              onClick={(e) => {
                // A second click must not send a draft restored by the first.
                if (e.detail > 1) return
                send(false)
                field.focus()
              }}
            >
              <Icon name="send" />
            </button>
          </div>
        </div>
        <Show when={dropping()}>
          <div class="composer-drop" aria-hidden="true">
            <Icon name="attach" />
            Drop pictures to attach them
          </div>
        </Show>
      </div>
      {/* Shown above the box (CSS order) and only while there is a hint, so the box stays at the
          bottom of the panel and no empty line is kept under it. (No standing lines of keys: those
          are in the buttons' tooltips.) */}
      <div class="composer-hints" role="status">
        <Show when={hint()}>
          <p class="composer-hint">{hint()}</p>
        </Show>
      </div>
      <Show when={blind()}>
        {(m) => (
          <p class="composer-hint blind-hint">
            <span>{modelLabel(m(), state.models).name} can't see pictures; notes send words only.</span>
            <button class="text-btn" onClick={props.modelSettings}>
              Model for new conversations
            </button>
          </p>
        )}
      </Show>
    </div>
  )
}
