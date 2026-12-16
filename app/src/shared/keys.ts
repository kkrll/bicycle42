// The keys matched in more than one place, each named once. The board's keys are pressed in the
// window (renderer/app.tsx, renderer/board.tsx), in the page's view (main/page.ts), in a board's
// live frame (main/board.ts), and shown in the app's menu (main/index.ts): each of them asks this
// table, by the Shortcut the key is (shared/types.ts), so a key changed here changes everywhere.
// One matcher takes either kind of press: Electron's Input (before-input-event, main) or a DOM
// KeyboardEvent (the window).
//
// Not here: the modes' keys (mod+P/O/I/U, the overlay's and app.tsx's MODE_KEYS), Edit's and
// Motion's own, and how keys are shown to the person (renderer/keys-sheet.tsx).

import type { Shortcut } from "./types"

/** A key press as main sees it (Electron's Input) or the window does (a DOM KeyboardEvent). */
export type KeyPress =
  | { key: string; code: string; shift: boolean; alt: boolean; control: boolean; meta: boolean }
  | { key: string; code: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }

/** A key: by its place (`code`, so it is the same key on any layout) or the letter it types
 *  (`key`), with mod (⌘ on a Mac, Ctrl elsewhere) and shift held or not; alt never. */
type Key = { code: string; key?: string; mod?: true; shift?: true }

export const KEYS = {
  zed: { code: "KeyO", key: "o", mod: true, shift: true },
  /** The board, open or closed (and closed from a live frame of it). */
  board: { code: "KeyB", key: "b", mod: true, shift: true },
  /** The board's canvas: everything in sight. */
  "board-fit": { code: "Digit1", shift: true },
  /** The board's canvas: frames at their own size. */
  "board-actual": { code: "Digit0", shift: true },
  /** A new conversation in the open project, the cursor in its message box. */
  "new-conversation": { code: "KeyN", key: "n", mod: true },
  /** The open project's conversations (the conversation's name's list), open or closed. Beside
   *  mod+K, the message box. */
  conversations: { code: "KeyK", key: "k", mod: true, shift: true },
} as const satisfies Partial<Record<Shortcut, Key>>

export type KeyName = keyof typeof KEYS

function held(e: KeyPress) {
  return "shiftKey" in e ? { shift: e.shiftKey, alt: e.altKey, control: e.ctrlKey, meta: e.metaKey } : { shift: e.shift, alt: e.alt, control: e.control, meta: e.meta }
}

/** Whether `e` is the key named `name`. `mac`: mod is ⌘, else Ctrl. A key without mod is not
 *  matched with either ⌘ or Ctrl held. */
export function isKey(name: KeyName, e: KeyPress, mac: boolean): boolean {
  const k: Key = KEYS[name]
  const h = held(e)
  if (h.alt || h.shift !== !!k.shift) return false
  if (k.mod ? !(mac ? h.meta : h.control) : h.meta || h.control) return false
  return e.code === k.code || (!!k.key && e.key.toLowerCase() === k.key)
}

/** Which of the table's keys `e` is, if one. */
export function keyOf(e: KeyPress, mac: boolean): KeyName | undefined {
  return (Object.keys(KEYS) as KeyName[]).find((name) => isKey(name, e, mac))
}

/** The key as Electron's menu writes it ("CmdOrCtrl+Shift+B"). */
export function accelerator(name: KeyName): string {
  const k: Key = KEYS[name]
  const last = k.code.replace(/^(Key|Digit)/, "")
  return [k.mod && "CmdOrCtrl", k.shift && "Shift", last].filter(Boolean).join("+")
}

/** The takes' number keys: 1..`count` shows that take, 0 the site as it was. No modifier but
 *  shift (a layout whose digits are shifted). (The page's overlay has a copy of this rule:
 *  takeKey in overlay/src/input.js, a bundle of its own.) */
export function takeNumber(e: KeyPress, count: number): number | undefined {
  const h = held(e)
  // (A digit, not Number(e.key) alone: Number(" ") is 0, and Space is no take's key.)
  if (h.meta || h.control || h.alt || !/^[0-9]$/.test(e.key)) return undefined
  const n = Number(e.key)
  return n <= count ? n : undefined
}
