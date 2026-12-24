import { attached, readPass } from "../frames.js";
import { modeOn } from "../mode.js";
import { bboxOf, component, docToViewRect, editSel, q, rectOf, vp } from "../page.js";
import { S } from "../state.js";
import { flow, SIDES } from "./select.js";
import { writableProperty, writableValue } from "./script-css.js";
import { assertIdle, diffOwn, ownElsewhere, resetOwn, setOwn, unsentEdits } from "./script-edits.js";
import { C, EMPTY, num } from "./state.js";
import { range } from "./structure.js";

// ── what the host's scripts may do with the selection ───────────────────────────────────────
// Code Mode's b42.canvas: the element selected in edit mode, or what the note in progress is
// about. No selector is taken: a script sees, and changes, what the reviewer pointed at. It can
// only preview a style (set, diff, reset: script-edits.js), as one more unsent edit of the
// reviewer's batch; nothing is sent from here. The page's words, its attributes' values and its
// addresses stay out of every answer.
const MAX_ELEMENTS = 20;
const MAX_SELECTOR = 500;
const MAX_VALUE = 200;

/** What styles() gives when no property is named. */
const COMMON = [
  "display", "position", "top", "right", "bottom", "left", "z-index", "box-sizing", "width", "height",
  "min-width", "max-width", "min-height", "max-height", "padding", "margin", "overflow",
  "flex-direction", "flex-wrap", "flex", "align-items", "align-self", "justify-content", "row-gap", "column-gap",
  "grid-template-columns", "grid-template-rows",
  "font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "text-align",
  "text-transform", "text-decoration", "white-space", "color",
  "background-color", "background-image", "border-width", "border-style", "border-color", "border-radius",
  "box-shadow", "opacity", "transform",
];
/** What can be asked for by name besides. A list and not a pattern: `content`, the page's own
 *  variables and what a browser adds next may carry words or addresses. (No `cursor`: under review it is the layer's, not the page's.) */
const READABLE = new Set([...COMMON,
  ...SIDES.flatMap((s) => [`padding-${s}`, `margin-${s}`, `border-${s}-width`, `border-${s}-style`, `border-${s}-color`]),
  "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius",
  "inset", "gap", "order", "flex-grow", "flex-shrink", "flex-basis", "align-content", "justify-items", "justify-self",
  "place-items", "place-content", "place-self", "grid-auto-flow", "grid-auto-columns", "grid-auto-rows", "grid-column", "grid-row",
  "float", "clear", "visibility", "aspect-ratio", "object-fit", "object-position", "overflow-x", "overflow-y", "overflow-wrap",
  "text-overflow", "text-wrap", "text-indent", "text-shadow", "text-underline-offset", "text-decoration-line",
  "text-decoration-color", "text-decoration-style", "text-decoration-thickness", "word-break", "word-spacing", "hyphens",
  "vertical-align", "writing-mode", "direction", "font-stretch", "font-variant-numeric", "font-feature-settings",
  "font-variation-settings", "font-optical-sizing", "-webkit-line-clamp", "-webkit-font-smoothing",
  "column-count", "column-width", "list-style-type", "list-style-position",
  "background-size", "background-position", "background-repeat", "background-clip", "background-origin", "background-attachment",
  "background-blend-mode", "mix-blend-mode", "isolation", "outline-width", "outline-style", "outline-color", "outline-offset",
  "filter", "backdrop-filter", "clip-path", "transform-origin", "translate", "rotate", "scale", "perspective",
  "transition", "transition-property", "transition-duration", "transition-delay", "transition-timing-function",
  "animation-duration", "animation-delay", "animation-timing-function", "animation-iteration-count", "animation-direction", "animation-fill-mode",
  "pointer-events", "user-select", "resize", "accent-color", "caret-color", "color-scheme",
  "fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap", "stroke-linejoin",
  "scroll-snap-type", "scroll-snap-align", "scroll-behavior", "container-type", "contain", "will-change",
]);

const r2 = (n) => Math.round(n * 100) / 100 || 0; // (|| 0: no -0, and no NaN)
const box = (r) => ({ x: r2(r.x), y: r2(r.y), w: r2(r.w), h: r2(r.h) });
const cut = (s, max) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** The reviewer's selection now, or null. Preview has none, nor has a note already on its way. */
function current() {
  if (!S.enabled) return null;
  const mode = modeOn();
  let els;
  if (mode === "canvas") {
    // (The page may have built it anew since the last frame: found as the frame finds it, unwritten.)
    const sel = attached(C.sel) ? C.sel : q(C.selRs);
    if (!sel) return null;
    els = [sel, ...range.filter((el) => el !== sel && attached(el))];
  } else if (mode === "notes" && !S.pending) els = S.sel.filter(attached);
  else return null;
  const area = mode === "notes" ? S.area : null, strokes = mode === "notes" ? S.strokes : [];
  if (!els.length && !area && !strokes.length) return null;
  return { mode, els, area, strokes };
}

/** What every answer starts with. `previewing`: edits not yet in the page's code are on show. */
const head = (s) => ({
  mode: s.mode,
  count: s.els.length,
  ...(s.els.length > MAX_ELEMENTS ? { truncated: true } : {}),
  previewing: !!C.typeTimer || !!C.edit || !!C.drag || C.snap !== EMPTY || C.sent.length > 0,
});
const each = (s, fn) => s.els.slice(0, MAX_ELEMENTS).map(fn);

/** Which element: its selector (null when too long to be whole: half of one names another). */
function who(el) {
  const selector = editSel(el);
  return { selector: selector.length <= MAX_SELECTOR ? selector : null, tag: cut(el.localName, 80) };
}

const visible = (el) => {
  const r = rectOf(el);
  return r.w > 0 && r.h > 0 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
};

function summary(el) {
  const c = component(el);
  const classes = (el.getAttribute("class") || "").split(/\s+/).filter(Boolean);
  return {
    ...who(el),
    ...(el.id ? { id: cut(el.id, 120) } : {}),
    classes: classes.slice(0, 20).map((n) => cut(n, 80)),
    ...(c ? { component: { framework: c.framework, name: cut(c.name, 100), ...(c.source ? { source: cut(c.source.replace(/^[a-z][a-z-]*:\/\/[^/]*/i, "").replace(/[?#][^:]*/, ""), 300) } : {}) } } : {}),
    rect: box(rectOf(el)),
    visible: visible(el),
    children: el.childElementCount,
    inFrame: el.ownerDocument !== document,
  };
}

/** The room between two boxes on each axis; below 0 they overlap on it by that much. */
const between = (a, b) => ({
  x: r2(Math.max(b.x - a.x - a.w, a.x - b.x - b.w)),
  y: r2(Math.max(b.y - a.y - a.h, a.y - b.y - b.h)),
});

const sides = (cs, name) => Object.fromEntries(SIDES.map((s) => [s, r2(num(cs.getPropertyValue(name.replace("$", s))))]));

/** The nearest element that cuts this one off, and by how much on each side. An absolute element
 *  is only cut by what it is placed in, a fixed one by nothing (unless something transformed). */
function clippedBy(el) {
  const r = rectOf(el);
  for (let cur = el; ;) {
    const placed = /absolute|fixed/.test(getComputedStyle(cur).position);
    const P = placed ? cur.offsetParent : cur.parentElement;
    if (!P || P === P.ownerDocument.body || P === P.ownerDocument.documentElement) return null;
    cur = P;
    const cs = getComputedStyle(P);
    if (cs.display === "inline" || cs.display === "contents") continue;
    const cutX = cs.overflowX !== "visible", cutY = cs.overflowY !== "visible";
    if (!cutX && !cutY) continue;
    const p = rectOf(P), kx = p.w / P.offsetWidth || 1, ky = p.h / P.offsetHeight || 1;
    const x = p.x + P.clientLeft * kx, y = p.y + P.clientTop * ky;
    const by = {
      top: cutY ? r2(Math.max(0, y - r.y)) : 0,
      right: cutX ? r2(Math.max(0, r.x + r.w - x - P.clientWidth * kx)) : 0,
      bottom: cutY ? r2(Math.max(0, r.y + r.h - y - P.clientHeight * ky)) : 0,
      left: cutX ? r2(Math.max(0, x - r.x)) : 0,
    };
    // (half a pixel is rounding, not a cut)
    if (SIDES.some((s) => by[s] > 0.5)) return { ...who(P), overflowX: cs.overflowX, overflowY: cs.overflowY, by };
  }
}

function measured(el, view, flows) {
  const cs = getComputedStyle(el), r = rectOf(el);
  const boxed = cs.display !== "inline" && cs.display !== "contents";
  const padding = sides(cs, "padding-$"), border = sides(cs, "border-$-width"), margin = sides(cs, "margin-$");
  const out = {
    ...who(el),
    rect: box(r),
    page: { x: r2(r.x + view.scrollX), y: r2(r.y + view.scrollY) },
    visible: visible(el),
    inViewport: r.x < view.w && r.y < view.h && r.x + r.w > 0 && r.y + r.h > 0,
    /** Before transforms: with `rect` it tells how much the element is scaled. */
    layout: typeof el.offsetWidth === "number" ? { w: el.offsetWidth, h: el.offsetHeight } : null,
    padding, border, margin,
    overflow: null,
    clippedBy: clippedBy(el),
    parent: null,
    previous: null,
    next: null,
  };
  // (An inline element has no scroll box of its own: the browser says 0 for all of it.)
  if (boxed) out.overflow = {
    x: Math.max(0, el.scrollWidth - el.clientWidth), y: Math.max(0, el.scrollHeight - el.clientHeight),
    overflowX: cs.overflowX, overflowY: cs.overflowY, textOverflow: cut(cs.textOverflow, 40),
    scrollLeft: r2(el.scrollLeft), scrollTop: r2(el.scrollTop),
    clientWidth: el.clientWidth, clientHeight: el.clientHeight, scrollWidth: el.scrollWidth, scrollHeight: el.scrollHeight,
  };
  const P = el.localName === "body" || el.localName === "html" ? null : el.parentElement;
  if (!P) return out;
  const p = rectOf(P), pcs = getComputedStyle(P);
  out.parent = {
    ...who(P), rect: box(p), display: cut(pcs.display, 40), rowGap: r2(num(pcs.rowGap)), columnGap: r2(num(pcs.columnGap)),
    /** From the parent's outer edges to the element's; below 0 it sticks out. */
    distance: { top: r2(r.y - p.y), right: r2(p.x + p.w - r.x - r.w), bottom: r2(p.y + p.h - r.y - r.h), left: r2(r.x - p.x) },
  };
  if (!flows.has(P)) flows.set(P, flow(P));
  const row = flows.get(P), i = row.findIndex((f) => f.el === el);
  const near = (f) => (f ? { ...who(f.el), rect: box(f.r), gap: between(r, f.r) } : null);
  if (i >= 0) {
    out.previous = near(row[i - 1]);
    out.next = near(row[i + 1]);
  }
  return out;
}

/** Each selected element against the one before it: the room between, and which lines they share. */
function pairs(els) {
  const out = [];
  for (let i = 1; i < els.length; i++) {
    const a = rectOf(els[i - 1]), b = rectOf(els[i]);
    const same = (m, n) => Math.abs(m - n) <= 0.5;
    out.push({
      from: i - 1, to: i, gap: between(a, b),
      aligned: [
        same(a.x, b.x) && "left", same(a.x + a.w / 2, b.x + b.w / 2) && "center-x", same(a.x + a.w, b.x + b.w) && "right",
        same(a.y, b.y) && "top", same(a.y + a.h / 2, b.y + b.h / 2) && "center-y", same(a.y + a.h, b.y + b.h) && "bottom",
      ].filter(Boolean),
      sameWidth: same(a.w, b.w), sameHeight: same(a.h, b.h),
    });
  }
  return out;
}

/** A computed value without the addresses in it. */
function valueOf(cs, prop) {
  const v = cs.getPropertyValue(prop).trim().replace(/url\(\s*(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|(?:\\[\s\S]|[^)\\])*)\s*\)/gi, "url(…)");
  return /:\/\/|\bdata:/i.test(v) ? "(hidden)" : cut(v, MAX_VALUE);
}

function propertyOf(key) {
  if (typeof key !== "string" || !key || key.length > 64) throw new Error("styles: the property must be a CSS property's name");
  const prop = key.trim().replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); // (fontSize is font-size)
  if (!READABLE.has(prop)) throw new Error(`styles: "${cut(key, 40)}" is not a property that can be read here. Layout, type, colour, border and motion properties can; content, addresses and custom properties cannot.`);
  return prop;
}

/** canvas.set, canvas.diff, canvas.reset: a style previewed on what is selected in Edit. */
function preview(op, key, value) {
  if (op !== "canvas.set" && value !== undefined) throw new Error(`${op} takes no value`);
  const s = current();
  if (!s || s.mode !== "canvas") throw new Error("Nothing is selected in Edit. Ask the reviewer to select an element there: a style can be previewed only on that.");
  assertIdle();
  const read = (el, prop) => valueOf(getComputedStyle(el), prop);
  const answer = (more, elements) => ({
    ...head(s), unsent: unsentEdits(), elsewhere: ownElsewhere(s.els), ...more, elements,
  });
  if (op === "canvas.diff") {
    const shown = diffOwn(s.els.slice(0, MAX_ELEMENTS), read);
    return answer({}, each(s, (el) => ({ ...who(el), changes: shown.get(el) || [] })));
  }
  if (op === "canvas.reset") {
    const gone = resetOwn(s.els);
    return answer({ changed: gone.size > 0 }, each(s, (el) => ({ ...who(el), removed: gone.get(el) || [] })));
  }
  if (s.els.length > MAX_ELEMENTS) throw new Error(`set: ${MAX_ELEMENTS} selected elements is the limit`);
  const property = writableProperty(key), written = writableValue(property, value, s.els);
  const { changed, values } = setOwn(s.els, property, written, read);
  return answer({ property, value: written, changed }, values.map(({ el, from, to }) => ({ ...who(el), from, to })));
}

/** One question about the reviewer's selection, or one style previewed on it, answered at once in
 *  plain JSON.
 *  @param {{ op: string, key?: string, value?: unknown }} command
 *  @returns {any} */
export function canvasCommand(command) {
  const { op, key, value } = command || {};
  const writes = ["canvas.set", "canvas.diff", "canvas.reset"].includes(op);
  if (!writes && !["canvas.selection", "canvas.measure", "canvas.styles"].includes(op)) throw new Error(`Unknown canvas command: ${String(op).slice(0, 40)}`);
  if (key !== undefined && op !== "canvas.styles" && op !== "canvas.set") throw new Error(`${op} takes no property`);
  if (writes) return preview(op, key, value);
  const props = key === undefined ? COMMON : [propertyOf(key)];
  return readPass(() => {
    const s = current();
    if (op === "canvas.selection") {
      if (!s) return null;
      return {
        ...head(s),
        elements: each(s, summary),
        ...(s.area ? { area: box(docToViewRect(s.area)) } : {}),
        ...(s.strokes.length ? { drawing: { strokes: s.strokes.length, rect: box(docToViewRect(bboxOf(s.strokes.flat()))) } } : {}),
      };
    }
    if (!s) throw new Error("Nothing is selected. Ask the reviewer to select an element in Edit, or to start a note on one.");
    if (!s.els.length) throw new Error("The note is about an area or a drawing, not an element. canvas.selection() has its box.");
    if (op === "canvas.styles") return { ...head(s), elements: each(s, (el) => {
      const cs = getComputedStyle(el);
      return { ...who(el), styles: Object.fromEntries(props.map((p) => [p, valueOf(cs, p)])) };
    }) };
    const view = vp(), flows = new Map();
    return {
      ...head(s),
      viewport: view,
      elements: each(s, (el) => measured(el, view, flows)),
      between: pairs(s.els.slice(0, MAX_ELEMENTS)),
    };
  });
}
