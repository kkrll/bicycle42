// Motion mode, what is in view: the list of what moves starts with what the reviewer is looking
// at, and this says which elements those are.
//
// An element is measured (its box, nothing else of it) when the list is first made with it, and
// is then taken to be where it was: a list made again for an edit, or while something plays in and
// out of the view, keeps its order under the reviewer's hand. All are measured again:
//  - once the reviewer has scrolled, or the view was resized (after it is over, never per frame);
//  - with nothing open, also when the page was looked at again, or was scrolled by opening a row
//    (reveal): while the reviewer steps through the list, the list itself stays.
// On the stage ("Only this") the page is moved and everything else hidden: where things are says
// nothing then, and the order stays until the stage is left. In view is seen (look): an element
// at opacity 0, hidden, or of no size is not in view wherever its box is.

import { M, ours, staged } from "./model.js";
import { drawList } from "./draw.js";

/** The element's box was in the view when it was measured. */
let seen = new WeakMap();
let timer = 0, from = 0, revealed = -1e9, listening = false;
/** How long without a scroll is the end of one (ms). */
const STILL = 180;

/** All are to be measured again, now (M.nearDue). */
export const nearDue = () => !!M.nearDue && !staged() && (M.nearDue === 2 || !M.open);
const nearOld = (level) => (M.nearDue = Math.max(M.nearDue, level));
/** The page is about to be scrolled to what was opened: that scroll is not the reviewer's. */
export const revealing = () => (revealed = performance.now());
/** Asked of every element of a list that is being put in order, before `near`. */
export function nearAgain() {
  if (!nearDue()) return;
  seen = new WeakMap();
  M.nearDue = 0;
}
export function near(el) {
  if (seen.has(el)) return seen.get(el);
  if (staged()) return nearOld(1), false;
  const is = look(el).inView;
  seen.set(el, is);
  return is;
}

/** Whether the element can be seen now, and if not, why: the one answer the list (what is in view)
 *  and the stage (what to show, what to say) both go by.
 *  - box: it has a width and a height (none: zero size, or display:none on it or a parent);
 *  - gone: itself and the parents that are display:none, nearest first;
 *  - faded: the parents at opacity 0.1 or less, nearest first; opacity: its own times its parents'
 *    (what an animation is fading in now counts as seen: it is on its way);
 *  - hidden: visibility hidden (its own, or a parent's it inherits);
 *  - seen: a box that is drawn; inView: seen, and in the view;
 *  - why: what keeps it from being seen, in words ("" when it is). */
export function look(el) {
  const r = el.getBoundingClientRect(), gone = [], faded = [];
  let opacity = 1;
  for (let p = el; p && p.nodeType === 1 && p !== document.documentElement; p = p.parentElement) {
    const cs = getComputedStyle(p);
    if (cs.display === "none") gone.push(p);
    const o = +cs.opacity;
    if (o >= 1) continue;
    if (p !== el && o <= 0.1) faded.push(p);
    // (Fading in now: an animation of its opacity running is seen, whatever it reads at this frame.)
    const fading = p.getAnimations().some((a) => a.playState === "running" && !ours.has(a) && (a instanceof CSSTransition ? a.transitionProperty === "opacity" : a.effect && typeof a.effect.getKeyframes === "function" && a.effect.getKeyframes().some((k) => "opacity" in k)));
    if (!fading) opacity *= o;
  }
  const box = r.width > 0 && r.height > 0, vis = getComputedStyle(el).visibility === "visible";
  const seen = box && vis && opacity > 0.01;
  const inView = seen && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
  const why = gone.length
    ? gone[0] === el ? "display:none" : "a parent with display:none"
    : !box ? "zero size"
    : !vis ? "visibility:hidden"
    : opacity <= 0.01 ? (faded.length ? "a parent at opacity 0" : "opacity 0")
    : "";
  return { box, gone, faded, opacity, hidden: !vis, seen, inView, why, rect: r };
}

function moved(e) {
  // Something small that scrolls (a strip of pictures, which may scroll by itself) is not the page.
  const t = e.target;
  if (e.type === "scroll" && t instanceof Element && t.clientWidth * t.clientHeight * 2 < window.innerWidth * window.innerHeight) return;
  if (!timer) from = performance.now();
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    timer = 0;
    nearOld(e.type === "scroll" && revealed > from - 300 ? 1 : 2);
    drawList();
  }, STILL);
}
/** Motion mode was switched on or off. */
export function watchNear(on) {
  if (on === listening) return;
  listening = on;
  const f = on ? "addEventListener" : "removeEventListener";
  document[f]("scroll", moved, { capture: true, passive: true });
  window[f]("resize", moved);
  clearTimeout(timer);
  timer = M.nearDue = 0;
  seen = new WeakMap();
}
