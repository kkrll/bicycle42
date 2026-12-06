import { C } from "./state.js";
import { STAMP } from "./stamps.js";
import { flash } from "./bar.js";
import { adopt, BOOST } from "../page.js";
import { root } from "../mount.js";
import { send } from "../state.js";
import { applyAll } from "./apply.js";
import { behind, dark, darkBehind, pageBg, rules } from "../motion/stage.js";

// ── states: the selection alone, with its states side by side (S) ───────────────────────────
// The rest of the page goes; the element stays where it is, and copies of it are laid out beside
// it, one per state: hover, focus-visible, active, and disabled or checked where it can be. The
// whole is put in the middle of the view (a transform on the body, as Motion's stage does), each
// labelled. Like the agent's /show-states (variants.js), but at once and with no agent.
//  - A copy is the element as the page shows it then (a clone, like mod+D's: ids, stamps and
//    autofocus taken off, radio groups of its own), put right after it in the same parent: so
//    what the page says of where it is (`.card .btn`, inherited colour, a container query of a
//    parent) holds for the copy too. It is taken out of the flow (absolute, at the element's own
//    size), so the element does not move.
//  - The pseudo-classes are forced by the app, over the page's debugger (CSS.forcePseudoState):
//    no script of the page can. Each copy says which in `data-b42f`; the overlay sends "states"
//    and the app forces them on every element that says so. disabled and checked are attributes,
//    written on the copy here.
//  - Edit's style edits show on every copy: applyAll lists the copies with the element, as it
//    does mod+D's (stageDups). A class edit, or the page's own script writing an attribute in the
//    element (a class on hover, a style an animation writes), is copied onto the same node of
//    each copy (a MutationObserver): the copies stay, and so do the states forced on them. A
//    change of what is in it (text, children) makes the copies again, at most once a frame, and
//    so does the page re-rendering them away.
//  - The labels are placed when something can have moved them: the stage laid out again, the
//    element's size, the end of a transition, a scroll, the window's size. Nothing runs every
//    frame while the page is idle.
//  - Which states look as the element does is read once the app says it has forced them
//    ("states-forced"), and again a moment after the page changes the element.
//  - Leaving puts everything back: the copies out, the rules unadopted, the one attribute written
//    on the element (`data-b42s`, which the rules find it by) off.
// What it cannot show: a state the page's script sets (aria-expanded, data-state="open"), and a
// state that comes from a parent (`.card:hover .btn`): only the copy is forced, never what it is
// in, which the element shares.

export const ATTR = "data-b42s"; // which state a copy shows ("default": the element itself)
const FORCE = "data-b42f"; // the pseudo-classes the app forces on a copy, by spaces
const GAP = 40; // between two boxes, in the page's px
const LABEL = 26; // the label's room above a box, in the view's px
const FILL = 0.84, MAX = 3;
const CONTROL = "button, input, select, textarea, fieldset, optgroup, option";
const FOCUSABLE = "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]";
const focusable = (el) => !el.matches("input[type=hidden]") && (el.matches(FOCUSABLE) || /** @type {HTMLElement} */ (el).tabIndex >= 0);

const St = {
  on: false,
  src: null, // the element
  states: [], // [{ name, force?, set?(node) }]
  nodes: [], // the copies, in the order of states
  sheet: null,
  obs: null,
  ro: null,
  queued: 0,
  labels: null, // the layer's labels and chip
  same: new Set(), // the states that look as the element does
  sameTimer: 0,
};

export const staging = () => St.on;

/** The one control an element is or holds alone: what disabled or checked is written on. */
function only(el, sel) {
  if (el.matches(sel)) return el;
  const all = el.querySelectorAll(sel);
  return all.length === 1 ? all[0] : null;
}
/** The node at the same place in a copy as `x` is in the element. */
function sameIn(node, src, x) {
  const ix = [];
  for (let y = x; y && y !== src; y = y.parentElement) ix.unshift([...y.parentElement.children].indexOf(y));
  let n = node;
  for (const i of ix) n = n && n.children[i];
  return n || null;
}

/** @typedef {{ name: string, force?: string, set?: (n: Element) => void }} State */
/** The states this element can show, besides its own. @returns {State[]} */
function statesOf(el) {
  /** @type {State[]} */
  const out = [{ name: "hover", force: "hover" }];
  // Focus where it can be: an element that takes it, or (focus-within) one that holds one that
  // does. Forced on what never takes it, the browser's own ring would show on it.
  if (focusable(el)) out.push({ name: "focus-visible", force: "focus focus-visible focus-within" });
  else if ([...el.querySelectorAll(FOCUSABLE)].some(focusable)) out.push({ name: "focus-within", force: "focus-within" });
  out.push({ name: "active", force: "hover active" });
  const ctl = only(el, CONTROL);
  if (ctl && !ctl.matches(":disabled")) out.push({ name: "disabled", set: (n) => { const c = sameIn(n, el, ctl); if (c) c.setAttribute("disabled", ""); } });
  const box = only(el, "input[type=checkbox], input[type=radio]");
  if (box) out.push({ name: /** @type {HTMLInputElement} */ (box).checked ? "unchecked" : "checked", set: (n) => { const c = sameIn(n, el, box); if (c) /** @type {HTMLInputElement} */ (c).checked = !(/** @type {HTMLInputElement} */ (box).checked); } });
  else {
    const sw = only(el, '[role="switch"][aria-checked], [role="checkbox"][aria-checked], [aria-pressed]');
    if (sw) {
      const a = sw.hasAttribute("aria-pressed") ? "aria-pressed" : "aria-checked", on = sw.getAttribute(a) === "true";
      out.push({ name: on ? (a === "aria-pressed" ? "not pressed" : "unchecked") : a === "aria-pressed" ? "pressed" : "checked", set: (n) => { const c = sameIn(n, el, sw); if (c) c.setAttribute(a, on ? "false" : "true"); } });
    }
  }
  return out;
}

/** A copy of the element for a state: as mod+D makes one (copies.js), marked with its state. */
function copyFor(src, s) {
  const node = /** @type {HTMLElement} */ (src.cloneNode(true));
  for (const x of [node, ...node.querySelectorAll(`[${STAMP}], [${ATTR}], [${FORCE}]`)]) [STAMP, ATTR, FORCE].forEach((a) => x.removeAttribute(a));
  for (const x of [node, ...node.querySelectorAll("[id]")]) x.removeAttribute("id");
  for (const x of [node, ...node.querySelectorAll("[autofocus]")]) x.removeAttribute("autofocus");
  for (const x of node.querySelectorAll("input[type=radio][name]")) x.setAttribute("name", `${x.getAttribute("name")}~b42s-${s.name}`);
  if (node.matches("input[type=radio][name]")) node.setAttribute("name", `${node.getAttribute("name")}~b42s-${s.name}`);
  node.removeAttribute("contenteditable");
  node.setAttribute(ATTR, s.name);
  if (s.force) node.setAttribute(FORCE, s.force);
  if (s.set) s.set(node);
  return node;
}

/** For applyAll: the copies, as mod+D's are listed, so the element's style edits show on them. */
export function stageDups() {
  if (!St.on || !St.src || !St.src.isConnected) return [];
  return St.nodes.filter((n) => n.isConnected).map((node) => ({ src: St.src, node, rs: `[${ATTR}="${node.getAttribute(ATTR)}"]` }));
}

/** A node of a copy stands for the same node of the element: a click there selects that. */
export function sourceOf(el) {
  if (!St.on || !el) return el;
  for (const node of St.nodes) {
    if (!node.contains(el)) continue;
    const ix = [];
    for (let y = el; y !== node; y = y.parentElement) ix.unshift([...y.parentElement.children].indexOf(y));
    let x = St.src;
    for (const i of ix) x = x && x.children[i];
    return x || St.src;
  }
  return el;
}

// ── on and off ──────────────────────────────────────────────────────────────────────────────
/** S: the selection alone with its states; again (or Esc), the page back. */
export function toggleStates() {
  if (St.on) return leave();
  const el = C.sel;
  if (!el || !el.isConnected) return flash("Select an element to see its states");
  if (el === document.body || el === document.documentElement || !el.parentElement) return flash("The page itself has no states to show");
  enter(el);
}

function enter(el) {
  St.on = true;
  St.src = el;
  St.states = statesOf(el);
  el.setAttribute(ATTR, "default");
  build();
  watch(true);
  applyAll(); // (the copies get the element's edits)
  restage();
}

/** Leave: everything as it was. */
export function leave() {
  if (!St.on) return;
  St.on = false;
  watch(false);
  cancelAnimationFrame(St.queued);
  clearTimeout(St.sameTimer);
  St.queued = 0;
  for (const n of St.nodes) n.remove();
  St.nodes = [];
  C.stage.clear();
  if (St.src) St.src.removeAttribute(ATTR);
  St.src = null;
  St.same.clear();
  if (St.sheet) adopt(St.sheet, false);
  send({ type: "states", on: false });
  showLabels(false);
  applyAll();
}

/** The selection changed while the stage is up: inside the element, nothing; another element,
 *  the stage is its; none, the stage goes. */
export function followSel(el) {
  if (!St.on || el === St.src || (el && St.src && St.src.contains(el))) return;
  leave();
  if (el && el.isConnected && el !== document.body && el !== document.documentElement && el.parentElement) enter(el);
}

/** Make the copies (again) from the element as it is now, after it. */
function build() {
  for (const n of St.nodes) n.remove();
  C.stage.clear();
  St.nodes = St.states.map((s) => copyFor(St.src, s));
  for (const n of St.nodes) C.stage.add(n);
  St.src.after(...St.nodes);
  St.same.clear();
  if (St.obs) St.obs.takeRecords(); // (our own writes are not news)
  send({ type: "states", on: true });
  // Read once the app says it has forced them ("states-forced"); this, for a host that never does.
  sameSoon(1500);
}

/** The app has forced the states of the copies there are now: what looks the same is read. */
export function forced() {
  if (!St.on) return;
  clearTimeout(St.sameTimer);
  readSame();
  placeLabels();
}
function sameSoon(ms) {
  clearTimeout(St.sameTimer);
  St.sameTimer = setTimeout(() => (readSame(), placeLabels()), ms);
}

/** Attributes a copy has of its own: never copied over from the element. */
const OWN = new Set([ATTR, STAMP, FORCE, "id", "autofocus"]);
/** Attributes a state sets on a copy (or changes, as a radio's name): the page writing one of
 *  them in the element makes the copies again. */
const STATED = new Set(["name", "disabled", "checked", "aria-checked", "aria-pressed", "contenteditable"]);

/** The page wrote an attribute of `x` (the element or in it): the same on each copy's node. */
function copyAttr(x, name) {
  for (const node of St.nodes) {
    const y = x === St.src ? node : sameIn(node, St.src, x);
    if (!y) return false;
    const v = x.getAttribute(name);
    if (v === null) y.removeAttribute(name);
    else if (y.getAttribute(name) !== v) y.setAttribute(name, v);
  }
  return true;
}

function watch(on) {
  if (St.obs) St.obs.disconnect();
  if (St.ro) St.ro.disconnect();
  if (!on) {
    for (const [t, type] of MOVES) t.removeEventListener(type, moved, true);
    cancelAnimationFrame(movedQueued);
    movedQueued = 0;
    return;
  }
  St.obs = St.obs || new MutationObserver((recs) => {
    if (!St.on) return;
    const src = St.src;
    let remake = false, patched = false;
    for (const r of recs) {
      if (r.type !== "attributes") {
        // (what is in the element changed, or the page took it or a copy away)
        remake = true;
        continue;
      }
      const name = r.attributeName;
      if (OWN.has(name) || !src.contains(/** @type {Node} */ (r.target))) continue;
      if (STATED.has(name) || !copyAttr(r.target, name)) remake = true;
      else patched = true;
    }
    // (the copies are beside the element, not in it: writing them is no news here)
    if (remake) again(true);
    else if (patched) (moved(), sameSoon(250));
  });
  St.obs.observe(St.src, { subtree: true, childList: true, characterData: true, attributes: true });
  if (St.src.parentElement) St.obs.observe(St.src.parentElement, { childList: true });
  St.ro = St.ro || new ResizeObserver(() => St.on && again(false));
  St.ro.observe(St.src, { box: "border-box" }); // (a padding edit changes no content box)
  for (const [t, type] of MOVES) t.removeEventListener(type, moved, true);
  for (const [t, type] of MOVES) t.addEventListener(type, moved, { capture: true, passive: true });
}
/** What can move a label without changing the element's size: placed again, once a frame at most.
 *  @type {Array<[EventTarget, string]>} */
const MOVES = [[document, "transitionend"], [document, "scroll"], [window, "resize"]];
let movedQueued = 0;
function moved() {
  if (!St.on || movedQueued) return;
  movedQueued = requestAnimationFrame(() => {
    movedQueued = 0;
    if (St.on) placeLabels();
  });
}

let rebuild = false;
function again(remake) {
  rebuild = rebuild || remake;
  if (St.queued) return;
  St.queued = requestAnimationFrame(() => {
    St.queued = 0;
    if (!St.on) return;
    const src = St.src;
    if (!src.isConnected) {
      // (the page built it anew: the selection is what it is now, if anything)
      const now = C.sel && C.sel.isConnected ? C.sel : null;
      leave();
      if (now) enter(now);
      else flash("The page took the element away");
      return;
    }
    if (rebuild || St.nodes.some((n) => !n.isConnected) || src.nextElementSibling !== St.nodes[0]) {
      rebuild = false;
      build();
      watch(true);
      applyAll();
    }
    restage();
  });
}

// ── where everything goes ───────────────────────────────────────────────────────────────────
function sheetText(body, copies) {
  const all = `[${ATTR}]`;
  return [
    `body *:not(${all}, ${all} *, b42-review) { visibility: hidden !important; }`,
    `${all}${BOOST} { visibility: visible; }`,
    // (what the element is in may clip what is beside it: nothing of those parents is seen)
    `body *:has([${ATTR}="default"])${BOOST} { overflow: visible !important; clip-path: none !important; contain: none !important; mask: none !important; }`,
    body,
    copies,
  ].join("\n");
}
function write(text) {
  if (!St.sheet) St.sheet = new CSSStyleSheet();
  if (St.sheet._text !== text) {
    St.sheet._text = text;
    try {
      St.sheet.replaceSync(text);
    } catch {}
  }
  adopt(St.sheet, true);
}
/** One copy's place: out of the flow, at the element's size. Of less weight than an edit's rule
 *  (three ids), so a width or a height edited shows on it; more than the page's. */
const place = (name, x, y, w, h) =>
  `[${ATTR}="${name}"]:not(#b42-y#b42-y) { position: absolute !important; left: ${x}px !important; top: ${y}px !important; right: auto !important; bottom: auto !important; margin: 0 !important; box-sizing: border-box !important; float: none !important;${w === null ? "" : ` width: ${w}px; height: ${h}px; min-width: 0; min-height: 0; max-width: none; max-height: none;`} }`;

/** Put the element and its copies in a grid, the element at its corner, and the grid in the
 *  middle of the view. Measured with the body at a transform that moves nothing (it is what an
 *  absolute or fixed box is placed in), then written. */
function restage() {
  const src = St.src, bg = behind(src);
  const look = (bg ? darkBehind(bg, src) : dark(pageBg())) ? "dark" : "light";
  const flat = rules("translate(0px)", bg);
  write(sheetText(flat, St.states.map((s) => place(s.name, 0, 0, null, 0)).join("\n")));
  const r = src.getBoundingClientRect(), b = document.body.getBoundingClientRect();
  const w = Math.max(src.offsetWidth || r.width, 1), h = Math.max(src.offsetHeight || r.height, 1);
  const origins = St.nodes.map((n) => n.getBoundingClientRect());
  const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  // The number of columns that lets the grid be drawn largest.
  const n = St.states.length + 1;
  let best = { s: 0, cols: n };
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols), W = cols * w + (cols - 1) * GAP, H = rows * h + (rows - 1) * GAP;
    const s = Math.min((FILL * vw) / W, (FILL * vh - rows * LABEL) / H);
    if (s > best.s + 1e-6) best = { s, cols };
  }
  const cols = best.cols, rows = Math.ceil(n / cols);
  const at = (k) => ({ x: r.left + (k % cols) * (w + GAP), y: r.top + Math.floor(k / cols) * (h + GAP) });
  const copies = St.states.map((s, i) => {
    const p = at(i + 1), o = origins[i];
    return place(s.name, Math.round(p.x - o.left), Math.round(p.y - o.top), w, h);
  });
  const W = cols * w + (cols - 1) * GAP, H = rows * h + (rows - 1) * GAP;
  let s = Math.min(best.s, MAX);
  s = Math.abs(s - 1) < 0.05 ? 1 : Math.round(s * 1000) / 1000;
  // (as in Motion's stage: a point p of the body is drawn at b + s·(p − b) + t)
  const cx = r.left + W / 2, cy = r.top + H / 2;
  const tx = Math.round(vw / 2 - b.left - s * (cx - b.left)), ty = Math.round(vh / 2 + LABEL / 2 - b.top - s * (cy - b.top));
  write(sheetText(rules(`translate(${tx}px, ${ty}px) scale(${s})`, bg), copies.join("\n")));
  showLabels(true, look);
}

// ── labels ──────────────────────────────────────────────────────────────────────────────────
function showLabels(on, look) {
  if (!root) return;
  if (!St.labels || St.labels.box.getRootNode() !== root) {
    const box = document.createElement("div"), chip = document.createElement("div");
    box.className = "st-labels";
    chip.className = "m-stage";
    chip.textContent = "States · S or Esc to leave";
    box.append(chip);
    root.append(box);
    St.labels = { box, chip, items: [] };
  }
  const L = St.labels;
  L.box.hidden = !on;
  if (!on) return;
  L.box.classList.toggle("dark", look === "dark");
  L.chip.classList.toggle("dark", look === "dark");
  const names = ["default", ...St.states.map((s) => s.name)];
  while (L.items.length < names.length) L.box.append(L.items[L.items.push(document.createElement("div")) - 1]);
  L.items.forEach((d, i) => {
    d.className = "st-label";
    d.hidden = i >= names.length;
    if (i < names.length) d.textContent = names[i];
  });
  placeLabels();
}
/** The labels over their boxes, each saying whether it looks the same. */
function placeLabels() {
  if (!St.on) return;
  const L = St.labels;
  if (!L) return;
  const boxes = [St.src, ...St.nodes];
  boxes.forEach((el, i) => {
    const d = L.items[i];
    if (!d) return;
    const r = el.getBoundingClientRect(), x = `${Math.round(r.left)}px`, y = `${Math.round(r.top - 22)}px`;
    if (d.style.left !== x) d.style.left = x;
    if (d.style.top !== y) d.style.top = y;
    const name = i ? St.states[i - 1].name : "default", txt = St.same.has(name) ? `${name} · same` : name;
    if (d.textContent !== txt) d.textContent = txt;
    d.classList.toggle("same", St.same.has(name));
  });
}

/** Which states look as the element does: no style of the copy (or of what is in it) differs. */
const LOOKS = ["color", "background-color", "background-image", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
  "border-top-width", "box-shadow", "outline-style", "outline-color", "outline-width", "opacity", "transform", "translate", "scale", "filter",
  "text-decoration-line", "text-decoration-color", "fill", "stroke", "padding-top", "padding-left", "font-weight"];
function readSame() {
  if (!St.on) return;
  const a = [St.src, ...St.src.querySelectorAll("*")].slice(0, 60);
  St.same.clear();
  St.nodes.forEach((node, i) => {
    const b = [node, ...node.querySelectorAll("*")].slice(0, 60);
    if (a.length !== b.length) return;
    for (let k = 0; k < a.length; k++) {
      const x = getComputedStyle(a[k]), y = getComputedStyle(b[k]);
      for (const p of LOOKS) if (x.getPropertyValue(p) !== y.getPropertyValue(p)) return;
    }
    St.same.add(St.states[i].name);
  });
}
