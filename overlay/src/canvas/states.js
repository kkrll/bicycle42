import { C } from "./state.js";
import { STAMP } from "./stamps.js";
import { flash } from "./bar.js";
import { adopt, BOOST } from "../page.js";
import { root } from "../mount.js";
import { send } from "../state.js";
import { applyAll } from "./apply.js";
import { crossContent, stateCells, statesLayout, TOP } from "./states-layout.js";
import { applyContent, contentLabel, contentPlan, PRESETS } from "./states-content.js";
import { createStatesToolbar, MAX_FIELDS } from "./states-toolbar.js";
import { behind, dark, darkBehind, pageBg, rules } from "../motion/stage.js";

// ── states: the selection alone, with its states side by side (S) ───────────────────────────
// The rest of the page goes; the element stays where it is, and copies of it are laid out beside
// it. Controls cross states with text presets. Larger components show each preset once. The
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
const CONTROL = "button, input, select, textarea, fieldset, optgroup, option";
const FOCUSABLE = "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable]";
const focusable = (el) => !el.matches("input[type=hidden]") && (el.matches(FOCUSABLE) || /** @type {HTMLElement} */ (el).tabIndex >= 0);

const St = {
  on: false,
  src: null, // the element
  states: [], // one descriptor per copy, content first, then state
  available: [],
  config: null,
  plan: [],
  hint: "",
  columns: 1,
  rows: 1,
  grid: null,
  panX: 0, panY: 0,
  nodes: [], // the copies, in the order of states
  sheet: null,
  obs: null,
  ro: null,
  queued: 0,
  labels: null, // the layer's labels and toolbar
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
  // A field staged inside a form must not add its preview values to that form.
  if (src.closest("form") || src.matches("[form]") || src.querySelector("[form]")) {
    for (const field of [node, ...node.querySelectorAll("input, textarea, select, button")]) {
      if (field.matches("input, textarea, select, button")) field.setAttribute("form", "");
    }
  }
  node.removeAttribute("contenteditable");
  node.setAttribute(ATTR, s.name);
  if (s.force) node.setAttribute(FORCE, s.force);
  if (s.set) s.set(node);
  if (s.preset) applyContent(node, St.plan, s.preset, St.config.custom);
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
  St.config = { theme: "auto", zoom: 0, layout: "auto", hidden: [], presets: [], custom: {} };
  St.panX = St.panY = 0;
  window.addEventListener("wheel", pan, { capture: true, passive: false });
  window.addEventListener("resize", resize);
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
  window.removeEventListener("wheel", pan, true);
  window.removeEventListener("resize", resize);
  rebuild = false;
  St.grid = St.config = null;
  St.plan = [];
  St.hint = "";
  checkPlan = false;
  St.available = [];
  St.states = [];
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
  St.labels?.toolbar.destroy();
  St.labels?.box.remove();
  St.labels = null;
  applyAll();
}

/** The selection changed while the stage is up: inside the element, nothing; another element,
 *  the stage is its; none, the stage goes. */
export function followSel(el) {
  if (!St.on || el === St.src || (el && St.src && St.src.contains(el))) return;
  leave();
  if (el && el.isConnected && el !== document.body && el !== document.documentElement && el.parentElement) enter(el);
}

// A table cell loses its column sizing when positioned independently of its table.
function tablePart(src) {
  return getComputedStyle(src).display.startsWith("table-");
}

/** Make the copies (again) from the element as it is now, after it. */
function build() {
  for (const n of St.nodes) n.remove();
  C.stage.clear();
  const { hidden, custom } = St.config;
  const part = tablePart(St.src), cross = crossContent(St.src);
  St.plan = part ? [] : contentPlan(St.src);
  St.hint = part ? "Select the whole table to preview content." :
    !St.plan.length || cross ? "" : "Content previews show the default state only.";

  // A re-render may reuse a path for a different field. Only retain edits whose
  // original text, path and field kind still match an editable slot.
  const keys = new Set(St.plan.slice(0, MAX_FIELDS).map((slot) => slot.key));
  for (const key of Object.keys(custom)) if (!keys.has(key)) delete custom[key];
  if (!Object.keys(custom).length) St.config.presets = St.config.presets.filter((p) => p !== "custom");
  const presets = PRESETS.filter((id) => St.plan.length && St.config.presets.includes(id));
  const all = statesOf(St.src);
  St.available = all.map((s) => s.name);
  const states = all.filter((s) => !hidden.includes(s.name));
  const { cells, columns, rows } = stateCells(states, presets, cross);
  St.columns = columns;
  St.rows = rows;
  St.states = cells.map((s) => ({
    ...s,
    label: !s.preset ? s.state : cross ? `${contentLabel(s.preset)} · ${s.state}` : contentLabel(s.preset),
  }));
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
const STATED = new Set(["name", "form", "type", "role", "href", "dir", "lang", "value", "placeholder", "disabled", "checked", "aria-checked", "aria-pressed", "contenteditable"]);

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
    let remake = false, patched = false, visibility = false;
    for (const r of recs) {
      if (r.type !== "attributes") {
        // (what is in the element changed, or the page took it or a copy away)
        remake = true;
        continue;
      }
      const name = r.attributeName;
      if (OWN.has(name) || !src.contains(/** @type {Node} */ (r.target))) continue;
      if (STATED.has(name) || !copyAttr(r.target, name)) remake = true;
      else {
        patched = true;
        if (["class", "style", "hidden", "aria-hidden", "inert", "open"].includes(name)) visibility = true;
      }
    }
    // (the copies are beside the element, not in it: writing them is no news here)
    if (remake) again(true);
    else if (patched) {
      // Class/style changes may switch which responsive text is visible.
      if (visibility) resize();
      else moved();
      sameSoon(250);
    }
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
const MOVES = [[document, "transitionend"], [document, "scroll"]];
let movedQueued = 0;
function moved() {
  if (!St.on || movedQueued) return;
  movedQueued = requestAnimationFrame(() => {
    movedQueued = 0;
    if (St.on) placeLabels();
  });
}

let rebuild = false, checkPlan = false;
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
    if (checkPlan && !rebuild) {
      const plan = tablePart(src) ? [] : contentPlan(src);
      rebuild = plan.length !== St.plan.length || plan.some((slot, i) => slot.key !== St.plan[i].key);
    }
    checkPlan = false;
    if (rebuild || St.nodes.some((n) => !n.isConnected) || (St.nodes.length && src.nextElementSibling !== St.nodes[0])) {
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
  `[${ATTR}="${name}"]:not(#b42-y#b42-y) { position: absolute !important; left: ${x}px !important; top: ${y}px !important; right: auto !important; bottom: auto !important; margin: 0 !important; box-sizing: border-box !important; float: none !important;${w === null ? "" : ` width: ${w}px; ${h === null ? "" : `height: ${h}px; min-height: 0; max-height: none;`} min-width: 0; max-width: none;`} }`;

/** Put the element and its copies in a grid, the element at its corner, and the grid in the
 *  middle of the view. Measured with the body at a transform that moves nothing (it is what an
 *  absolute or fixed box is placed in), then written. */
function restage() {
  const { theme, layout, zoom } = St.config;
  const src = St.src;
  // (What is behind is read with our own rules off: the Dark look's colour on the body is not the
  // page's, and would be written back as the backdrop. Nothing paints in between.)
  if (theme === "auto" && St.sheet) adopt(St.sheet, false);
  const bg = theme === "auto" ? behind(src) : theme === "dark" ? "#141414" : "#fafafa";
  const flat = rules("translate(0px)", bg);
  const atOrigin = (w, h) => St.states.map((s) => place(s.name, 0, 0, w, s.preset ? null : h)).join("\n");
  write(sheetText(flat, atOrigin(null, null)));
  const look = (bg ? darkBehind(bg, src) : dark(pageBg())) ? "dark" : "light";
  const r = src.getBoundingClientRect(), b = document.body.getBoundingClientRect();
  const w = Math.max(src.offsetWidth || r.width, 1), h = Math.max(src.offsetHeight || r.height, 1);
  // Stress the same width, letting a longer label wrap. Reserve room for visible overflow too.
  write(sheetText(flat, atOrigin(w, h)));
  const origins = St.nodes.map((n) => n.getBoundingClientRect());
  let width = w, height = h;
  St.nodes.forEach((node, i) => {
    if (!St.states[i].preset) return;
    const cs = getComputedStyle(node);
    width = Math.max(width, origins[i].width, cs.overflowX === "visible" ? node.scrollWidth : 0);
    height = Math.max(height, origins[i].height, cs.overflowY === "visible" ? node.scrollHeight : 0);
  });
  const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  const g = statesLayout({ width, height, vw, vh, states: St.columns, rows: St.rows, layout, zoom });
  const first = g.positions[0], scale = g.scale;
  const nextColumn = g.positions.find((p) => p.x > first.x);
  const copies = St.states.map((s, i) => {
    const p = g.positions[i + 1], o = origins[i];
    const x = r.left + (p.x - first.x) / scale - o.left, y = r.top + (p.y - first.y) / scale - o.top;
    return place(s.name, x, y, w, s.preset ? null : h);
  });
  // As in Motion, a point p of the body is drawn at b + scale·(p − b) + t.
  St.grid = {
    bg, scale, copies: copies.join("\n"),
    tx: first.x - b.left - scale * (r.left - b.left),
    ty: first.y - b.top - scale * (r.top - b.top),
    maxX: Math.max(0, (g.width - vw) / 2 + 16),
    maxY: Math.max(0, (g.height - vh + TOP) / 2 + 16),
    labelWidth: Math.max(12, (nextColumn?.x ?? vw) - first.x - 6),
  };
  drawGrid();
  showLabels(look);
}

function resize() { checkPlan = true; again(false); }
function drawGrid() {
  const { tx, ty, maxX, maxY, scale, bg, copies } = St.grid;
  St.panX = Math.max(-maxX, Math.min(maxX, St.panX));
  St.panY = Math.max(-maxY, Math.min(maxY, St.panY));
  write(sheetText(rules(`translate(${tx + St.panX}px, ${ty + St.panY}px) scale(${scale})`, bg), copies));
}
function pan(e) {
  if (!St.grid || e.ctrlKey || e.composedPath().includes(St.labels?.box)) return;
  const { maxX, maxY } = St.grid;
  if (!maxX && !maxY) return;
  e.preventDefault();
  const step = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1;
  const horizontal = maxX && (e.shiftKey || !maxY);
  St.panX -= (e.deltaX || (horizontal ? e.deltaY : 0)) * step;
  if (!horizontal) St.panY -= e.deltaY * step;
  drawGrid();
  moved();
}

function configure(patch) {
  Object.assign(St.config, patch);
  if (patch.layout || patch.zoom !== undefined || patch.hidden || patch.presets) St.panX = St.panY = 0;
  // Typing keeps the existing copies and their forced pseudo-classes.
  if (patch.custom !== undefined && !patch.presets) {
    St.states.forEach((s, i) => {
      if (s.preset === "custom") applyContent(St.nodes[i], St.plan, "custom", patch.custom);
    });
    sameSoon(250);
  }
  again(!!(patch.hidden || patch.presets));
}

export function closeStatesMenu() {
  const bar = St.labels?.toolbar;
  if (!bar?.menuOpen()) return false;
  bar.closeMenu();
  return true;
}

// ── labels ──────────────────────────────────────────────────────────────────────────────────
function showLabels(look) {
  if (!root) return;
  if (!St.labels || St.labels.box.getRootNode() !== root) {
    St.labels?.toolbar.destroy();
    const box = document.createElement("div");
    box.className = "st-labels";
    root.append(box);
    const toolbar = createStatesToolbar(box, configure, leave);
    St.labels = { box, toolbar, items: [] };
  }
  const L = St.labels;
  L.box.classList.toggle("dark", look === "dark");
  L.toolbar.update(St.config, St.available, look, St.grid.scale, St.plan, St.hint);
  while (L.items.length <= St.nodes.length) {
    const label = document.createElement("div");
    label.className = "st-label";
    L.items.push(label);
    L.box.append(label);
  }
  L.items.forEach((d, i) => {
    d.hidden = i > St.nodes.length;
    d.style.maxWidth = `${St.grid.labelWidth}px`;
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
    const state = St.states[i - 1], name = state?.name ?? "default";
    const label = state?.label ?? name, txt = St.same.has(name) ? `${label} · same` : label;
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
  let a = [St.src, ...St.src.querySelectorAll("*")].slice(0, 60);
  St.same.clear();
  St.nodes.forEach((node, i) => {
    const b = [node, ...node.querySelectorAll("*")].slice(0, 60);
    // Compare each state to the default with the same text and direction.
    if (St.states[i].state === "default") {
      a = b;
      return;
    }
    if (a.length !== b.length) return;
    for (let k = 0; k < a.length; k++) {
      const x = getComputedStyle(a[k]), y = getComputedStyle(b[k]);
      for (const p of LOOKS) if (x.getPropertyValue(p) !== y.getPropertyValue(p)) return;
    }
    St.same.add(St.states[i].name);
  });
}
