import { TOKEN_NAME } from "./suggest-model.js";

// ── the page's variables (design tokens) ────────────────────────────────────────────────────
// Read off the selected element: Chrome lists every custom property in effect on an element in
// its computed style, with the `var()`s in its value already put in. So these are the ones that
// reach this element (a theme's, a component's own, those of a media query that holds now),
// whichever stylesheet they come from, and nothing else of the page is read.

const MAX = 2000; // a page with more is not one whose tokens anyone picks from a list
const MAX_VALUE = 200;

/** The variables in effect on `el`: [{ name, value }] by name. Only names TOKEN_NAME takes. */
export function tokensOf(el) {
  if (!el || !el.isConnected) return [];
  const cs = getComputedStyle(el);
  const out = [];
  for (let i = cs.length - 1; i >= 0 && out.length < MAX; i--) {
    const name = cs[i];
    // (Tailwind's own `--tw-*` are its plumbing, on every element, not a design's tokens.)
    if (!name.startsWith("--") || name.startsWith("--tw-") || !TOKEN_NAME.test(name)) continue;
    const value = cs.getPropertyValue(name).trim();
    if (value && value.length <= MAX_VALUE && !/[\n\r]/.test(value)) out.push({ name, value });
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

// ── what a value comes to ───────────────────────────────────────────────────────────────────
// Asked of a hidden element of the layer's own, so the page is not written to. Each such question
// styles that element again, and a page has a thousand values: the ones written plainly (`#2a6df4`,
// `rgb(…)`, `12px`, `.5rem`) are read here as the engine reads them, and the others are asked
// together where they are known beforehand (learnColours, learnSizes), all written, then all read.
const HIDDEN = "position:absolute;visibility:hidden;width:0;height:0;overflow:hidden;contain:strict";
let probe = null;
/** Values kept: a big page has thousands, and past that the oldest goes, not all of them. */
const MAX_KEPT = 4000;
const sizes = new Map();
const colours = new Map();
/** A size measured against the root's font size or the view's own (`rem`, `vw`, and what is worked
 *  out of them): after either changes, without a reload, it is another size. */
const SCALED = /\d(?:rem|vw|vh|vmin|vmax|vi|vb|svh|lvh|dvh|svw|lvw|dvw)\b|(?:calc|clamp|min|max)\(/i;
let scaledAt = "";
const scale = () => `${rootSize()}|${innerWidth}x${innerHeight}`;
function checkScale() {
  const now = scale();
  if (now !== scaledAt) {
    scaledAt = now;
    sizes.clear();
  }
}
const probeIn = (host) => {
  if (!probe) {
    probe = document.createElement("div");
    probe.style.cssText = HIDDEN;
  }
  if (probe.parentNode !== host) host.appendChild(probe);
};
const keepIn = (map, value, v) => {
  if (map.size >= MAX_KEPT) map.delete(map.keys().next().value);
  map.set(value, v);
  return v;
};

/** Many values asked at once, each of a hidden element of its own: `write` puts one in the
 *  element's style, and once all are in, `read` is given each with what the element now has. */
export function askAll(values, host, write, read) {
  if (!values.length) return;
  const box = document.createElement("div");
  box.style.cssText = HIDDEN;
  const els = values.map((v) => {
    const el = box.appendChild(document.createElement("div"));
    write(el.style, v);
    return el;
  });
  host.appendChild(box);
  els.forEach((el, i) => read(values[i], el.style, getComputedStyle(el)));
  box.remove();
}
/** The values not known yet that only the engine can tell, each once. */
const unknown = (values, map, plain) => [...new Set(values)].filter((v) => !map.has(v) && plain(v) === undefined).slice(0, MAX_KEPT);

const PLAIN = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const NUMBER = String.raw`\d*\.?\d+`;
const PX_REM = new RegExp(String.raw`^([+-]?${NUMBER})(px|rem)$`, "i");
const HEX = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
const RGB = new RegExp(String.raw`^rgba?\( *(\d{1,3})(?: *, *(\d{1,3}) *, *(\d{1,3}) *(?:, *(${NUMBER})(%?) *)?| +(\d{1,3}) +(\d{1,3}) *(?:/ *(${NUMBER})(%?) *)?)\)$`, "i");
/** Words every property takes, and the one that is another colour on each element. */
export const NOT_ONE = /^(inherit|initial|unset|revert|revert-layer|currentcolor)$/i;
/** What no length starts as. */
const NO_LENGTH = /^(#|["']|(rgb|hsl)a?\(|hwb\(|ok|lab\(|lch\(|color)/i;

let rootFont = "";
let rem = -1;
/** The root's font-size (and `rem` in px), read once a task; `rem` is 0 where the engine writes
 *  it cut short (six digits), and a multiple of it would not be the engine's. */
function rootSize() {
  if (!rootFont) {
    rootFont = getComputedStyle(document.documentElement).fontSize;
    rem = /^\d+(\.\d+)?px$/.test(rootFont) && rootFont.replace(/\D/g, "").length < 6 ? parseFloat(rootFont) : 0;
    queueMicrotask(() => {
      rootFont = "";
      rem = -1;
    });
  }
  return rootFont;
}
function remPx() {
  rootSize();
  return rem;
}
/** A size that needs no asking; undefined for one that does. */
function plainSize(value) {
  if (PLAIN.test(value)) return Number(value);
  if (NO_LENGTH.test(value)) return NaN;
  const m = PX_REM.exec(value);
  if (!m) return undefined;
  const unit = m[2].toLowerCase() === "px" ? 1 : Math.fround(remPx());
  const n = Math.fround(Number(m[1]) * unit), px = Number(n.toPrecision(6));
  // (The engine's numbers are floats, written with six digits: one that six do not say is left to
  // it to round, and one past a million to cut off where it does, the page's zoom weighed.)
  return unit && Math.abs(n) < 1e6 && Math.fround(px) === n ? px || 0 : undefined;
}

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb(…)` or `rgba(…)` of whole numbers, with commas or
 *  without: its channels, 0…255, and its alpha, 0…1 (as the engine keeps it: in 255ths, unless it
 *  is written the new way, after a slash). Null for any other value.
 *  @returns {[r: number, g: number, b: number, alpha: number] | null} */
export function channelsOf(value) {
  if (HEX.test(value)) {
    const wide = value.length > 5;
    const at = (i) => parseInt(wide ? value.slice(1 + i * 2, 3 + i * 2) : value[1 + i] + value[1 + i], 16);
    return [at(0), at(1), at(2), value.length === 5 || value.length === 9 ? at(3) / 255 : 1];
  }
  const m = RGB.exec(value);
  if (!m) return null;
  const old = m[2] !== undefined;
  const said = old ? m[4] : m[8];
  let alpha = said === undefined ? 1 : Math.min(1, Number(said) / ((old ? m[5] : m[9]) ? 100 : 1));
  if (old) alpha = Math.round(alpha * 255) / 255;
  const to = (c) => Math.min(255, Number(c));
  return [to(m[1]), to(old ? m[2] : m[6]), to(old ? m[3] : m[7]), alpha];
}
/** A colour that needs no asking, "" for what is plainly none; undefined for one that does. */
function plainColour(value) {
  const c = channelsOf(value);
  if (!c) return PX_REM.test(value) || NOT_ONE.test(value) ? "" : undefined;
  const rgb = `${c[0]}, ${c[1]}, ${c[2]}`;
  const n = Math.round((Math.fround(c[3]) + 1e-7) * 255);
  if (n === 255) return `rgb(${rgb})`;
  // (Alpha with two decimals where they say the same 255th, else with three.)
  const short = Math.round((n * 100) / 255) / 100;
  return `rgba(${rgb}, ${Math.round(short * 255) === n ? short : Math.round((n * 1000) / 255) / 1000})`;
}

const writeSize = (style, value) => (style.marginLeft = value); // (a margin: negative lengths and calc() are taken)
const readSize = (value, style, cs) => keepIn(sizes, value, style.marginLeft && !/%/.test(value) ? parseFloat(cs.marginLeft) : NaN);
/** A value's size, to put a scale in order: px for a length (`.5rem`, `calc(4px * 3)`), the number
 *  for a plain number, NaN for anything else. `rem` is the page's (the layer is in its document).
 *  What was measured is kept, and measured again when the root's font size or the view changed. */
export function sizeOf(value, host) {
  if (SCALED.test(value)) checkScale();
  let n = sizes.get(value);
  if (n !== undefined) return n;
  n = plainSize(value);
  if (n !== undefined) return n;
  probeIn(host);
  probe.style.marginLeft = "";
  writeSize(probe.style, value);
  return readSize(value, probe.style, getComputedStyle(probe));
}
/** …of many values, asked at once and kept for sizeOf. */
export const learnSizes = (values, host) => {
  if (values.some((v) => SCALED.test(v))) checkScale();
  askAll(unknown(values, sizes, plainSize), host, writeSize, readSize);
};

const writeColour = (style, value) => (style.color = value);
const readColour = (value, style, cs) => keepIn(colours, value, style.color ? cs.color : "");
/** A value as a colour the way getComputedStyle writes one (`rgb(42, 109, 244)`), "" when it is
 *  none: so `#2a6df4`, `oklch(…)` and `royalblue` compare. */
export function colourOf(value, host) {
  let c = colours.get(value);
  if (c !== undefined) return c;
  c = plainColour(value);
  if (c !== undefined) return keepIn(colours, value, c);
  probeIn(host);
  probe.style.color = "";
  writeColour(probe.style, value);
  return readColour(value, probe.style, getComputedStyle(probe));
}
/** …of many values, asked at once and kept for colourOf. */
export const learnColours = (values, host) => askAll(unknown(values, colours, plainColour), host, writeColour, readColour);

// ── which variable a computed value is ──────────────────────────────────────────────────────
// A computed row says `padding 16px`; when the page has a variable of that size, the row names it
// (`--space-4`): the page is on its scale there, and a click writes it as var(--space-4). Equal
// sizes are common (16px is a spacing, a font size and a radius), so a length or a number only
// counts under a name of its kind; a colour is specific enough under any name, but one of its
// kind still comes first.
const KIND = {
  gap: /space|spacing|gap|gutter|size|^--s-?\d|^--sp-?\d/i,
  padding: /space|spacing|pad|inset|gutter|size|^--s-?\d|^--sp-?\d/i,
  margin: /space|spacing|margin|gutter|size|^--s-?\d|^--sp-?\d/i,
  width: /size|width|container|space|spacing/i,
  height: /size|height|space|spacing/i,
  "font-size": /font|text|size|fs/i,
  "line-height": /leading|line|lh/i,
  "letter-spacing": /tracking|letter|spacing/i,
  "border-radius": /radius|radii|rounded|round/i,
  "font-weight": /weight|font/i,
  "font-family": /font|family|sans|serif|mono/i,
  color: /colou?r|text|fg|ink|brand|primary|accent/i,
  "background-color": /colou?r|bg|background|surface|brand|primary|accent/i,
};
const LOCAL = /\d(?:em|ex|ch|lh|ic|cap)\b|currentcolor|light-dark\(|\dcq(?:[whib]|min|max)\b/i;
const family = (v) => v.replace(/["']/g, "").replace(/\s*,\s*/g, ",").trim().toLowerCase();
const byName = (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/** What tokenMatch looks a value up in, made once of a list of variables (a row of the computed
 *  ones is asked at a time, some twenty of one list), each part when it is first asked for:
 *  a computed colour, a font family, a weight → the names that have it, and the lengths in order. */
class Index {
  /** @type {Map<string, string[]> | undefined} */
  colours;
  /** @type {{ name: string, n: number }[] | undefined} */
  lengths;
  lengthsAt = "";
  constructor(toks) {
    // (Sizes and colours are resolved on the layer's hidden element: one that depends on the element
    // it is used on, 1.5em or currentColor, would be the layer's there, not the page's.)
    this.toks = toks.filter((t) => !LOCAL.test(t.value));
    this.scaled = this.toks.some((t) => SCALED.test(t.value));
  }
  /** @returns {Map<any, string[]>} */
  by(part, keyOf) {
    if (this[part]) return this[part];
    const map = (this[part] = new Map());
    for (const t of this.toks) {
      const key = keyOf(t.value);
      const names = map.get(key);
      if (names) names.push(t.name);
      else map.set(key, [t.name]);
    }
    return map;
  }
  colour(x, host) {
    if (!this.colours) learnColours(this.toks.map((t) => t.value), host);
    return this.by("colours", (v) => colourOf(v, host)).get(x) || [];
  }
  family(x) {
    return this.by("families", family).get(x) || [];
  }
  weight(x) {
    return this.by("weights", (v) => (PLAIN.test(v) ? Number(v) : null)).get(Number(x)) || [];
  }
  length(x, host) {
    const at = this.scaled ? scale() : "";
    if (!this.lengths || at !== this.lengthsAt) {
      this.lengthsAt = at;
      const those = this.toks.filter((t) => !PLAIN.test(t.value));
      learnSizes(those.map((t) => t.value), host);
      this.lengths = those.map((t) => ({ name: t.name, n: sizeOf(t.value, host) })).filter((l) => !Number.isNaN(l.n)).sort((a, b) => a.n - b.n);
    }
    const all = this.lengths, px = parseFloat(x), out = [];
    let lo = 0, hi = all.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (all[mid].n < px - 0.06) lo = mid + 1;
      else hi = mid;
    }
    for (; lo < all.length && all[lo].n < px + 0.06; lo++) if (Math.abs(all[lo].n - px) < 0.05) out.push(all[lo].name);
    return out;
  }
}
/** @type {WeakMap<any[], Index>} */
const indexes = new WeakMap();

/** The page's variables a computed value is made of: `padding: 8px 16px` with --space-2: .5rem
 *  and --space-4: 16px is ["--space-2", "--space-4"]. Null unless every part is one. `others`
 *  are the names that would do as well, for the tooltip. (`toks` is not changed once asked with.) */
export function tokenMatch(prop, computed, toks, host) {
  const kind = KIND[prop];
  if (!kind) return null;
  let ix = indexes.get(toks);
  if (!ix) indexes.set(toks, (ix = new Index(toks)));
  if (!ix.toks.length) return null;
  const v = computed.trim();
  const ofKind = (names) => names.filter((n) => kind.test(n));
  let parts, having;
  if (prop === "color" || prop === "background-color") {
    if (!v || v === "rgba(0, 0, 0, 0)") return null;
    parts = [v];
    having = (x) => ix.colour(x, host);
  } else if (prop === "font-family") {
    parts = [family(v)];
    having = (x) => ofKind(ix.family(x));
  } else if (prop === "font-weight") {
    if (!PLAIN.test(v)) return null;
    parts = [v];
    having = (x) => ofKind(ix.weight(x));
  } else {
    parts = v.split(/\s+/);
    if (parts.length > 4 || !parts.every((x) => /^-?(\d+\.?\d*|\.\d+)px$/.test(x))) return null;
    having = (x) => ofKind(ix.length(x, host));
  }
  const best = new Map(), others = new Set();
  for (const x of new Set(parts)) {
    // (a colour: one named for colours first)
    const found = [...having(x)].sort((a, b) => Number(kind.test(b)) - Number(kind.test(a)) || byName(a, b));
    if (!found.length) return null;
    best.set(x, found[0]);
    found.slice(1, 4).forEach((n) => others.add(n));
  }
  const names = parts.map((x) => best.get(x));
  return { names, others: [...others].filter((n) => !names.includes(n)) };
}
