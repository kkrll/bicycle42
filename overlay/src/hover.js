import { S, send } from "./state.js";
import { hostEl, root } from "./mount.js";

// ── hover, held ─────────────────────────────────────────────────────────────────────────────
// What a page shows on hover (a tooltip, a menu, a card's buttons) goes when the pointer leaves
// what it hovers: so it can't be pointed at, for a note or to select it. H holds the hover of
// what the pointer is over, and the tree's "Hold hover" that of its row's element, until H
// again (or Preview):
//  · its :hover in the page's styles, on the element and every one it is in: no script can make
//    an element :hover, so each says so in `data-b42h` and the app forces it over the page's
//    debugger, as it does for Edit's states stage (app/src/main/force-states.ts);
//  · its scripts' hover: while held, the page is told of no pointer moving, entering or leaving
//    (stopped at the window, before any listener of the page's: input.js), so what a
//    mouseenter opened stays open. Held from the tree, where the pointer is not on the element,
//    the page is told the pointer entered it; let go with the pointer elsewhere, that it left.
const MARK = "data-b42h";
const H = { el: /** @type {Element | null} */ (null), chain: /** @type {Element[]} */ ([]), x: 0, y: 0, letting: false, chip: /** @type {HTMLElement | null} */ (null) };

export const holding = () => !!H.el;
/** The element whose hover is held, if one. */
export const held = () => H.el;

/** The pointer's events the page is not told of while a hover is held. */
export const KEPT = ["pointermove", "pointerover", "pointerout", "pointerenter", "pointerleave", "mousemove", "mouseover", "mouseout", "mouseenter", "mouseleave"];
/** Whether the page is to be kept from this one (input.js stops it, at the window). */
export function keeps(e) {
  if (e.type === "pointermove" && e.isTrusted) (H.x = e.clientX), (H.y = e.clientY);
  return !!H.el && !H.letting && !(hostEl && e.composedPath().includes(hostEl));
}

/** The page is told the pointer came to the element, or left it: as the browser says it. */
function tell(el, chain, entering) {
  const r = el.getBoundingClientRect();
  const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window, pointerId: 1, pointerType: "mouse", isPrimary: true };
  const say = (to, type, bubbles) => to.dispatchEvent(new (type.startsWith("pointer") ? PointerEvent : MouseEvent)(type, { ...at, bubbles, cancelable: bubbles, composed: true }));
  H.letting = true;
  try {
    if (entering) {
      say(el, "pointerover", true);
      for (const a of [...chain].reverse()) say(a, "pointerenter", false);
      say(el, "mouseover", true);
      for (const a of [...chain].reverse()) say(a, "mouseenter", false);
    } else {
      say(el, "pointerout", true);
      for (const a of chain) say(a, "pointerleave", false);
      say(el, "mouseout", true);
      for (const a of chain) say(a, "mouseleave", false);
    }
  } finally {
    H.letting = false;
  }
}

function chip(on) {
  if (!H.chip && root) {
    H.chip = document.createElement("div");
    H.chip.className = "hold";
    H.chip.textContent = "Hover held · H lets go";
    root.appendChild(H.chip);
  }
  if (H.chip) H.chip.hidden = !on;
}

/** Hold the hover of `el`. `from`: "pointer" (the pointer is on it: the page knows) or "tree". */
export function hold(el, from) {
  if (H.el) release();
  if (!el || !el.isConnected || el === document.documentElement || el === document.body) return false;
  H.el = el;
  H.chain = [];
  for (let a = el; a && a.nodeType === 1; a = a.parentElement) H.chain.push(a); // the element first
  for (const a of H.chain) a.setAttribute(MARK, "1");
  if (from === "tree") tell(el, H.chain, true);
  send({ type: "hover", on: true });
  chip(true);
  return true;
}

export function release() {
  const el = H.el, chain = H.chain;
  if (!el) return;
  H.el = null;
  H.chain = [];
  chip(false);
  // The app takes the forced :hover off what says "0", and says so: the marks go then (forced).
  for (const a of chain) a.setAttribute(MARK, "0");
  send({ type: "hover", on: false });
  setTimeout(() => chain.forEach((a) => a.getAttribute(MARK) === "0" && a.removeAttribute(MARK)), 1500); // (a host that never says)
  const under = document.elementFromPoint(H.x, H.y);
  if (el.isConnected && !(under && el.contains(under))) tell(el, chain.filter((a) => a.isConnected), false);
}

/** The app has forced the marks, or taken the force off: the ones let go are taken off the page. */
export function forced() {
  for (const a of document.querySelectorAll(`[${MARK}="0"]`)) a.removeAttribute(MARK);
}

/** H: the hover of what the pointer is over, held; again, let go. */
export function toggle() {
  if (H.el) return release();
  const over = [...document.querySelectorAll(":hover")].filter((a) => a !== hostEl && !a.closest("b42-review, b42-marks"));
  hold(over[over.length - 1] || null, "pointer");
}

/** The tree's "Hold hover": this element's, or let go when it is the one held. */
export function toggleFor(el) {
  if (H.el && H.el === el) release();
  else if (el) hold(el, "tree");
}
