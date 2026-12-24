import { S } from "./state.js";
import { icon } from "./ui.js";
import { adopt, rectOf } from "./page.js";
import { kick, pool } from "./render.js";
import { hostEl, root, styleVersion, variantsEl } from "./mount.js";
import { C as Canvas } from "./canvas/state.js";
import { M as Motion } from "./motion/model.js";
import * as Hover from "./hover.js";
import STYLES from "./variant-compare.css";

// ── compare ─────────────────────────────────────────────────────────────────────────────────
// The options of a /variants group next to each other on the page, to be used: they are the
// page's own elements where the page put them, not copies or pictures. One stylesheet makes the
// wrapper a row that wraps, and nothing is written on the page's elements, so a re-render can't
// undo it and taking the sheet away puts the page back. Each option keeps the width it has when
// it is shown alone: what fits stands side by side, what is wide goes one under another.
// variants.js decides what is on show (drawCompare is told each frame) and must not hide those
// options itself meanwhile. While this layout is up the page has its pointer and keys (input.js
// asks `interacting`), whatever mode is on.
// Leave air around each live component without changing its box or adding a wrapper.
const FRAME = 10;
const GAP = 44;
const ROW = 88;
const LABEL = FRAME + 10 + 28; // component top to label top, including the 28px label
const TAG_W = 176; // a narrow option's cell is this wide, for its label
const MARK = "data-b42-comparing"; // on the root: the layer's cursor rules step aside

const L = {
  g: /** @type {any} */ (null), // the group laid out now
  width: 0, // the window's width the options were measured at
  styles: -1, // the page's stylesheets they were measured with: a hot reload may bring an option before its styles
  specs: /** @type {WeakMap<Element, { as: string, css: string }>} */ (new WeakMap()), // each option's own rule, and what it was measured as
  css: "",
  favourites: "", // the id of the group whose starred options alone are shown
  selected: "",
  left: /** @type {any} */ (null), // where a comparison was scrolled to, for when it comes back
  command: /** @type {(command: any) => unknown} */ (() => {}),
  tick: 0,
};
let sheet = /** @type {CSSStyleSheet | null} */ (null);
let ui = /** @type {any} */ (null);

/** The page is used as it is: the options are side by side, and no note is being written or sent. */
export const interacting = () => !!L.g && !(S.enabled && S.card) && !S.pending;

/** The modes hear no move of the pointer meanwhile, so what one had outlined under it goes here. */
export function dropHover() {
  if (!S.hover && !Canvas.hover && !Motion.hover) return;
  S.hover = Canvas.hover = Motion.hover = null;
  kick();
}

/** A button's command. What cannot be done now (a note is open, nothing to undo) is said in the bar. */
function run(op, more = {}) {
  if (!L.g) return;
  say("");
  try {
    L.command({ op, group: L.g.id, ...more });
  } catch (err) {
    say(err instanceof Error ? err.message : String(err));
  }
  kick();
}

let saying = 0;
function say(words) {
  clearTimeout(saying);
  if (ui) ui.say.textContent = words;
  if (words) saying = window.setTimeout(() => say(""), 4000);
}

// With review off nothing else asks for a frame (render.js), and Compare works there too.
const follow = () => void (S.enabled || kick());
const FOLLOWED = ["scroll", "resize", "pointerup", "keyup"];

/** Esc on the layer's own labels or panel ends the comparison. On the page it is the page's (a menu closes at it). */
export function compareEscape() {
  run("compare", { value: false });
}

// (An id in :not() adds an id's weight and matches nothing: over the page's own !important rules.)
const wrapper = (id) => `[data-b42-variants="${CSS.escape(id)}"]:not(#b42-none)`;
const option = (k) => `[data-b42-variant="${CSS.escape(k)}"]`;

function write(css) {
  if (css === L.css) return;
  if (!sheet) sheet = new CSSStyleSheet();
  sheet.replaceSync((L.css = css));
  adopt(sheet, !!css);
}

/** What an option needs to stay as it is alone in the wrapper. The others are out of the flow
 *  meanwhile and not hidden: hiding would take the focus and the scroll from what is in them. */
function measure(g, o) {
  write(`${wrapper(g.id)} > [data-b42-variant] { transition: none !important; }
${wrapper(g.id)} > [data-b42-variant]:not(${option(o.k)}) { position: absolute !important; }`);
  const cs = getComputedStyle(o.el);
  const width = parseFloat(cs.width); // (as `width` means it for this element: its box-sizing is in it)
  let css = "";
  let w = o.el.getBoundingClientRect().width;
  if (cs.display === "contents") css = "display: flow-root !important; width: 100% !important; ";
  // A button or a chip is as wide as its words, and goes on being so when they change.
  else if (!cs.display.startsWith("inline-") && Number.isFinite(width))
    // (A hair over: the width as text is rounded, and a line of words must not wrap for that.)
    css = `flex: 0 0 auto !important; width: ${width + 0.02}px !important; min-width: 0 !important; max-width: none !important; `;
  if (cs.position === "absolute" || cs.position === "fixed") css += "transform: none !important; translate: none !important; ";
  if (cs.position !== "static") css += "position: relative !important; inset: auto !important; ";
  if (cs.display === "contents") w = TAG_W;
  return `${css}margin: 0 ${Math.max(0, Math.ceil(TAG_W - w))}px ${FRAME + 2}px 0 !important;`;
}

/** What says how wide an option is, as far as its root shows it: a hot reload may write another
 *  design into the element that is there. */
const madeOf = (o) => `${o.label}|${o.el.getAttribute("class") || ""}|${o.el.style?.width}|${o.el.style?.maxWidth}|${o.el.style?.display}`;

function layout(g, shown) {
  if (L.width !== window.innerWidth || L.styles !== styleVersion) {
    L.width = window.innerWidth;
    L.styles = styleVersion;
    L.specs = new WeakMap();
  }
  const fresh = g.options.filter((o) => L.specs.get(o.el)?.as !== madeOf(o));
  const x = window.scrollX, y = window.scrollY;
  for (const o of fresh) L.specs.set(o.el, { as: madeOf(o), css: measure(g, o) });
  const at = wrapper(g.id);
  write(`${at} { display: flex !important; flex-flow: row wrap !important; place-content: flex-start !important; align-items: flex-start !important;
  gap: ${ROW - FRAME - 2}px ${GAP}px !important; height: auto !important; max-height: none !important; overflow: visible !important; scroll-margin-top: 72px; }
${at}::before { content: "" !important; display: block !important; position: static !important; flex: 0 0 100% !important; box-sizing: border-box !important;
  height: 0 !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: none !important; pointer-events: none !important; }
${at} > [data-b42-variant]:not(${shown.map((o) => option(o.k)).join(", ")}) { display: none !important; }
${shown.map((o) => `${at} > ${option(o.k)} { ${L.specs.get(o.el)?.css} }`).join("\n")}`);
  // The page was shorter while the options were measured one by one, which may have moved its scroll.
  if (fresh.length) scrollBack(x, y);
}

function scrollBack(x, y) {
  document.documentElement.scrollHeight; // the new layout first: the scroll is cut to it
  if (window.scrollX !== x || window.scrollY !== y) window.scrollTo({ left: x, top: y, behavior: "instant" });
}

const inView = (r) => r.y + r.h > 0 && r.y < window.innerHeight;

function start(g) {
  if (Hover.holding()) Hover.release();
  dropHover();
  document.documentElement.toggleAttribute(MARK, true);
  L.g = g;
  for (const t of FOLLOWED) window.addEventListener(t, follow, { capture: true, passive: true });
  L.tick = window.setInterval(follow, 250);
}

function stop() {
  if (!L.g) return;
  const el = L.g.el;
  const seen = el.isConnected && inView(rectOf(el));
  const y = window.scrollY;
  for (const t of FOLLOWED) window.removeEventListener(t, follow, { capture: true });
  clearInterval(L.tick);
  write("");
  document.documentElement.toggleAttribute(MARK, false);
  L.g = null;
  L.specs = new WeakMap(); // measured again next time: the options may have changed
  if (ui) {
    pool(ui.cells, 0, makeCell);
    ui.bar.hidden = true;
  }
  if (!el.isConnected) return;
  // The page is shorter again: what was looked at stays in the window.
  if (seen && !inView(rectOf(el))) el.scrollIntoView({ block: "nearest", behavior: "instant" });
  L.left = { el, y, after: window.scrollY };
}

function button(cls, run) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.addEventListener("click", run);
  return b;
}
const name = (b, title) => {
  b.title = title;
  b.setAttribute("aria-label", title);
};

function makeCell() {
  const cell = /** @type {any} */ (document.createElement("div"));
  cell._ring = Object.assign(document.createElement("i"), { className: "cp-ring" });
  cell._tag = Object.assign(document.createElement("div"), { className: "cp-tag" });
  cell._tag.setAttribute("role", "group");
  cell._pick = button("cp-pick", () => run("show", { key: cell._o.k }));
  cell._pick.append(document.createElement("span"));
  cell._star = button("cp-star", () => run("star", { key: cell._o.k, value: !cell._o.starred }));
  cell._drop = button("cp-drop", () => run("remove", { key: cell._o.k }));
  cell._drop.innerHTML = icon("x", 14);
  cell._tag.append(cell._pick, cell._star, cell._drop);
  // Reached with Tab, a label may be out of the window: its option is brought into it.
  cell._tag.addEventListener("focus", () => {
    if (cell._o && !inView(rectOf(cell._o.el))) cell._o.el.scrollIntoView({ block: "center", behavior: "instant" });
  }, true);
  cell.append(cell._ring, cell._tag);
  return cell;
}

function makeUi() {
  const el = document.createElement("div");
  el.className = "compare";
  const style = document.createElement("style");
  style.textContent = STYLES;
  const cells = document.createElement("div");
  const bar = document.createElement("div");
  bar.className = "cp-bar";
  bar.hidden = true;
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Comparing variants");
  const only = button("cp-only", () => {
    const stars = L.g.options.filter((o) => o.starred);
    L.favourites = L.favourites ? "" : L.g.id;
    // The chosen one is always one that can be seen.
    if (L.favourites && !stars.some((o) => o.selected)) run("show", { key: stars[0].k });
    kick();
  });
  const undo = button("cp-undo", () => run("undo"));
  undo.innerHTML = icon("undo");
  name(undo, "Undo the last star or discard");
  const done = button("cp-done", compareEscape);
  done.textContent = "Done";
  done.title = "Show only the chosen variant again, to keep it";
  const words = document.createElement("span");
  words.className = "cp-say";
  words.setAttribute("role", "status");
  bar.append(words, only, undo, done);
  el.append(style, cells, bar);
  root.insertBefore(el, variantsEl); // under the note's card
  ui = { cells, bar, only, say: words };
}

/** Something of the page's lies over this place: a menu or a dialog it opened, its sticky header.
 *  A label is in the browser's top layer and would cover it. (What reaches out of its own option
 *  is no reason: a glow around a card is there all the time.) */
function covered(g, el, x, y, w) {
  return [x + 4, x + w / 2, x + w - 4].some((px) => {
    const top = document.elementsFromPoint(px, y + 14).find((n) => n !== hostEl);
    return !!top && !top.contains(g.el) && !el.contains(top);
  });
}

function draw(g, shown) {
  if (!ui) makeUi();
  const cells = pool(ui.cells, shown.length, makeCell);
  const stars = g.options.filter((o) => o.starred).length;
  // The words first, then every place is read, then written.
  shown.forEach((o, i) => {
    const cell = cells[i];
    cell._o = o;
    const original = o.k === "0"; // it always stays
    const full = !o.starred && stars >= 5; // (as many as a round keeps)
    const drawn = `${o.k}|${o.label}|${o.starred}|${o.selected}|${full}`;
    if (cell._drawn === drawn) return;
    cell._drawn = drawn;
    const title = original ? "Original" : `${o.k}${o.label ? ` · ${o.label}` : ""}`;
    cell._pick.firstChild.textContent = title;
    cell._tag.setAttribute("aria-label", title);
    name(cell._pick, `Choose ${title}`);
    cell._pick.setAttribute("aria-pressed", String(!!o.selected));
    cell._star.hidden = cell._drop.hidden = original;
    cell._star.disabled = full;
    cell._star.textContent = o.starred ? "★" : "☆";
    cell._star.setAttribute("aria-pressed", String(!!o.starred));
    name(cell._star, full ? "Five are starred already" : `${o.starred ? "Unstar" : "Star"} ${title}`);
    name(cell._drop, `Discard ${title}`);
    cell._ring.classList.toggle("chosen", !!o.selected);
  });
  ui.bar.hidden = false;
  ui.only.disabled = !stars;
  const words = L.favourites ? "Show all" : `★ Favourites${stars ? ` (${stars})` : ""}`;
  if (ui.only.textContent !== words) ui.only.textContent = words;
  ui.only.setAttribute("aria-pressed", String(!!L.favourites));

  const places = shown.map((o, i) => {
    const r = rectOf(o.el);
    const max = Math.max(TAG_W, Math.min(r.w, 320));
    if (cells[i]._max !== max) cells[i]._tag.style.maxWidth = `${(cells[i]._max = max)}px`;
    return r;
  });
  const widths = cells.map((c) => c._tag.offsetWidth);
  const hidden = places.map((r, i) => covered(g, shown[i].el, r.x, r.y - LABEL, widths[i]));
  const put = (el, x, y, w = 0, h = 0) => {
    const k = `${x}|${y}|${w}|${h}`;
    if (el._at === k) return;
    el._at = k;
    el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    if (w) (el.style.width = `${w}px`), (el.style.height = `${h}px`);
  };
  const show = (el, on) => {
    if (el._on !== on) el.style.visibility = (el._on = on) ? "" : "hidden";
  };
  places.forEach((r, i) => {
    const c = cells[i];
    put(c._tag, r.x, r.y - LABEL);
    put(c._ring, r.x - FRAME, r.y - FRAME, r.w + FRAME * 2, r.h + FRAME * 2);
    show(c, !hidden[i]);
  });
}

/** Every frame, from variants.js: the group to compare, with the options on show, or null when
 *  none is compared or a picture is being taken. */
export function drawCompare(g, variantCommand) {
  L.command = variantCommand;
  if (L.g && (!g || g.id !== L.g.id)) stop();
  if (!g || !g.options.length || !g.el.isConnected) return stop();
  const selected = g.options.find((o) => o.selected);
  // The filter goes when nothing is starred, or when one without a star is chosen elsewhere.
  if (L.favourites && (L.favourites !== g.id || !(selected ? selected.starred : g.options.some((o) => o.starred)))) L.favourites = "";
  const shown = L.favourites ? g.options.filter((o) => o.starred) : g.options;
  const entering = !L.g;
  if (entering) start(g);
  L.g = g;
  layout(g, shown);
  if (entering) {
    const back = L.left;
    L.left = null;
    const top = rectOf(g.el).y;
    if (back && back.el === g.el && back.after === window.scrollY) scrollBack(window.scrollX, back.y);
    else if (top < 0 || top > window.innerHeight * 0.6) g.el.scrollIntoView({ block: "start", behavior: "instant" });
  }
  // One chosen from the panel is brought into view.
  const key = selected ? `${g.id}|${selected.k}` : "";
  if (key !== L.selected && !entering && selected && !inView(rectOf(selected.el))) selected.el.scrollIntoView({ block: "nearest", behavior: "instant" });
  L.selected = key;
  draw(g, shown);
}
