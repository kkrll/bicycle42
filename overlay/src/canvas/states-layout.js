// Where the boxes of Edit's States stage go: pure geometry, no DOM.
//
// One cell is the element at one state. With one content row (the element alone) the cells are a
// grid of `states` boxes: `auto` picks the number of columns that draws them largest (fewer
// columns on a tie), `row` puts them all in one row, `column` all in one column. With more content
// rows the cells are a matrix, a content row by a state: `row` has the states across and the
// contents down, `column` the states down and the contents across, `auto` whichever draws them
// larger (`row` on a tie).
//
// Units: `width`/`height` are one cell's size in CSS px before scaling; everything returned is in
// the view's px, after scaling. The top TOP px are the toolbar's, and each box has LABEL px above
// it for its label, at every zoom. Gaps are in the view's px: GAP page px scaled, but never under
// MIN_GAP (they stay readable when the grid is drawn small) nor over MAX_GAP; the gap between two
// contents is SPLIT times that between two states, so the matrix reads as rows of one thing.
//
// `zoom` 0 fits the grid in the view (FILL of it, up to MAX times); any other number is the scale
// itself, and the grid may then be larger than the view: it stays centred, and panning is the
// caller's.

export const TOP = 60; // the toolbar's room, in the view's px
export const LABEL = 26; // a label's room above each box, in the view's px
export const GAP = 40; // between two boxes, in the page's px (scaled)
export const MIN_GAP = 16, MAX_GAP = 48; // the gap's bounds, in the view's px
export const SPLIT = 1.5; // the gap between two contents, in gaps between two states
export const FILL = 0.84, MAX = 3;

export const TIGHT_GAP = 4; // the least a gap may shrink to when many rows must fit a small view
export const ROOM = 0.5; // labels and gaps take at most this share of the room, when they can

const gapAt = (s, min = MIN_GAP) => Math.min(MAX_GAP, Math.max(min, GAP * s));
const count = (n) => (Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1);
const size = (n) => (Number.isFinite(n) && n > 0 ? n : 1);

/** A grid's size at scale `s`: `cols` × `rows` boxes of w × h, `gx`/`gy` the gaps (in gaps). */
function extent(g, w, h, s) {
  const gap = gapAt(s, g.min);
  return {
    W: g.cols * w * s + (g.cols - 1) * gap * g.gx,
    H: g.rows * (LABEL + h * s) + (g.rows - 1) * gap * g.gy,
  };
}

/** The largest scale (up to MAX) at which the grid fits in aw × ah; 0 when not even a point does. */
function fitScale(g, w, h, aw, ah) {
  const fits = (s) => {
    const e = extent(g, w, h, s);
    return e.W <= aw + 1e-9 && e.H <= ah + 1e-9;
  };
  if (fits(MAX)) return MAX;
  let lo = 0, hi = MAX;
  for (let i = 0; i < 48; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

/**
 * @param {{ width: number, height: number, vw: number, vh: number, states: number, rows?: number,
 *   layout?: "auto" | "row" | "column", zoom?: number }} o
 * @returns {{ scale: number, positions: { x: number, y: number }[], width: number, height: number,
 *   cols: number, rows: number, across: "states" | "contents" }}
 *   positions are by content, then state (index = content · states + state): each box's top left.
 *   `cols`/`rows` are the grid's; `across` says what runs along a row of a matrix ("states" for a
 *   single content too).
 */
export function statesLayout(o) {
  const w = size(o.width), h = size(o.height);
  const vw = Math.max(0, o.vw || 0), vh = Math.max(0, o.vh || 0);
  const n = count(o.states), m = count(o.rows ?? 1);
  const layout = o.layout === "row" || o.layout === "column" ? o.layout : "auto";
  const aw = FILL * vw, ah = FILL * Math.max(0, vh - TOP);

  // The candidate grids: { cols, rows, gx, gy, across, at(c, k) → [col, row] }.
  /** @type {{ cols: number, rows: number, gx: number, gy: number, min?: number, across: "states" | "contents", at: (c: number, k: number) => [number, number] }[]} */
  let grids;
  if (m === 1) {
    const wrap = (cols) => ({ cols, rows: Math.ceil(n / cols), gx: 1, gy: 1, across: /** @type {const} */ ("states"), at: (_c, k) => /** @type {[number, number]} */ ([k % cols, Math.floor(k / cols)]) });
    if (layout === "row") grids = [wrap(n)];
    else if (layout === "column") grids = [wrap(1)];
    else grids = Array.from({ length: n }, (_, i) => wrap(i + 1));
  } else {
    const across = { cols: n, rows: m, gx: 1, gy: SPLIT, across: /** @type {const} */ ("states"), at: (c, k) => /** @type {[number, number]} */ ([k, c]) };
    const down = { cols: m, rows: n, gx: SPLIT, gy: 1, across: /** @type {const} */ ("contents"), at: (c, k) => /** @type {[number, number]} */ ([c, k]) };
    grids = layout === "row" ? [across] : layout === "column" ? [down] : [across, down];
  }
  // Many rows in a small view (7 contents on a phone-sized window): the labels and the gaps alone
  // could fill it, so the least gap shrinks (never under TIGHT_GAP) until they take at most ROOM.
  for (const g of grids) {
    const tight = (span, gaps, fixed) => (gaps > 0 ? (ROOM * span - fixed) / gaps : MIN_GAP);
    const ym = tight(ah, (g.rows - 1) * g.gy, g.rows * LABEL);
    const xm = tight(aw, (g.cols - 1) * g.gx, 0);
    g.min = Math.max(TIGHT_GAP, Math.min(MIN_GAP, ym, xm));
  }
  let best = grids[0], fit = -1;
  for (const g of grids) {
    const s = fitScale(g, w, h, aw, ah);
    if (s > fit + 1e-6) {
      best = g;
      fit = s;
    }
  }

  let s;
  if (Number.isFinite(o.zoom) && /** @type {number} */ (o.zoom) > 0) s = /** @type {number} */ (o.zoom);
  else {
    s = Math.max(fit, 0.01);
    s = Math.abs(s - 1) < 0.05 ? 1 : Math.round(s * 1000) / 1000;
  }

  const gap = gapAt(s, best.min), bw = w * s, bh = h * s;
  const { W, H } = extent(best, w, h, s);
  const x0 = (vw - W) / 2, y0 = TOP + (vh - TOP - H) / 2;
  const stepX = bw + gap * best.gx, stepY = LABEL + bh + gap * best.gy;
  const positions = [];
  for (let c = 0; c < m; c++)
    for (let k = 0; k < n; k++) {
      const [col, row] = best.at(c, k);
      positions.push({ x: Math.round(x0 + col * stepX), y: Math.round(y0 + row * stepY + LABEL) });
    }
  return { scale: s, positions, width: Math.round(W), height: Math.round(H), cols: best.cols, rows: best.rows, across: best.across };
}

// ── Which cells: the original's states, and the content presets ─────────────────────────────

/**
 * The cells of the stage after the original's default (which the caller always puts first).
 * @template {{ name: string, force?: string, set?: (n: Element) => void }} S
 * @param {S[]} states the visible states, without "default"
 * @param {string[]} presets the enabled content presets, without "original"
 * @param {boolean} cross a single control: every preset at every state (a matrix); otherwise each
 *   preset at its default only, all in one wrapping grid
 * @returns {{ cells: (S & { state: string, preset?: string })[], columns: number, rows: number }}
 *   `columns`/`rows` are statesLayout's `states`/`rows` (the original's default counted).
 */
export function stateCells(states, presets, cross) {
  const seen = new Set();
  const own = (Array.isArray(states) ? states : []).filter((s) => {
    if (!s || typeof s.name !== "string" || !s.name || s.name === "default" || seen.has(s.name)) return false;
    seen.add(s.name);
    return true;
  });
  const pre = [...new Set((Array.isArray(presets) ? presets : []).filter((p) => typeof p === "string" && p && p !== "original"))];
  /** @type {any[]} */
  const cells = own.map((s) => ({ ...s, state: s.name }));
  for (const preset of pre) {
    cells.push({ name: `${preset}-default`, state: "default", preset });
    if (cross) for (const s of own) cells.push({ ...s, name: `${preset}-${s.name}`, state: s.name, preset });
  }
  return cross
    ? { cells, columns: own.length + 1, rows: pre.length + 1 }
    : { cells, columns: cells.length + 1, rows: 1 };
}

// ── Whether to cross: a single control, not a card or a form ────────────────────────────────

const CONTROL_TAGS = new Set(["BUTTON", "A", "INPUT", "TEXTAREA", "SELECT", "SUMMARY"]);
const CONTROL_ROLES = new Set(["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "textbox", "searchbox", "combobox", "slider", "spinbutton"]);
const FIELD_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
// What makes an element more than a control: a card's, a form's or a table's parts.
const BLOCKS = new Set(["FORM", "TABLE", "THEAD", "TBODY", "TR", "TD", "TH", "UL", "OL", "LI", "DL", "ARTICLE", "SECTION", "ASIDE", "HEADER", "FOOTER", "NAV", "MAIN", "FIELDSET", "H1", "H2", "H3", "H4", "H5", "H6", "P", "IMG", "PICTURE", "VIDEO", "FIGURE", "IFRAME", "BLOCKQUOTE", "PRE", "HR"]);

const tagOf = (el) => String(el?.tagName || "").toUpperCase();
const attr = (el, n) => (typeof el?.getAttribute === "function" ? el.getAttribute(n) : null);
const kids = (el) => [...(el?.childNodes || el?.children || [])].filter((k) => k && k.nodeType === 1);

/** A control by itself: a button, a link, a field or an element with a control's role. */
function control(el) {
  const t = tagOf(el);
  if (t === "INPUT") return (attr(el, "type") || "").toLowerCase() !== "hidden";
  if (t === "A") return attr(el, "href") !== null || CONTROL_ROLES.has(attr(el, "role") || "");
  if (CONTROL_TAGS.has(t)) return true;
  return CONTROL_ROLES.has((attr(el, "role") || "").trim().split(/\s+/)[0]);
}
/** Every element under el (not el), depth first. */
function* below(el, depth = 0) {
  if (depth > 64) return;
  for (const k of kids(el)) {
    yield k;
    yield* below(k, depth + 1);
  }
}

/**
 * Whether the selected element is one control, so the stage shows every content preset at every
 * state: a button, a link, a field, an element with a control's role, or a label around a single
 * field. A card, a form, a table or a group of controls is not (it shows each preset once).
 * Reads the markup only (tagName, attributes, childNodes).
 * @param {Element | null | undefined} src
 */
export function crossContent(src) {
  if (!src || src.nodeType !== 1) return false;
  const t = tagOf(src);
  if (BLOCKS.has(t)) return false;
  const inner = [...below(src)];
  if (inner.some((k) => BLOCKS.has(tagOf(k)))) return false;
  const controls = inner.filter(control);
  if (t === "LABEL") return controls.length === 1 && FIELD_TAGS.has(tagOf(controls[0]));
  // A control with another control in it (a link around buttons) is a group, not one control.
  return control(src) && controls.length === 0;
}
