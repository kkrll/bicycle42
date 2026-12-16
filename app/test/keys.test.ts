// The keys matched in several places (src/shared/keys.ts): one matcher for both kinds of press,
// Electron's Input (main's before-input-event) and a DOM KeyboardEvent (the window).

import assert from "node:assert/strict"
import { test } from "node:test"
import { accelerator, isKey, keyOf, takeNumber } from "../src/shared/keys"

type Held = { mod?: "meta" | "control"; shift?: boolean; alt?: boolean }
/** The same press, as main sees it and as the window does. */
function both(key: string, code: string, h: Held = {}) {
  const input = { type: "keyDown", key, code, shift: !!h.shift, alt: !!h.alt, control: h.mod === "control", meta: h.mod === "meta", isAutoRepeat: false }
  const dom = { key, code, shiftKey: !!h.shift, altKey: !!h.alt, ctrlKey: h.mod === "control", metaKey: h.mod === "meta" }
  return [input, dom] as const
}

test("mod+shift+B is the board's key: ⌘ on a Mac, Ctrl elsewhere, by the key's place or its letter, for both kinds of press", () => {
  for (const e of both("B", "KeyB", { mod: "meta", shift: true })) {
    assert.equal(keyOf(e, true), "board")
    assert.equal(isKey("board", e, false), false, "⌘ is not mod off a Mac")
  }
  for (const e of both("B", "KeyB", { mod: "control", shift: true })) {
    assert.equal(keyOf(e, false), "board")
    assert.equal(isKey("board", e, true), false, "Ctrl is not mod on a Mac")
  }
  // A Cyrillic layout: the letter is "и", the place is still KeyB.
  for (const e of both("И", "KeyB", { mod: "control", shift: true })) assert.equal(keyOf(e, false), "board")
  // Another layout that puts "b" elsewhere: the letter counts too.
  for (const e of both("b", "KeyN", { mod: "control", shift: true })) assert.equal(keyOf(e, false), "board")
  // Not without shift, not with alt, not without mod.
  for (const e of both("b", "KeyB", { mod: "control" })) assert.equal(keyOf(e, false), undefined)
  for (const e of both("B", "KeyB", { mod: "control", shift: true, alt: true })) assert.equal(keyOf(e, false), undefined)
  for (const e of both("B", "KeyB", { shift: true })) assert.equal(keyOf(e, false), undefined)
})

test("shift+1 and shift+0 are the board canvas's: by the key's place (shift+1 types \"!\"), never with mod or alt", () => {
  for (const mac of [true, false]) {
    for (const e of both("!", "Digit1", { shift: true })) assert.equal(keyOf(e, mac), "board-fit")
    for (const e of both(")", "Digit0", { shift: true })) assert.equal(keyOf(e, mac), "board-actual")
    for (const e of both("1", "Digit1")) assert.equal(keyOf(e, mac), undefined, "not without shift")
    for (const e of both("!", "Digit1", { shift: true, mod: "meta" })) assert.equal(keyOf(e, mac), undefined, "not with ⌘")
    for (const e of both("!", "Digit1", { shift: true, mod: "control" })) assert.equal(keyOf(e, mac), undefined, "not with Ctrl")
    for (const e of both("!", "Digit1", { shift: true, alt: true })) assert.equal(keyOf(e, mac), undefined, "not with alt")
  }
})

test("mod+N is a new conversation and mod+shift+K the list of conversations; mod+K alone is neither (the message box's)", () => {
  for (const [mac, mod] of [[true, "meta"], [false, "control"]] as const) {
    for (const e of both("n", "KeyN", { mod })) assert.equal(keyOf(e, mac), "new-conversation")
    for (const e of both("K", "KeyK", { mod, shift: true })) assert.equal(keyOf(e, mac), "conversations")
    for (const e of both("k", "KeyK", { mod })) assert.equal(keyOf(e, mac), undefined, "mod+K is the message box, not in the table")
    for (const e of both("N", "KeyN", { mod, shift: true })) assert.equal(keyOf(e, mac), undefined, "not with shift")
    for (const e of both("n", "KeyN")) assert.equal(keyOf(e, mac), undefined, "not without mod")
  }
})

test("the menu's accelerators are written from the same table", () => {
  assert.equal(accelerator("new-conversation"), "CmdOrCtrl+N")
  assert.equal(accelerator("conversations"), "CmdOrCtrl+Shift+K")
  assert.equal(accelerator("board"), "CmdOrCtrl+Shift+B")
  assert.equal(accelerator("board-fit"), "Shift+1")
  assert.equal(accelerator("board-actual"), "Shift+0")
})

test("the takes' number keys: 0..count, no ⌘, Ctrl or alt, and Space is not 0", () => {
  for (const e of both("2", "Digit2")) assert.equal(takeNumber(e, 3), 2)
  for (const e of both("0", "Digit0")) assert.equal(takeNumber(e, 3), 0)
  for (const e of both("4", "Digit4")) assert.equal(takeNumber(e, 3), undefined, "no fourth take")
  for (const e of both(" ", "Space")) assert.equal(takeNumber(e, 3), undefined)
  for (const e of both("a", "KeyA")) assert.equal(takeNumber(e, 3), undefined)
  for (const e of both("2", "Digit2", { mod: "meta" })) assert.equal(takeNumber(e, 3), undefined)
  for (const e of both("2", "Digit2", { mod: "control" })) assert.equal(takeNumber(e, 3), undefined)
  for (const e of both("2", "Digit2", { alt: true })) assert.equal(takeNumber(e, 3), undefined)
  // A layout whose digits are shifted (AZERTY): shift+& is "1".
  for (const e of both("1", "Digit1", { shift: true })) assert.equal(takeNumber(e, 3), 1)
})

test("the Zed shortcut is distinct from Edit in the page and the window", () => {
  for (const mac of [true, false]) {
    const mod = mac ? "meta" : "control"
    for (const e of both("O", "KeyO", { mod, shift: true })) assert.equal(keyOf(e, mac), "zed")
    for (const e of both("o", "KeyO", { mod })) assert.equal(isKey("zed", e, mac), false)
  }
})
