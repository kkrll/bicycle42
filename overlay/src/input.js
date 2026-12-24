import { mod, S, send } from "./state.js";
import * as Notes from "./notes/api.js";
import { hideTip } from "./sent.js";
import * as Canvas from "./canvas/api.js";
import * as Motion from "./motion/api.js";
import { current, setBrush, setMode } from "./mode.js";
import { active, kick } from "./render.js";
import { docHost, hostEl, pinsEl } from "./mount.js";
import * as Hover from "./hover.js";
import { undoVariant } from "./variants.js";
import { compareEscape, dropHover, interacting } from "./variant-compare.js";

// ── input ───────────────────────────────────────────────────────────────────────────────────
export const isOurs = (e) => !!hostEl && e.composedPath().includes(hostEl);
export const block = (e) => {
  e.preventDefault();
  e.stopPropagation();
  e.stopImmediatePropagation();
};

// ── the layer's own UI, kept from the page ──────────────────────────────────────────────────
// A press on the note card is, to the page, a press on <b42-review>: outside its dialog, which
// closes at it. So the page is not told of the pointer on the layer's own UI at all, or of focus in it. The event
// stops at the window, before any listener of the page's (a capturing one on the document too),
// and the layer's elements get a copy that does not leave the shadow root. What the browser
// does at the event itself (the caret, focus, a button's click) is not a listener and still
// happens; a copy cancelled by the layer cancels it.
export const OURS_ONLY = [
  "pointerdown", "pointerup", "pointercancel", "pointermove", "pointerover", "pointerout", "pointerenter", "pointerleave",
  "mousedown", "mouseup", "mousemove", "mouseover", "mouseout", "mouseenter", "mouseleave",
  "click", "dblclick", "auxclick", "contextmenu",
  "focus", "blur", // (focusin and focusout have no listener in the layer: mount.js stops them, with no copy)
]; // prettier-ignore
export function oursOnly(e) {
  if (!isOurs(e)) return;
  e.stopImmediatePropagation();
  // (At the layer's element itself there is no listener of the layer's, and a copy sent to it
  // would come up to the window, and here, again.)
  if (e.composedPath()[0] === hostEl) return;
  /** @type {any} */
  const init = {};
  for (const k in e) init[k] = e[k]; // (an event's fields are its prototype's: a spread has none of them)
  init.composed = false;
  const copy = new /** @type {any} */ (e.constructor)(e.type, init);
  if (!e.composedPath()[0].dispatchEvent(copy)) e.preventDefault();
}

// The keyboard in a field of the layer's own (the note card's box) is the layer's alone: a page
// that listens to keys on the way down (a carousel or a slide deck taking the arrows, a shortcut
// library on the document) would otherwise have every key typed into a note, and could cancel
// it: the arrows stopped moving the caret. The same way as above, but first of all: mount.js
// adds this when the layer's script starts, before any script of the page's has run, so no
// listener of the page's is ahead of it at the window. It stops the layer's own listeners at
// the window too, which are added later (mount), so it calls them itself.
/** A key the knobs panel takes itself (knobs.js): any in one of its fields, and on a row the ones
 *  that step or press it. No mode hears it; the peek and the mode keys (held with alt or mod) still do. */
function knobsKey(e) {
  const to = e.composedPath()[0];
  if (!to.closest?.(".knpanel") || mod(e) || e.altKey) return false;
  return to.tagName === "INPUT" || /^(Arrow(Left|Right|Up|Down)|Enter|Home|End| )$/.test(e.key);
}

export const TYPED_IN_OURS = ["keydown", "keyup", "keypress", "beforeinput", "input", "compositionstart", "compositionupdate", "compositionend"];
export function typedInOurs(e) {
  if (!isOurs(e)) return;
  e.stopImmediatePropagation();
  // The States toolbar handles its own shortcuts, including Escape inside a menu.
  if (e.type === "keydown" && !e.composedPath()[0].closest?.(".st-toolbar") && !knobsKey(e)) onKeyDown(e);
  else if (e.type === "keyup") onKeyUp(e);
  if (e.type === "keydown" || e.type === "keyup") active();
  if (e.defaultPrevented) return; // a key of the layer's (a mode's, the peek, Enter): taken, as `block` does
  // The layer's element itself (not something in it) has no listener of the layer's to copy
  // to, and a copy sent to it would come up to the window, and here, again.
  const to = e.composedPath()[0];
  if (to === hostEl) return;
  /** @type {any} */
  const init = {};
  for (const k in e) init[k] = e[k];
  init.composed = false;
  const copy = new /** @type {any} */ (e.constructor)(e.type, init);
  if (!to.dispatchEvent(copy)) e.preventDefault();
}

// While a hover is held (hover.js) the page is told of no pointer moving, entering or leaving.
// Stopped here, at the window, by a listener added when the layer's script starts (mount.js):
// ahead of any of the page's, and of the layer's own that follow, which it calls itself. (At
// the window, not the document: a listener there on the way down for mouseenter makes the
// browser send it to every element the pointer is in, the layer's own too.)
export function keptFromPage(e) {
  if (!Hover.keeps(e)) return;
  e.stopImmediatePropagation();
  if (e.type !== "pointermove") return;
  onPointerMove(e);
  active();
}

// The other half: the pointer or focus leaving something of the page's for the layer. A field
// that lost focus to the note card, a menu the pointer left for it: the page would close or
// take focus back (a dialog's focus trap does), and the note would be about another state.
// (Coming back, the page is told as ever. Text edited in place is the layer's own business on
// the page's element: it ends at that blur.)
export const LEFT_FOR_US = ["focusout", "blur", "pointerout", "pointerleave", "mouseout", "mouseleave"];
export function leftForUs(e) {
  if (e.relatedTarget === hostEl && !isOurs(e) && !Canvas.inEdit(e)) e.stopImmediatePropagation();
}

// What every mode shares is here: the keys that switch review and canvas mode, what is ours, what
// is kept from the page. The rest goes to the handlers of the mode that is on (mode.js).

/** While variants are compared (variant-compare.js) the page's pointer and keys are the page's, in
 *  every mode. (A drag of ours begun before that is still ended by its release.) */
const pageUsed = () => interacting() && !S.drag && !Canvas.dragging();

export function onPointerDown(e) {
  if (!S.enabled) return;
  if (S.peek) return block(e);
  if (pageUsed()) return;
  const mode = /** @type {any} */ (current()); // (only canvas mode has a zoneOf)
  const zone = mode.zoneOf ? mode.zoneOf(e) : null; // a handle, an edge or a gap of the canvas selection: ours, but a page gesture
  if (isOurs(e) && !zone) return;
  mode.pointerDown(e, zone);
}

/** A press on the page in notes or canvas mode, before the mode's own part of it (their
 *  pointerDown calls this first). False when that is all there is to it. */
export function pagePress(e) {
  Canvas.closePop(); // a click on the page closes whichever list is open
  if (Canvas.inEdit(e)) {
    e.stopImmediatePropagation(); // the caret goes where it is clicked
    return false;
  }
  block(e);
  if (e.button !== 0) return false;
  if (S.pending) {
    // The host is still taking the previous note's screenshot: hold this click until it's done,
    // so the new outline can't land in that screenshot. (A drag started now is dropped.)
    S.buffered = { x: e.clientX, y: e.clientY, shift: e.shiftKey };
    return false;
  }
  return true;
}

export function onPointerMove(e) {
  if (!S.enabled || S.peek) return; // the page's own hover, while the layer is out of sight
  if (pageUsed()) return dropHover();
  current().pointerMove(e);
}

export function onPointerUp(e) {
  if (!S.enabled) return;
  if (S.peek) return block(e);
  if (pageUsed()) return;
  current().pointerUp(e);
}

/** The browser took the pointer away (a system gesture, the window losing it): a canvas drag
 *  is undone, as Escape does, and a note's stroke, area or press is dropped. */
export function onPointerCancel(e) {
  if (!S.enabled || pageUsed()) return;
  const mode = /** @type {any} */ (current()); // (motion mode has none: its release only blocks)
  if (mode.pointerCancel) mode.pointerCancel();
  else mode.pointerUp(e);
}

export function blockIfActive(e) {
  if (!S.enabled || isOurs(e) || Motion.recording() || (interacting() && !S.peek)) return;
  // While text is edited in place, the mouse works inside it (caret, selection); the page's own
  // handlers still see nothing, and a click still does nothing (no link is followed).
  if (Canvas.inEdit(e) && /^(mousedown|mouseup|selectstart|dblclick)$/.test(e.type)) e.stopImmediatePropagation();
  else block(e);
}

/** mod+U Preview (review off; pressed again, back to the mode it left), mod+P Annotate, mod+O Edit,
 *  mod+I Motion, mod+shift+P the brush. By the key's place, not its letter: the same keys on any
 *  layout, a Cyrillic one included. (Not mod+1…4: those are a browser's tabs.) */
const MODE_KEYS = { KeyU: "preview", KeyP: "notes", KeyO: "canvas", KeyI: "motion" };

/** The brush, as the host's pencil does it: on, it is notes mode with the brush; off, notes mode. */
function brushKey() {
  if (S.brush) return setBrush(false);
  setMode("notes");
  setBrush(true);
}

// ── the peek: alt+A held ────────────────────────────────────────────────────────────────────
// While alt+A is held the layer is out of sight and the page is shown as it is now, unsent edits
// included. Nothing else changes: not the mode, not the selection or the note, not the focus
// (the layer is made transparent, not hidden, so a focused field keeps its caret), and the host
// is not told. The pointer's hover reaches the page; a press does not, since it would be an
// alt+click there. By the key's place (KeyA), like the mode keys. (A, not a letter a menu of the
// app's window starts with: on Linux and Windows the menu bar may take alt+its letter.) Letting go of either key ends
// it, and so does the window losing focus, since then no keyup comes.
const isPeekKey = (e) => e.code === "KeyA" && e.altKey && !mod(e) && !e.shiftKey;

function startPeek() {
  // Not in the middle of a drag: what the drag draws would go on out of sight.
  if (S.peek || S.drag || Canvas.dragging() || Motion.busy()) return;
  S.peek = true;
  S.hover = null;
  // The layer's own elements are transparent and let the pointer through (styles.css); the phone
  // over a phone's page stays, since it is the phone (device.js).
  hostEl.toggleAttribute("data-peek", true);
  docHost.style.setProperty("opacity", "0", "important"); // (inline, over the element's all:initial)
  hideTip();
}

export function endPeek() {
  if (!S.peek) return;
  S.peek = false;
  hostEl.toggleAttribute("data-peek", false);
  docHost.style.removeProperty("opacity");
  kick();
}

/** The host's alt+A, held while the keyboard is in the app's window (the chat's box, the address,
 *  a dock): the same peek, begun and ended by the window, which has the keys. */
export function hostPeek(on) {
  if (on && S.enabled) startPeek();
  else if (!on) endPeek();
}

export function onKeyUp(e) {
  if (S.enabled && !S.peek && Canvas.on() && !interacting()) Canvas.keyUp(e); // (the mod key let go: its hover goes)
  if (S.enabled && !S.peek && e.key === "Shift") Notes.drawShift(false);
  if (!S.peek || (e.code !== "KeyA" && e.key !== "Alt")) return;
  block(e); // (an alt let go alone would otherwise show the window's menu bar on Linux and Windows)
  endPeek();
}

export function onKeyDown(e) {
  if (S.peek) return block(e); // nothing is typed or switched out of sight
  if (S.enabled && isPeekKey(e)) {
    block(e);
    if (!e.repeat) startPeek();
    return;
  }
  const want = !mod(e) || e.altKey ? undefined : e.shiftKey ? (e.code === "KeyP" ? "brush" : undefined) : MODE_KEYS[e.code];
  if (want) {
    block(e);
    if (want === "preview") return send({ type: "toggle" });
    if (S.enabled) return want === "brush" ? brushKey() : setMode(want);
    // Review is off: the host turns it on, and the mode follows once it has (setEnabled).
    S.modeAfter = want;
    return send({ type: "toggle", enabled: true });
  }
  if (takeKey(e)) return;
  // Leave native text undo, a cancelled note and the editors' own histories alone.
  if (mod(e) && !e.shiftKey && !e.altKey && !e.isComposing && e.key.toLowerCase() === "z" && !inField()) {
    const target = e.composedPath()[0];
    const panel = isOurs(e) && target.closest?.(".vbar, .compare");
    const idle = target === document.body || target === document.documentElement;
    if ((panel || (idle && (interacting() || (!Canvas.on() && !Motion.on() && !S.undo)))) && undoVariant()) return block(e);
  }
  if (interacting()) {
    // (The labels' and the panel's Enter and Space are the browser's: a button's click.)
    if (!isOurs(e) || e.key !== "Escape") return;
    block(e);
    return compareEscape();
  }
  if (!S.enabled) return;
  // H: the hover of what the pointer is over is held, or let go (hover.js). By the key's place;
  // not in a field, where it is a letter.
  if (e.code === "KeyH" && !mod(e) && !e.altKey && !e.shiftKey && !e.isComposing && !inField()) {
    block(e);
    if (!e.repeat) Hover.toggle();
    return;
  }
  current().key(e);
}

// ── the takes' keys ─────────────────────────────────────────────────────────────────────────
// While the host has takes open, their number keys work with the keyboard here as in the window
// (renderer/takes.tsx): 1..N shows that take, 0 the site as it was; so does Esc, in Preview only
// (in a mode, Esc is the mode's). Not while a field has the keyboard, the page's or the layer's.
// A copy of the window's rule (takeNumber in app/src/shared/keys.ts): this bundle is plain JS of
// its own, so a change to one is made to both.
function inField() {
  let el = /** @type {HTMLElement | null} */ (document.activeElement);
  while (el && el.shadowRoot && el.shadowRoot.activeElement) el = /** @type {HTMLElement} */ (el.shadowRoot.activeElement);
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

function takeKey(e) {
  const t = S.takes;
  if (!t.count || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || inField()) return false;
  // (A digit, not Number(e.key) alone: Number(" ") is 0, and Space is no take's key.)
  const n = /^[0-9]$/.test(e.key) ? Number(e.key) : NaN;
  if (e.key === "Escape" && t.shown && !S.enabled) send({ type: "take", n: 0 });
  else if (Number.isInteger(n) && n >= 0 && n <= t.count) send({ type: "take", n });
  else return false;
  block(e);
  return true;
}

export function setEnabled(on) {
  if (!on) endPeek();
  S.enabled = on;
  if (on && S.modeAfter) S.modeAfter === "brush" ? brushKey() : setMode(S.modeAfter);
  S.modeAfter = null;
  document.documentElement.toggleAttribute("data-b42-review", on);
  pinsEl.classList.toggle("live", on);
  Notes.syncUi();
  if (!on) {
    Hover.release(); // the page is used as it is
    S.hover = null;
    S.drag = null;
    hideTip();
    Canvas.letGo();
    setBrush(false);
    Motion.letGo(); // the page is used as it is: nothing stays stopped at a frame
  }
  // Off, nothing of the page is hidden or moved for "Only this"; on again, the stage is back.
  Motion.unstage();
  Canvas.syncUi();
  Motion.syncUi();
  kick();
}

export function setPins(pins) {
  const old = new Map(S.pins.map((p) => [p.id, p]));
  S.pins = (pins || []).map((p) => ({ ...p, el: old.get(p.id)?.el }));
  if (Canvas.hasSent()) Canvas.dropFinished();
  if (Motion.hasSent()) Motion.dropFinished();
  kick();
}

