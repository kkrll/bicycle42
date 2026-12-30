// ── the page's design system: its variables, for the host's view of them ────────────────────────
// A view of the host's in place of the page (TokensView in ../../protocol-tokens.ts). The layer
// draws nothing for it: it reads the variables when the host's view asks ("view", "refresh"), and
// sets a value on the page when the view says so ("set").
//
// Read from the stylesheets' rules, not off an element: a rule says where a variable is declared
// (`:root`, `.dark`, inside a media query) and what is written there (`var(--gray-900)`), which
// the computed style of an element does not. What it comes to is then asked of the root element.
// A stylesheet of another origin has no rules to read: the variables the root element has in
// effect and no rule named are listed all the same, with nowhere to say they are from.
// The view goes at once (putView), not with the next frame as a dock's does: the page is not
// shown while its variables are, and a page that is not shown is given no frames.
//
// A value the view sets is for one rule, and is written in that rule itself (its own style
// declaration, as important as it was): its layer, its selector's weight, its place in the order,
// its stylesheet's media, its scope and its shadow root are then the page's own, and another
// theme's rule keeps its value, in that theme too. What was written there is kept and put back
// exactly. A second stylesheet saying the rules again could only come near the cascade. A variable
// no rule is named for is set on `:root` in a stylesheet of the layer's own, over everything. It
// is on the page until it is put back or the document goes.
//
// The rules are walked when the view asks, and what was found is kept: a value set reads only
// what the variables now come to (a slider sets one a frame).

import { adopt, restyled } from "../page.js";
import { hosted, onAct, onHosted, putView } from "../panel.js";
import { domVersion, root } from "../mount.js";
import { TOKEN_NAME } from "../canvas/suggest-model.js";
import { askAll, channelsOf, colourOf, learnColours, learnSizes, NOT_ONE, sizeOf, tokensOf } from "../canvas/tokens.js";

/** Variables listed; a page with more says so. */
const MAX = 2000;
/** Rules read in one look (a stylesheet of a hundred thousand rules is not walked whole). */
const MAX_RULES = 60000;
const MAX_VALUE = 400;
/** Rules listed for one variable; and its declarations kept (any of them may be the one in effect). */
const MAX_WHERE = 8;
const MAX_KEEP = 400;
/** Other declarations tried, where the one taken to be in effect does not show a value set. */
const MAX_TRIED = 12;
/** Elements a rule is for that are asked whether they show its value. */
const MAX_ASKED = 20;
/** Variables of which it is asked, in one look, which of the declarations that write the same is
 *  the one in effect; in how many rounds (all of them are asked at once: the page is styled again
 *  once a round, not once a variable), and no new round after this long. The rest keep the first
 *  guess, and are asked when a value is set. */
const MAX_TESTS = 2000;
const MAX_ROUNDS = 4;
const TEST_MS = 60;
/** What is written to ask it, where the value has no other way of writing it (see otherwise): no page's value. */
const ASKED = "b42-in-effect";
/** How long after the page's stylesheets change they are read again, and how often it is asked
 *  whether a rule a value is set in is still the page's. */
const SWAP_MS = 150;
/** …how often with the view not up; and how often the elements a value is written for are counted
 *  again where nothing of the document changed: what is in a shadow root changes unheard. */
const AWAY_MS = 500;
const COUNT_MS = 1000;
/** Elements with a shadow root whose stylesheets are read (one of a tag), of this many looked at. */
const MAX_HOSTS = 300;
const MAX_ELEMENTS = 20000;
/** Elements whose style attribute is read for the variables it uses. */
const MAX_INLINE = 3000;
const MAX_PAIRS = 200;
/** The other elements of a component's tag whose own stylesheet a value set is written in too. */
const MAX_PEERS = 500;
/** The slot of a value set where no rule is named: the root element's own rule. */
const ROOT = "root";

const T = {
  want: false,
  sheet: null, // the layer's stylesheet of values set where no rule is named
  /** name → { base, slots, forced?, held? }: `slots` is a place in the variable's listed rules
   *  (or ROOT) → { value, scope, style, orig, nth, failed?, code? }: the rule's own declarations, what
   *  was written there, and which of the rules of that scope it is; `base` what the root element
   *  had before any; `forced` the value put on the root element itself, where `:root` did not hold;
   *  `code` the kinds a host's script may set there, on a value a script set and not the reviewer. */
  edits: new Map(),
  /** A style declaration (a rule's, the root element's, the body's) → name → { had, pri, ours,
   *  oursPri, said, ok }: what was there before the layer wrote it, and what it reads as since. */
  written: new Map(),
  /** The root element's own style, or the body's, while the layer has a value in it → { had,
   *  ours, page }: the style attribute's text before, as the layer last left it, and whether the
   *  page has written it since. */
  attrs: new Map(),
  walk: null, // what the last look found (walk), and the tokens made of it (list)
};

const short = (s) => String(s).replace(/\s+/g, " ").trim();

// ── what a value is ─────────────────────────────────────────────────────────────────────────
const KEYWORD = /^(inherit|initial|unset|revert|revert-layer|none|auto|normal)$/i;
/** `0 0% 100%`, `240 5.9% 10%`, `210deg 40% 98% / 0.5`: a colour's numbers, for `hsl()` to wrap. */
const HSL_PARTS = /^-?[\d.]+(deg|turn|rad)?[\s,]+[\d.]+%[\s,]+[\d.]+%(\s*\/\s*[\d.]+%?)?$/;
/** `255 255 255`, `15, 23, 42`: for `rgb()`. */
const RGB_PARTS = /^\d{1,3}[\s,]+\d{1,3}[\s,]+\d{1,3}(\s*\/\s*[\d.]+%?)?$/;
/** `0.5 0.2 240`, `49.12% 0.3096 275.75`: for `oklch()`. */
const OKLCH_PARTS = /^(\d*\.?\d+)(%?)\s+(\d*\.?\d+)\s+-?\d*\.?\d+(deg)?(\s*\/\s*[\d.]+%?)?$/;
const PART = /^-?(\d+\.?\d*|\.\d+)(%|deg|turn|rad)?$/;
/** A name that says colour: numbers alone under it are one. */
const HUE = "red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|magenta|pink|rose|brown|slate|gray|grey|zinc|neutral|stone|black|white";
const COLOUR_NAME = new RegExp(`colou?r|rgb|hsl|bg|fg|text|ink|surface|brand|primary|secondary|accent|background|foreground|border|muted|${HUE}`, "i");
const supports = (prop, v) => {
  try {
    return CSS.supports(prop, v);
  } catch {
    return false;
  }
};

/** A colour written as its numbers only: the function to wrap them in is the one the page's uses
 *  wrap them in (`fn`), or else told from the numbers, and for what any three numbers could be,
 *  from the name. Null when they are no colour. */
function bareOf(name, v, fn) {
  // (With an alpha of its own, `240 10% 4% / 0.5`, it is left as text: a value set is written
  // with none, and would lose it.)
  if (v.includes("/")) return null;
  const body = v;
  const parts = body.split(/\s*,\s*|\s+/);
  if (parts.length !== 3 || !parts.every((p) => PART.test(p))) return null;
  const commas = body.includes(",");
  const named = COLOUR_NAME.test(name);
  let told = "";
  if (HSL_PARTS.test(v)) told = "hsl";
  else if (named && RGB_PARTS.test(v)) told = "rgb";
  else if (named && !commas) {
    const m = OKLCH_PARTS.exec(v);
    if (m && (m[2] || Number(m[1]) <= 1) && Number(m[3]) < 0.5) told = "oklch";
  }
  for (const f of [fn, told]) {
    if (!f || !supports("color", `${f}(${v})`)) continue;
    return { kind: "colour", css: `${f}(${v})`, bare: commas ? { fn: f, commas: true } : { fn: f } };
  }
  return null;
}

/** @returns {any} */
function kindOf(name, value, fn) {
  const v = value.trim();
  // (With a var() still in it, it is anything: every property takes one.)
  if (!v || KEYWORD.test(v) || v.includes("var(")) return { kind: "other" };
  if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(v)) return { kind: "number", size: Number(v) };
  if (supports("color", v) && !/^(currentcolor)$/i.test(v)) return { kind: "colour" };
  const bare = bareOf(name, v, fn);
  if (bare) return bare;
  if (/^[+-]?(\d+\.?\d*|\.\d+)m?s$/.test(v)) return { kind: "time" };
  if (/^(cubic-bezier|linear|steps)\(/.test(v) || /^(ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end)$/.test(v)) return { kind: "ease" };
  if (supports("width", v) || supports("margin-left", v)) {
    const size = sizeOf(v, root);
    return Number.isFinite(size) ? { kind: "size", size } : { kind: "size" };
  }
  if (/shadow|elevation/i.test(name) && supports("box-shadow", v)) return { kind: "shadow" };
  if (/font|family|sans|serif|mono|typeface/i.test(name) && supports("font-family", v)) return { kind: "font" };
  if (supports("box-shadow", v) && /\d/.test(v) && /\s/.test(v)) return { kind: "shadow" };
  return { kind: "other" };
}

// ── a colour as the page's engine reads it ──────────────────────────────────────────────────
// Asked of a hidden element of the layer's own, so the page is not written to. The layer's host
// takes nothing from the page but its variables (`all: initial`), so the element is given what
// a colour is read by: the root element's colour scheme (`light-dark()`, the system colours) and
// its text colour (`currentcolor`). A value is kept by its text, until either of those changes.
const MAX_LCH = 4000;
const lchs = new Map();
let box = null, probe = null, lit = "";
const NO_COLOUR = "rgb(1, 2, 3)";

function probing() {
  if (!probe) {
    box = document.createElement("div");
    box.style.cssText = "position:absolute;visibility:hidden;width:0;height:0;overflow:hidden;contain:strict";
    probe = box.appendChild(document.createElement("div"));
  }
  if (box.parentNode !== root) root.appendChild(box);
  const cs = getComputedStyle(document.documentElement);
  const now = `${cs.colorScheme}|${cs.color}`;
  if (now === lit) return;
  lit = now;
  box.style.colorScheme = cs.colorScheme;
  box.style.color = cs.color;
  lchs.clear();
}

const part = (s, whole) => (s === "none" ? 0 : s.endsWith("%") ? (parseFloat(s) / 100) * whole : parseFloat(s));

/** (Put back to a colour no value comes to by chance before each: one the engine does not
 *  take leaves that, never the colour of the value before.) */
const writeLch = (style, value) => {
  style.color = NO_COLOUR;
  style.color = `oklch(from ${value} l c h)`;
};
const LCH = /^oklch\(\s*(\S+)\s+(\S+)\s+(\S+?)(?:\s*\/\s*(\S+?))?\s*\)$/;
/** @returns {import("../../protocol-tokens").Lch | null} */
function readLch(style, cs) {
  const m = style.color !== NO_COLOUR && LCH.exec(cs.color);
  if (!m) return null;
  const lch = [part(m[1], 1), part(m[2], 0.4), part(m[3], 360), m[4] === undefined ? 1 : part(m[4], 1)];
  if (lch[1] < 2e-4) lch[1] = 0;
  return lch.every(Number.isFinite) ? /** @type {any} */ (lch) : null;
}

// A colour of sRGB's (`#2a6df4`, `rgb(…)`) is not asked: it is worked out as Chromium does it
// (ui/gfx/color_conversions.cc), step by step and in floats as there, so that the six digits it
// writes are the same ones, give or take the last: sRGB, linear, XYZ (D50, then D65), the cones, Oklab.
const f32 = Math.fround;
const matrix = (...rows) => rows.map((r) => r.map(f32));
const TO_D50 = matrix([0.43606567, 0.3851471, 0.1430664], [0.2224884, 0.71687317, 0.06060791], [0.013916016, 0.097076416, 0.71409607]);
const TO_D65 = matrix([0.95553666, -0.023060042, 0.0632184], [-0.028315326, 1.0099512, 0.021025995], [0.012308772, -0.02050053, 1.3301946]);
const TO_LMS = matrix([0.8190224, 0.36190626, -0.12887378], [0.03298367, 0.92928684, 0.036144666], [0.0481772, 0.26423952, 0.63354784]);
const TO_LAB = matrix([0.21045427, 0.7936178, -0.004072043], [1.9779985, -2.4285922, 0.4505937], [0.025904031, 0.7827717, -0.80867577]);
const times = (m, v) => m.map((r) => f32(f32(f32(r[0] * v[0]) + f32(r[1] * v[1])) + f32(r[2] * v[2])));
const LINEAR = Array.from({ length: 256 }, (_, i) => {
  const x = f32(i / 255);
  return x <= f32(0.04045) ? f32(f32(1 / 12.92) * x) : f32(f32(f32(f32(1 / 1.055) * x) + f32(0.055 / 1.055)) ** f32(2.4));
});
const root3 = (x) => (x < 0 ? -f32((-x) ** f32(1 / 3)) : f32(x ** f32(1 / 3)));
const six = (x) => Number(x.toPrecision(6));

/** Under what chroma a colour has no hue: Chromium 159 says 0.02, 152 (the app's, Electron 44)
 *  gives every colour one. Undefined until it is asked, null for an engine that does
 *  neither, or writes other numbers than are worked out here: all colours are then asked of it. */
let hueless;
/** @returns {import("../../protocol-tokens").Lch} */
function workedOut([r, g, b, alpha], least) {
  const [l, x, y] = times(TO_LAB, times(TO_LMS, times(TO_D65, times(TO_D50, [LINEAR[r], LINEAR[g], LINEAR[b]]))).map(root3));
  const c = f32(Math.sqrt(f32(f32(x * x) + f32(y * y))));
  const h = f32(f32(f32(f32(f32(Math.atan2(y, x)) * 180) / f32(Math.PI)) + 360) % 360);
  const chroma = six(c);
  return [six(l), chroma < 2e-4 ? 0 : chroma, c <= least ? 0 : six(h), six(f32(alpha))];
}
/** The engine asked which it is: of a grey, of a colour of a chroma just under 0.02 and of one
 *  just over, and of one well away from it. */
function askHueless() {
  const had = [];
  askAll(["#808080", "#e9d7d7", "#d5c1c1", "#3b82f6"], box, writeLch, (value, style, cs) => had.push({ value, said: cs.color, lch: readLch(style, cs) }));
  if (had.some((x) => !x.said)) return undefined; // (the layer is not in the page this moment)
  const none = had.map((x) => / none\b/.test(x.said)).join();
  const least = none === "true,true,false,false" ? f32(0.02) : none === "false,false,false,false" ? -1 : null;
  const close = (a, b) => !!a && Math.abs(a[0] - b[0]) < 1e-5 && Math.abs(a[1] - b[1]) < 1e-5 && (b[1] === 0 || Math.abs(a[2] - b[2]) < 0.01);
  return least !== null && had.every((x) => close(x.lch, workedOut(channelsOf(x.value), least))) ? least : null;
}
/** A colour that needs no asking; undefined for one that does. */
function plainLch(value) {
  if (NOT_ONE.test(value)) return null;
  const rgb = channelsOf(value);
  if (!rgb) return undefined;
  if (hueless === undefined) hueless = askHueless();
  return hueless == null ? undefined : workedOut(rgb, hueless);
}

const keepLch = (value, c) => {
  if (lchs.size >= MAX_LCH) lchs.delete(lchs.keys().next().value);
  lchs.set(value, c);
  return c;
};
/** `value` as [l, c, h, alpha], null when the engine reads no colour in it.
 *  @returns {import("../../protocol-tokens").Lch | null} */
function lchOf(value) {
  let c = lchs.get(value);
  if (c !== undefined) return c;
  c = plainLch(value);
  if (c === undefined) {
    writeLch(probe.style, value);
    c = readLch(probe.style, getComputedStyle(probe));
  }
  return keepLch(value, c);
}
/** …of many values, asked at once and kept for lchOf. */
function learnLchs(values) {
  const ask = [...new Set(values)].filter((v) => !lchs.has(v) && plainLch(v) === undefined);
  askAll(ask.slice(0, MAX_LCH), box, writeLch, (value, style, cs) => keepLch(value, readLch(style, cs)));
}

// ── values written out with no variable ─────────────────────────────────────────────────────
/** The properties whose literal values count, and as what. */
const LOOSE = new Map();
for (const p of ["color", "background-color", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color", "outline-color", "fill", "stroke", "text-decoration-color", "caret-color"]) LOOSE.set(p, "colour");
for (const p of ["padding-top", "padding-right", "padding-bottom", "padding-left", "margin-top", "margin-right", "margin-bottom", "margin-left", "row-gap", "column-gap"]) LOOSE.set(p, "space");
for (const p of ["border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius"]) LOOSE.set(p, "radius");
LOOSE.set("font-size", "text");
/** What a variable's name says its sizes are: told from the name's words (`--font-size-3` is
 *  ["font", "size", "3"]), not from letters anywhere in it (`--offset-1` has "fs", `--prototype-w`
 *  "type"). A name that says two is the narrower: text before radius before spacing. */
const WORDS = {
  text: /^(font|text|fs|type|typo|typography)$/,
  radius: /^(radius|radii|round|rounded|corner)$/,
  space: /^(space|spacing|gap|gutter|pad|padding|inset|size|margin)$/,
};
function familyOf(name) {
  const words = name.toLowerCase().split(/[-_]+/).filter(Boolean);
  for (const k of ["text", "radius", "space"]) if (words.some((w) => WORDS[k].test(w))) return k;
  return /^--sp?-?\d/i.test(name) ? "space" : "";
}
const LENGTH = /^(\d+\.?\d*|\.\d+)(px|rem)$/;
const MAX_LOOSE = 60;

/** What a literal value is, to count it under: a colour as the engine writes it, a size in px.
 *  "" for what is not counted (a keyword, something see-through, a hairline, a pill's radius). */
function looseKey(kind, value) {
  if (kind === "colour") {
    if (/^(transparent|currentcolor|inherit|initial|unset|revert|none)$/i.test(value)) return "";
    const c = colourOf(value, root);
    return c && !/^rgba\(.*,\s*0\)$/.test(c) ? c : "";
  }
  if (!LENGTH.test(value)) return "";
  const px = sizeOf(value, root);
  if (!Number.isFinite(px) || px < 2 || (kind === "radius" && px >= 100)) return "";
  return String(Math.round(px * 100) / 100);
}


// ── the look ────────────────────────────────────────────────────────────────────────────────
const USES = /var\(\s*(--[a-zA-Z0-9_-]+)/g;
/** `hsl(var(--x) / 0.5)`: a variable that is a colour's numbers, and the function they are for. */
const WRAPS = /\b(hsla?|rgba?|oklch)\(\s*var\(\s*(--[a-zA-Z0-9_-]+)/gi;
/** A value that is one variable and nothing else (a fallback apart). */
const ONE_VAR = /^var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,[^()]*(?:\([^()]*\)[^()]*)*)?\)$/;
const isA = (r, type) => {
  const C = /** @type {any} */ (globalThis)[type];
  return typeof C === "function" && r instanceof C;
};
const same = (a, b) => short(a).toLowerCase() === short(b).toLowerCase();
/** The same text, as a value set is told from what a rule writes: `Foo` is not `foo` (an
 *  animation's name, any name of the page's own, is another in another case). */
const exact = (a, b) => short(a) === short(b);
/** …or the same colour written another way (`oklch(.5 .1 20)`, `OKLCH(50% 0.1 20deg)`): what the
 *  engine reads in both is one colour. (Asked after probing.) */
function alike(a, b) {
  if (exact(a, b)) return true;
  if (a.includes("var(") || b.includes("var(")) return false;
  const x = lchOf(short(a)), y = x && lchOf(short(b));
  if (!y) return false;
  const hue = Math.abs(x[2] - y[2]) % 360;
  return Math.abs(x[0] - y[0]) < 5e-4 && Math.abs(x[1] - y[1]) < 5e-4 && Math.abs(x[3] - y[3]) < 1e-3 && (x[1] === 0 || Math.min(hue, 360 - hue) < 0.05);
}

/** The selector a rule's declarations are for: its own, or that of the style rule it is nested
 *  in (`.card { @media (…) { --x: 6px } }`), with a nested `&` put in as far as it reads. "" for
 *  a rule that is for no element (a keyframe, a page). */
function selectorOf(rule) {
  let r = rule;
  while (r && r.type !== CSSRule.STYLE_RULE) r = r.parentRule;
  if (!r) return "";
  let sel = r.selectorText || "";
  for (let p = r.parentRule; p && sel.includes("&"); p = p.parentRule) {
    if (p.type === CSSRule.STYLE_RULE) sel = sel.replaceAll("&", p.selectorText.includes(",") ? `:is(${p.selectorText})` : p.selectorText);
  }
  return short(sel);
}

/** A selector to ask the root element whether a rule is for it, where the rule's own is not
 *  one the document reads: inside `@scope (.card)`, `:scope` is `.card`. A guess (the scope's
 *  limit is not weighed): what is in effect is told by what the root element shows. */
function reach(sel, c) {
  if (!c.start) return sel;
  const start = `:is(${c.start})`;
  if (sel.includes(":scope")) return sel.replaceAll(":scope", start);
  return sel.includes("&") ? sel.replaceAll("&", start) : `${start} ${sel}`;
}

/** Every readable rule of the page, once: the variables its rules declare (each declaration with
 *  the rule's own style, to write a value set in), how many rules use each, the literal values,
 *  the pairs of colours. `unread`: stylesheets with no rules to read. Nothing of the layer's is
 *  in the rules while they are walked (see read). */
function walk() {
  const found = new Map(); // name → { decls, uses, fn?, registered? }
  const literals = []; // the literal values met: { kind, value, style, c, sel }
  const pairs = new Map(); // fg and bg → { fg, bg, rules, where }
  const rootEl = document.documentElement;
  const entry = (name) => {
    let e = found.get(name);
    if (!e) found.set(name, (e = { decls: [], uses: 0, fn: "", registered: null, listed: [], on: -1 }));
    return e;
  };
  const listable = (name) => name.startsWith("--") && !name.startsWith("--tw-") && TOKEN_NAME.test(name);
  const matched = new Map(); // a selector → whether the root element matches it
  const matches = (sel) => {
    let ok = matched.get(sel);
    if (ok === undefined) {
      ok = false;
      try {
        ok = rootEl.matches(sel);
      } catch {}
      matched.set(sel, ok);
    }
    return ok;
  };
  const queried = new Set(); // the variables a style() query asks the value of
  const query = (text) => {
    for (const m of text.matchAll(/--[a-zA-Z0-9_-]+/g)) queried.add(m[0]);
  };
  const held = new Map(); // a condition → whether it holds now
  const asked = new Map(); // a media query → the engine's own word on it, which changes as the window does
  const media = new Map(); // …those a variable's declaration is inside: query → { mql, on }
  const holds = (kind, cond) => {
    let ok = held.get(kind + cond);
    if (ok === undefined) {
      if (kind === "m") {
        const mql = matchMedia(cond);
        asked.set(cond, mql);
        ok = mql.matches;
      } else ok = CSS.supports(cond);
      held.set(kind + cond, ok);
    }
    return ok;
  };
  /** What a rule's own rules are inside: `text` as it is shown, `live` while all the conditions
   *  hold (the at-rules', the stylesheet's own, an import's). */
  const within = (r, c) => {
    const cond = short(r.conditionText || "");
    if (r.type === CSSRule.MEDIA_RULE) return { ...c, text: `${c.text}@media ${cond} `, live: c.live && holds("m", cond), media: [...c.media, cond] };
    if (r.type === CSSRule.SUPPORTS_RULE) return { ...c, text: `${c.text}@supports ${cond} `, live: c.live && holds("s", cond), still: c.still && holds("s", cond) };
    // (The root element is in no container, and is never what is starting.)
    if (isA(r, "CSSContainerRule") && /style\(/i.test(cond)) query(cond);
    if (isA(r, "CSSContainerRule")) return { ...c, text: `${c.text}@container ${cond} `, live: false, still: false };
    if (isA(r, "CSSStartingStyleRule")) return { ...c, text: `${c.text}@starting-style `, live: false, still: false };
    if (isA(r, "CSSLayerBlockRule")) return { ...c, text: `${c.text}@layer ${r.name ? `${r.name} ` : ""}`, layered: true };
    if (isA(r, "CSSScopeRule")) return { ...c, text: `${c.text}@scope ${r.start ? `(${short(r.start)}) ` : ""}${r.end ? `to (${short(r.end)}) ` : ""}`, start: r.start ? short(r.start) : c.start, scoped: true };
    return c;
  };
  /** A stylesheet's own conditions: its media (a `<style media>`, a `<link media>`, an import's),
   *  and whether it is on at all (an alternate stylesheet is not). */
  const sheetIn = (s, c, list = s.media) => {
    let media = "";
    try {
      media = short(list?.mediaText || "");
    } catch {}
    if (media && media !== "all") c = { ...c, text: `${c.text}@media ${media} `, live: c.live && holds("m", media), media: [...c.media, media] };
    return s.disabled ? { ...c, live: false, dead: true } : c;
  };
  /** …and an import's: the layer it puts its rules in, what it asks the engine to support. */
  const importIn = (r, c) => {
    c = sheetIn(r.styleSheet, c, r.media);
    if (typeof r.layerName === "string") c = { ...c, text: `${c.text}@layer ${r.layerName ? `${r.layerName} ` : ""}`, layered: true };
    if (r.supportsText) c = { ...c, text: `${c.text}@supports (${short(r.supportsText)}) `, live: c.live && holds("s", `(${r.supportsText})`), still: c.still && holds("s", `(${r.supportsText})`) };
    return c;
  };

  const declarations = (rule, c) => {
    const style = rule.style;
    let text = "";
    try {
      text = style.cssText;
    } catch {
      return;
    }
    const sel = rule.type === CSSRule.PAGE_RULE ? "" : selectorOf(rule);
    if (sel) {
      let to, live;
      let kindWas = "", valueWas = "";
      for (let i = 0; i < style.length; i++) {
        const name = style[i];
        const kind = LOOSE.get(name);
        if (kind) {
          const value = short(style.getPropertyValue(name));
          if (!value || value.includes("var(")) continue;
          // (The four sides of one `padding: 8px`: they come one after the other.)
          if (kind === kindWas && value === valueWas) continue;
          literals.push({ kind: (kindWas = kind), value: (valueWas = value), style, c, sel });
          continue;
        }
        if (!listable(name)) continue;
        const value = short(style.getPropertyValue(name));
        if (!value || value.length > MAX_VALUE) continue;
        if (to === undefined) {
          // (A shadow root's rules are never for the root element.)
          to = c.shadow ? null : reach(sel, c);
          // (Asked of every one, in effect now or not: what is asked again when the page changes.)
          const is = to !== null && matches(to);
          live = c.live && is;
          for (const q of c.media) if (!media.has(q)) media.set(q, { mql: asked.get(q) || null, on: !!held.get("m" + q) });
        }
        const important = style.getPropertyPriority(name) === "important";
        // (A first guess at which wins of two that hold: an important one, in a layer before
        // outside one; else one outside a layer; of two alike, the later. Specificity and the
        // layers' order are not weighed here: see mark, and reseat.)
        const rank = important ? (c.layered ? 3 : 2) : c.layered ? 0 : 1;
        // (`sel`: what finds the rule's elements, in the document or its shadow root; none inside a scope.)
        const d = { scope: (c.text + sel).slice(0, 160), value, style, sel: c.scoped ? "" : sel, root: c.root, match: to, cond: c.live, still: c.still, media: c.media, dead: c.dead, important, rank, live };
        const e = entry(name);
        if (e.decls.length < MAX_KEEP) e.decls.push(d);
        else if (live) e.decls[MAX_KEEP - 1] = d; // (one that may be in effect is kept, whatever is not)
      }
    }
    // (`if(style(--x: a): …)`: a query as a container's.)
    if (/style\(/i.test(text)) for (const m of text.matchAll(/\bstyle\(([^;]*)/gi)) query(m[1]);
    if (!text.includes("var(")) return;
    const names = new Set();
    for (const m of text.matchAll(USES)) names.add(m[1]);
    // (Tailwind's own --tw-* are its plumbing, here as where they are declared.)
    for (const name of names) if (!name.startsWith("--tw-") && (found.has(name) || TOKEN_NAME.test(name))) entry(name).uses++;
    for (const m of text.matchAll(WRAPS)) if (listable(m[2])) entry(m[2]).fn ||= m[1].toLowerCase().replace(/a$/, "");
    // Text on ground: `color` and `background` of one rule, each one variable.
    if (sel && text.includes("color: var(") && (text.includes("background: var(") || text.includes("background-color: var("))) {
      const fg = ONE_VAR.exec(short(style.getPropertyValue("color")))?.[1];
      const bg = fg && ONE_VAR.exec(short(style.getPropertyValue("background-color") || style.getPropertyValue("background")))?.[1];
      if (bg) {
        let p = pairs.get(`${fg} ${bg}`);
        if (!p) pairs.set(`${fg} ${bg}`, (p = { fg, bg, rules: 0, where: [] }));
        p.rules++;
        if (p.where.length < 3) p.where.push((c.text + sel).slice(0, 80));
      }
    }
  };

  let seen = 0, unread = 0;
  const rules = (list, c) => {
    for (let i = 0; i < list.length && seen < MAX_RULES; i++) {
      const r = list[i];
      seen++;
      if (r.type === CSSRule.IMPORT_RULE) {
        try {
          if (r.styleSheet) rules(r.styleSheet.cssRules, importIn(r, c));
        } catch {
          unread++;
        }
        continue;
      }
      if (isA(r, "CSSPropertyRule")) {
        if (listable(r.name)) entry(r.name).registered = { syntax: short(r.syntax), inherits: !!r.inherits, ...(r.initialValue != null ? { initial: short(r.initialValue) } : {}) };
        continue;
      }
      if (r.style) declarations(r, c);
      if (r.cssRules?.length) rules(r.cssRules, within(r, c));
    }
  };
  const read = new Set();
  const sheets = (list, c) => {
    for (const s of list) {
      const owner = /** @type {any} */ (s.ownerNode);
      if (s === T.sheet || read.has(s) || owner?.closest?.("b42-review")) continue;
      read.add(s);
      try {
        rules(s.cssRules, sheetIn(s, c));
      } catch {
        unread++; // another origin's: no rules to read
      }
    }
  };
  const top = { text: "", live: true, still: true, dead: false, media: NONE, layered: false, start: "", scoped: false, shadow: "", root: null };
  sheets([...document.styleSheets, ...(document.adoptedStyleSheets || [])], top);

  // The page's elements, once: the open shadow roots, one host of a tag (a component's stylesheet
  // is the same in each), and the style attributes that use a variable (counted below).
  const all = document.querySelectorAll("*");
  const tags = new Set(), styled = [];
  for (let i = 0; i < all.length; i++) {
    const own = styled.length < MAX_INLINE && all[i].getAttribute("style");
    if (own && own.includes("var(")) styled.push(own);
    if (i >= MAX_ELEMENTS || tags.size >= MAX_HOSTS) continue;
    const sr = all[i].shadowRoot, tag = sr && all[i].localName;
    if (!sr || tags.has(tag) || /^b42-/.test(tag)) continue;
    tags.add(tag);
    sheets([...sr.styleSheets, ...(sr.adoptedStyleSheets || [])], { ...top, text: `<${tag}> `, shadow: tag, root: sr });
  }

  // The root element's own style: a declaration as any rule's, over them all. And the body's,
  // which is not the root element's to have in effect. (No other element's is read.)
  for (const el of [rootEl, document.body]) {
    if (!el) continue;
    const own = el.style, isRoot = el === rootEl;
    for (let i = 0; i < own.length; i++) {
      const name = own[i];
      if (!listable(name)) continue;
      const value = short(own.getPropertyValue(name));
      if (!value || value.length > MAX_VALUE) continue;
      const important = own.getPropertyPriority(name) === "important";
      const d = { scope: isRoot ? "<html style>" : "<body style>", value, style: own, sel: "", root: null, inline: el, match: null, cond: true, still: true, media: NONE, important, rank: important ? 4 : 1.5, live: isRoot };
      const e = entry(name);
      if (e.decls.length < MAX_KEEP) e.decls.push(d);
      else e.decls[MAX_KEEP - 1] = d;
    }
  }
  // …and the variables elements' own styles use.
  for (const own of styled) {
    const names = new Set();
    for (const m of own.matchAll(USES)) names.add(m[1]);
    for (const name of names) if (listable(name)) entry(name).uses++;
  }

  // The rules listed for each, and which of them is in effect on the root element.
  const cs = getComputedStyle(rootEl);
  fresh();
  // A variable a style() query asks the value of is not asked which of its declarations is in
  // effect by writing it another way (see contest): to the query, another spelling is another
  // value, and what it styles would change and change back. Nor is one it is made of.
  const those = [...queried];
  for (let i = 0; i < those.length && i < MAX; i++) {
    const e = found.get(those[i]);
    if (!e) continue;
    e.queried = true;
    for (const d of e.decls) {
      for (const m of d.value.matchAll(USES)) {
        if (queried.has(m[1])) continue;
        queried.add(m[1]);
        those.push(m[1]);
      }
    }
  }
  for (const [name, e] of found) {
    e.listed = e.decls.slice(0, MAX_WHERE);
    e.on = enlist(e, mark(name, e, cs, null), null);
  }
  contest(false);
  return { found, loose: countLoose(literals), pairs, unread, tokens: [], partial: false, looseOut: [], pairsOut: [], sels: matched, media, lit: "", inline: "" };
}

/** The literal values of the rules by what they come to: kind and value → { kind, key, rules,
 *  said, where }. (After the walk, so that the colours are asked at once, not one a rule.) */
function countLoose(literals) {
  const colours = new Set();
  for (const l of literals) if (l.kind === "colour") colours.add(l.value);
  learnColours(colours, root);
  const loose = new Map();
  const ids = new Map(); // `kind value` → `kind key`, "" for one that is not counted
  const once = new Set(); // a value counts once a rule, on however many sides it is
  let last = null;
  for (const { kind, value, style, c, sel } of literals) {
    if (style !== last) once.clear();
    last = style;
    const said = `${kind} ${value}`;
    let id = ids.get(said);
    if (id === undefined) {
      const key = looseKey(kind, value);
      ids.set(said, (id = key && `${kind} ${key}`));
    }
    if (!id || once.has(id)) continue;
    once.add(id);
    let l = loose.get(id);
    if (!l) loose.set(id, (l = { kind, key: id.slice(kind.length + 1), rules: 0, said: new Map(), where: [] }));
    l.rules++;
    l.said.set(value, (l.said.get(value) || 0) + 1);
    if (l.where.length < 3) l.where.push((c.text + sel).slice(0, 80));
  }
  return loose;
}

const NONE = [];
/** A value with something in it the engine puts in where it is used: what it comes to is asked. */
const SUBST = /\b(var|env|attr|if)\(/i;

/** The value set for a declaration, if one is. */
function setOf(ed, d) {
  if (ed) for (const [k, s] of ed.slots) if (k !== ROOT && s.style === d.style) return s;
  return null;
}

// Which declaration is in effect, where two or more hold for the root element: the one whose
// value comes to what the root element has (a `var()` in it put in). Where two or more come to
// that (the same value in both themes, two variables that say the same), the cascade itself is
// asked: the value is written another way in each in turn, in place, and the one the root element
// follows is the one. That styles the whole page again, so every such variable is asked at once,
// and the answer kept until the rules are read again or the page's theme changes.
const comes = new Map(); // a value with a var() in it → what it comes to on the root element
let ties = []; // the variables to ask it of: { name, e, fits, now }
/** A new look: nothing is known of what a value comes to, and nothing is to be asked yet. */
function fresh() {
  comes.clear();
  ties = [];
}

/** The value the root element has, written another way, so that it reads as other text and
 *  comes to the same in every rule that uses it: nothing of the page's changes while it is asked,
 *  no transition starts and no animation starts again. (A letter in the other case will not do:
 *  an animation's name is another name. Nor a zero after a number's point: a whole number is not
 *  one then.) By what the value has, strings apart:
 *  a hex colour, its first digit or letter as an escape (`#\31 11`);
 *  a letter, as an escape (`\66 adeIn`, `\72 ed`, `8\70x`, `\6f klch(…)`), a url's own apart;
 *  a number, with its sign written (`+10`), or a zero put after the sign it has (`-05`);
 *  a string, in the other quotation marks; a url with none, in quotation marks.
 *  A value no page writes (ASKED) for what is left, which has no other spelling the layer knows
 *  to be the same: a value that already has an escape outside a string, a string that has a
 *  quotation mark or an escape in it and nothing beside it, punctuation alone. Null for a value
 *  that is not to be written another way at all (a url of a file's): it keeps the first guess. */
function otherwise(now) {
  // (A string's own letters are left: masked, each character in its place.)
  const bare = now.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, (m) => " ".repeat(m.length));
  // A url is asked nothing, unless it is the data itself: written any other way (an escape,
  // quotation marks, a space) it is to the engine another picture, not yet loaded, and a
  // transition of the background it is starts. (Measured: `url(a.png)` as `url("a.png")`.)
  for (const m of bare.matchAll(/\burl\(/gi)) if (!/^\s*["']?data:/i.test(now.slice(m.index + 4))) return null;
  // (Nor is a url's name or its address written another way: `\75 rl(…)` is no url.)
  const free = bare.replace(/\burl\([^)]*\)?/gi, (m) => " ".repeat(m.length));
  if (!bare.includes("\\")) {
    const esc = (i) => `${now.slice(0, i)}\\${now.charCodeAt(i).toString(16)} ${now.slice(i + 1)}`;
    let m = /#(?=[0-9a-f])/i.exec(free);
    if (m) return esc(m.index + 1);
    // (Not the `e` of `1e3`, which is the number's.)
    m = /(?<!\d)[a-z]|(?<=\d)(?:[a-df-z]|e(?![+-]?\d))/i.exec(free);
    if (m) return esc(m.index);
    m = /(?<![\w.#])([+-]?)(?=\.?\d)/.exec(free);
    if (m) return `${now.slice(0, m.index)}${m[1] ? `${m[1]}0` : "+"}${now.slice(m.index + m[1].length)}`;
  }
  // A url with no quotation marks, given them (the data's: see above).
  const url = /\burl\(\s*([^"'()\\\s]+)\s*\)/i.exec(bare);
  if (url) return `${now.slice(0, url.index)}url("${url[1]}")${now.slice(url.index + url[0].length)}`;
  const str = /"([^"'\\]*)"|'([^"'\\]*)'/.exec(now);
  if (str && bare[str.index] === " ") {
    const q = str[0][0] === '"' ? "'" : '"';
    return `${now.slice(0, str.index)}${q}${str[1] ?? str[2]}${q}${now.slice(str.index + str[0].length)}`;
  }
  return ASKED;
}

/** The ties of this look asked (see mark): every variable's likeliest declaration written at
 *  once, then the next of those the root element did not follow. The root element's own style is
 *  not written to (the page may be watching it): it is the one where no rule takes. `edits`:
 *  the values set are in the rules (a place taken by one is kept). */
function contest(edits) {
  const all = ties;
  ties = [];
  if (!all.length) return;
  const t0 = performance.now();
  const cs = getComputedStyle(document.documentElement);
  let left = all.slice(0, MAX_TESTS).map((t) => ({
    ...t,
    asked: otherwise(t.now),
    order: t.fits.filter((d) => !d.inline).sort((a, b) => b.rank - a.rank || t.e.decls.indexOf(b) - t.e.decls.indexOf(a)),
    won: undefined,
  })).filter((t) => t.asked !== null);
  const done = [];
  for (let r = 0; left.length; r++) {
    // (Out of rounds, or of time: the last one left of two is taken to be it, unasked.)
    if (r >= MAX_ROUNDS || (r && performance.now() - t0 > TEST_MS)) {
      for (const t of left) if (r && t.order.length === r + 1 && t.order.length === t.fits.length) t.won = t.order[r];
      done.push(...left);
      break;
    }
    const wrote = [];
    for (const t of left) {
      const d = t.order[r];
      try {
        const had = d.style.getPropertyValue(t.name), pri = d.style.getPropertyPriority(t.name);
        d.style.setProperty(t.name, t.asked, pri);
        wrote.push([t, d, had, pri]);
      } catch {}
    }
    // (An escape may end in a space, and one be next to it: both are read as text is, here.)
    for (const [t, d] of wrote) if (short(cs.getPropertyValue(t.name)) === short(t.asked)) t.won = d;
    for (const [t, d, had, pri] of wrote) {
      try {
        d.style.setProperty(t.name, had, pri);
      } catch {}
    }
    const next = [];
    for (const t of left) {
      if (t.won || !t.order[r + 1]) done.push(t);
      else next.push(t);
    }
    left = next;
  }
  for (const t of done) {
    const won = t.won || t.fits.find((d) => d.inline);
    if (!won) continue;
    t.e.tie = won;
    const ed = edits ? T.edits.get(t.name) : null;
    t.e.on = -1;
    t.e.on = enlist(t.e, won, ed);
  }
}

/** Which of a variable's declarations is in effect on the root element: of those that hold
 *  there, the one that writes what the root element has; of two or more that do, the highest by
 *  rank, the later of two alike, until the root element is asked which it follows (contest, after
 *  every variable is marked). Null: none holds. */
function mark(name, e, cs, ed) {
  let on = null, n = 0;
  for (const d of e.decls) {
    if (!d.live) continue;
    n++;
    if (!on || d.rank >= on.rank) on = d;
  }
  if (n < 2) return on;
  const now = short(cs.getPropertyValue(name));
  if (!now) return on;
  // (A registered variable's value is computed: what is written is not what it reads as.)
  const strict = !!e.registered && e.registered.syntax !== "*";
  const fits = [];
  let best = null;
  for (const d of e.decls) {
    if (!d.live) continue;
    const said = setOf(ed, d)?.value ?? d.value;
    let to = said;
    if (strict) to = comesTo(name, said);
    else if (SUBST.test(said)) {
      to = comes.get(said);
      if (to === undefined) comes.set(said, (to = comesTo(name, said)));
    }
    if (!same(to, now)) continue;
    fits.push(d);
    if (!best || d.rank >= best.rank) best = d;
  }
  if (fits.length < 2) return best || on;
  if (e.tie && fits.includes(e.tie)) return e.tie;
  // (A registered one takes only its own syntax: left to the first guess, and asked on a set.)
  // …and so is one a style() query asks the value of (see walk).
  if (!strict && !e.queried) ties.push({ name, e, fits, now });
  return best;
}

/** A declaration's place among the listed ones, put there if it is not (in place of one that is
 *  neither in effect nor has a value set). -1 for none, or where there is no place. */
function enlist(e, d, ed) {
  if (!d) return -1;
  let i = e.listed.indexOf(d);
  if (i >= 0) return i;
  if (e.listed.length < MAX_WHERE) return e.listed.push(d) - 1;
  for (i = MAX_WHERE - 1; i >= 0; i--) {
    if (i === e.on || ed?.slots.has(i)) continue;
    e.listed[i] = d;
    return i;
  }
  return -1;
}

/** The elements of one shadow root a selector of its stylesheet's is for: its host, for `:host`
 *  and for `:host(…)` where the host is that (what comes after is not weighed). */
function elsIn(sr, sel, max) {
  // (A rule inside an @scope has no selector kept to ask with: none are told, and none is asked.)
  if (!sel) return [];
  if (!/^:host\b/.test(sel)) return [...sr.querySelectorAll(sel)].slice(0, max);
  if (sel.startsWith(":host(") && !sel.includes(",")) {
    let depth = 0, i = 5;
    for (; i < sel.length; i++) {
      if (sel[i] === "(") depth++;
      else if (sel[i] === ")" && !--depth) break;
    }
    try {
      if (!sr.host.matches(sel.slice(6, i))) return [];
    } catch {}
  }
  return [sr.host];
}

// A component whose stylesheet is in each of its elements (a <style> in the shadow root, not one
// adopted by them all) has as many rules as elements: a value set in the rule that was read (the
// first element's) is written in the same rule of each of the others, and put back there as in
// the first. The same rule: in the stylesheet of the same place in the shadow root, at the same
// place in it, of the same selector and conditions, and writing what the first one wrote (an
// element whose stylesheet is another is left as it is, and the value said to be held).
const chainOf = (rule) => {
  let s = "";
  for (let r = rule; r; r = r.parentRule) s += `${r.constructor.name}|${r.selectorText || ""}|${r.conditionText || ""}|${r.name || ""}\n`;
  return s;
};
/** Where a declaration's rule is in its shadow root: null for one that is in none, or in a
 *  stylesheet the elements share (adopted) or import. */
function placeOf(d) {
  if (!d.root || d.inline) return null;
  try {
    const path = [];
    let rule = d.style.parentRule;
    for (let i = 0; rule && i < 20; i++) {
      const up = rule.parentRule || rule.parentStyleSheet;
      const at = up ? Array.prototype.indexOf.call(up.cssRules, rule) : -1;
      if (at < 0) return null;
      path.unshift(at);
      if (!rule.parentRule) break;
      rule = rule.parentRule;
    }
    const sheet = rule?.parentStyleSheet;
    if (!sheet?.ownerNode || sheet.ownerRule) return null;
    const at = Array.prototype.indexOf.call(d.root.styleSheets, sheet);
    return at < 0 ? null : { tag: d.root.host.localName, sheet: at, path, chain: chainOf(d.style.parentRule) };
  } catch {
    return null;
  }
}
/** The rule at that place in another element's shadow root; null where it is not the same rule. */
function ruleAt(sr, place) {
  try {
    let r = sr.styleSheets[place.sheet];
    if (!r?.ownerNode) return null;
    for (const i of place.path) if (!(r = r.cssRules?.[i])) return null;
    return r.style && chainOf(r) === place.chain ? r : null;
  } catch {
    return null;
  }
}
const shown = (el, name) => short(getComputedStyle(el).getPropertyValue(name));

/** The other elements' rules a value set is written in too (see above), asked for with `ask`;
 *  and of every element the rule is for, whether it had the rule's value before it was written
 *  (`should`: those are the ones to show the value set). `apart`: an element the rule is for whose
 *  own rule is another; `over`: more elements than are written. */
function instances(name, s, d, pri, ask) {
  const first = d.root.host;
  const hosts = document.getElementsByTagName(s.place.tag);
  const seen = new Set([first]), peers = [], fresh = [];
  const should = (s.should ||= new Map());
  for (const el of should.keys()) if (!el.isConnected) should.delete(el);
  s.over = s.apart = false;
  const note = (sr) => {
    const els = elsIn(sr, d.sel, 2);
    for (const el of els) if (!should.has(el)) fresh.push(el);
    return els.length;
  };
  note(d.root);
  for (let i = 0; i < hosts.length; i++) {
    const host = hosts[i], sr = host.shadowRoot;
    if (host === first || !sr) continue;
    if (seen.size > MAX_PEERS) {
      s.over = true;
      break;
    }
    seen.add(host);
    const rule = ruleAt(sr, s.place);
    let ok = false;
    if (rule) {
      try {
        // (What the page wrote there: under the layer's own value, where that is still on it.)
        const k = T.written.get(rule.style)?.get(name);
        const cur = rule.style.getPropertyValue(name), curPri = rule.style.getPropertyPriority(name);
        const ours = k && cur === k.ours && curPri === k.oursPri;
        ok = exact(ours ? k.had : cur, s.orig) && (ours ? k.pri : curPri) === pri;
      } catch {}
    }
    if (!ok) {
      let own = 0;
      try {
        own = elsIn(sr, d.sel, 1).length;
      } catch {}
      if (own) s.apart = true;
      continue;
    }
    ask(rule.style, name, [s.value, pri, null]);
    peers.push(rule.style);
    try {
      note(sr);
    } catch {}
  }
  if (fresh.length) {
    const was = SUBST.test(s.orig) ? comesTo(name, s.orig) : short(s.orig);
    for (const el of fresh) should.set(el, shown(el, name) === was);
  }
  s.hosts = seen;
  s.peers = peers;
}

/** Whether the elements a value is written for are no longer those it was written for: one of
 *  the tag came or went, or one's stylesheet was replaced. */
function moved() {
  for (const ed of T.edits.values()) {
    for (const [k, s] of ed.slots) {
      if (k === ROOT || !s.place || !s.hosts) continue;
      let n = 0;
      const hosts = document.getElementsByTagName(s.place.tag);
      for (let i = 0; i < hosts.length && n <= MAX_PEERS; i++) {
        if (!hosts[i].shadowRoot) continue;
        if (!s.hosts.has(hosts[i])) return true;
        n++;
      }
      if (n !== s.hosts.size) return true;
      for (const style of s.peers) if (!style.parentRule?.parentStyleSheet?.ownerNode?.isConnected) return true;
    }
  }
  return false;
}

/** The elements a declaration's rule is for (a few of them): to ask what they show. */
function elsFor(d, max) {
  if (d.inline) return [d.inline];
  if (!d.sel) return [];
  try {
    if (d.root) {
      // (The first element of the tag, then the others: `:host([tone="warn"])` may be none of the first's.)
      const out = elsIn(d.root, d.sel, max);
      if (out.length >= max || !d.root.host.isConnected) return out;
      const hosts = document.getElementsByTagName(d.root.host.localName);
      for (let i = 0; i < hosts.length && i < MAX_PEERS && out.length < max; i++) {
        const sr = hosts[i].shadowRoot;
        if (sr && sr !== d.root) out.push(...elsIn(sr, d.sel, max - out.length));
      }
      return out;
    }
    if (max === 1) {
      const el = document.querySelector(d.sel);
      return el && !el.closest("b42-review") ? [el] : [];
    }
    const out = [];
    for (const el of document.querySelectorAll(d.sel)) {
      if (!el.closest("b42-review")) out.push(el);
      if (out.length >= max) break;
    }
    return out;
  } catch {
    return [];
  }
}

/** What a variable comes to on the root element (the body, for one only it has). */
function valueAt(name) {
  const v = short(getComputedStyle(document.documentElement).getPropertyValue(name));
  return v || (document.body ? short(getComputedStyle(document.body).getPropertyValue(name)) : "");
}

/** One variable as the view has it; null for one with no value to show.
 *  @returns {any} */
function tokenOf(name, e) {
  let value = valueAt(name);
  const local = !value;
  // A component's own: what it comes to on the first element one of its rules is for.
  if (local) {
    for (let i = 0; i < e.decls.length && i < MAX_WHERE && !value; i++) {
      const d = e.decls[i];
      const el = d.cond ? elsFor(d, 1)[0] : null;
      if (el) value = short(getComputedStyle(el).getPropertyValue(name));
    }
    value ||= setOf(T.edits.get(name), e.decls[0] || {})?.value || e.decls[0]?.value || "";
  }
  if (!value || value.length > MAX_VALUE) return null;
  const ed = T.edits.get(name);
  /** @type {any} */
  let t = { name, ...kindOf(name, value, e.fn), value };
  if (t.kind === "colour") {
    // (A colour is what the engine reads as one, in the page: what it does not is none.)
    const lch = lchOf(t.css || value);
    if (lch) t.lch = lch;
    else t = { name, kind: "other", value };
  }
  if (e.registered) t.registered = e.registered;
  t.where = e.listed.map((d, i) => {
    /** @type {any} */
    const w = { scope: d.scope, value: d.value };
    if (i === e.on && !local) w.on = true;
    if (t.kind === "colour" && !d.value.includes("var(")) {
      const lch = lchOf(d.value) || (t.bare ? lchOf(`${t.bare.fn}(${d.value})`) : null);
      if (lch) w.lch = lch;
    }
    const s = ed?.slots.get(i);
    if (s) {
      w.set = s.value;
      w.was = d.value;
    }
    return w;
  });
  t.uses = e.uses;
  if (local) t.local = true;
  const s = ed?.slots.get(ROOT);
  if (s) {
    t.set = s.value;
    t.was = ed.base;
  }
  if (ed?.held) t.held = true;
  return t;
}

const inOrder = new Intl.Collator("en", { numeric: true }).compare;

/** What tokenOf will ask of the engine for these variables, asked at once: the colours and the
 *  sizes among what they come to and what their rules write. (One missed is asked by itself.) */
function learn(w, names, cs) {
  const colours = [], sizes = [];
  for (const { name } of names) {
    const e = w.found.get(name);
    for (const v of new Set([short(cs.getPropertyValue(name)), ...e.listed.map((d) => d.value)])) {
      // (Nor is one asked that lchOf and sizeOf read by themselves.)
      if (!v || v.length > MAX_VALUE || v.includes("var(") || lchs.has(v) || LENGTH.test(v) || channelsOf(v)) continue;
      if (supports("color", v)) colours.push(v);
      else if (supports("margin-left", v)) sizes.push(v);
      else {
        const bare = bareOf(name, v, e.fn);
        if (bare) colours.push(bare.css);
      }
    }
  }
  learnLchs(colours);
  learnSizes(sizes, root);
}

/** The tokens of what a walk found: which are listed, then each; the literal values and the
 *  pairs that go with them. */
function list(w) {
  probing();
  const rootEl = document.documentElement;
  const cs = getComputedStyle(rootEl);
  for (const { name } of tokensOf(rootEl)) if (!w.found.has(name)) w.found.set(name, { decls: [], uses: 0, fn: "", registered: null, listed: [], on: -1 });
  // (Used and never declared: another origin's, or a typo. Not a variable of the page's to list.)
  let names = [];
  for (const [name, e] of w.found) {
    const here = !!short(cs.getPropertyValue(name));
    if (here || e.decls.length || e.registered) names.push({ name, uses: e.uses, here });
  }
  // More than are listed: the ones the page uses most, the root element's before a component's.
  w.partial = names.length > MAX;
  if (w.partial) names = names.sort((a, b) => b.uses - a.uses || Number(b.here) - Number(a.here)).slice(0, MAX);
  names.sort((a, b) => inOrder(a.name, b.name));
  learn(w, names, cs);
  const tokens = [];
  for (const { name } of names) {
    const t = tokenOf(name, w.found.get(name));
    if (t) tokens.push(t);
  }
  w.tokens = tokens;
  w.looseOut = looseOf(w.loose, tokens);
  const colour = new Set(tokens.filter((t) => t.kind === "colour").map((t) => t.name));
  w.pairsOut = [...w.pairs.values()].filter((p) => colour.has(p.fg) && colour.has(p.bg)).sort((a, b) => b.rules - a.rules).slice(0, MAX_PAIRS);
}

const put = () => {
  const w = T.walk;
  // (The variables item by item: a value set makes again the few it changes, relist, and a
  // slider sets sixty a second. The whole list was 83 kB a step with five hundred of them.)
  if (T.want && w) putView("tokens", { tokens: w.tokens, loose: w.looseOut, pairs: w.pairsOut, unread: w.unread, partial: w.partial }, ["tokens"]);
};

/** The page's rules read again, with nothing of the layer's in them: the values set are taken
 *  out first and written again after, so what is read is what the page writes. A value set stays
 *  with its rule: the same rule while it is there; where the stylesheet was replaced (a hot
 *  reload), the rule of the same scope: the one that writes what the edited one wrote, or as many
 *  of that scope before it. One whose rule is gone goes, and so does one the rule now says itself
 *  (the agent wrote it into the code and the page took it: the page shows its code, not the
 *  layer's word over it). */
function read() {
  unwrite();
  const w = (T.walk = walk());
  if (T.edits.size) probing();
  for (const [name, ed] of T.edits) {
    const e = w.found.get(name);
    const slots = new Map(), used = new Set();
    for (const [k, s] of ed.slots) {
      if (k === ROOT) {
        if (!(e && e.on >= 0 && taken(e.listed[e.on].value, ed.base, s.value))) slots.set(k, s);
        continue;
      }
      if (!e) continue;
      let d = e.decls.find((x) => x.style === s.style);
      if (!d) {
        const all = e.decls.filter((x) => x.scope === s.scope);
        const of = all.filter((x) => !used.has(x));
        const alike = of.filter((x) => exact(x.value, s.orig));
        // (None writes what the edited one wrote, and there are fewer or more of them: its rule
        // went, and the one now in its place is another.)
        if (!alike.length) d = all.length === s.of ? all[s.nth] : null;
        else d = alike.length === 1 || !alike.includes(all[s.nth]) ? alike[0] : all[s.nth];
      }
      if (!d || used.has(d) || taken(d.value, s.orig, s.value)) continue;
      const i = enlist(e, d, { slots });
      if (i < 0 || slots.has(i)) continue;
      used.add(d);
      slots.set(i, { value: s.value, code: s.code, ...slotOf(e, d) });
    }
    ed.slots = slots;
    if (!slots.size) T.edits.delete(name);
  }
  write();
  for (const name of T.edits.keys()) settle(name);
  list(w);
  snap(w);
  hear(w);
  watch();
}

/** Whether the page's code has taken a value set: its rule now writes that very text; or it no
 *  longer writes what it did (`was`) and what it writes is the same colour, written another way.
 *  A rule that still writes what it did has taken nothing, whatever colour both come to: `RED`
 *  set over `red` is another animation's name, and is still set. */
const taken = (said, was, value) => exact(said, value) || (!exact(said, was) && alike(said, value));

/** What a value set keeps of its rule: to find it again (which of the rules of its scope it is,
 *  and of how many), and to tell whether it is still the page's (the shadow root it is in). */
const slotOf = (e, d) => {
  const of = e.decls.filter((x) => x.scope === d.scope);
  return { scope: d.scope, style: d.style, orig: d.value, nth: of.indexOf(d), of: of.length, root: d.root, place: placeOf(d) };
};

let took = 0; // how long the last look took
/** The rules read, and the view told. `asked`: by the view, which is told all of it; a look of
 *  the layer's own (the page's stylesheets changed) tells only what is not as it was told, and
 *  nothing where all is (a page that puts in a <style> a frame changes no variable by it).
 *  With the view not up and a value set, the rules are read all the same, for the value to be
 *  written in the rule now in the place of its own: nothing is told, and nothing kept (see forget). */
function look(asked) {
  clearTimeout(soon);
  soon = 0;
  if (!T.want && !T.edits.size) return watch();
  const t0 = performance.now();
  const old = asked ? null : T.walk;
  read();
  if (old?.tokens.length) keep(T.walk, old.tokens, old.looseOut, old.pairsOut);
  took = performance.now() - t0;
  put();
  quiet();
  if (!T.want) forget();
}

/** Whether two things of a view say the same: plain values, lists, objects of the same fields. */
function equal(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const k of keys) if (!(k in b) || !equal(a[k], b[k])) return false;
  return true;
}

/** The tokens just made that came out as the ones that went are the objects that went, and the
 *  list itself where every one is; the literal values and the pairs too (putView sends what is
 *  not the object that went). */
function keep(w, old, loose, pairs) {
  const was = new Map(old.map((t) => [t.name, t]));
  let all = old.length === w.tokens.length;
  const next = w.tokens.map((t, i) => {
    const o = was.get(t.name);
    const kept = o && equal(o, t) ? o : t;
    if (kept !== old[i]) all = false;
    return kept;
  });
  w.tokens = all ? old : next;
  if (equal(loose, w.looseOut)) w.looseOut = loose;
  if (equal(pairs, w.pairsOut)) w.pairsOut = pairs;
}

// ── a page that changes under the view ──────────────────────────────────────────────────────
// A theme switched while the view is up (the root element's class, a data attribute, its colour
// scheme; a media query a variable is declared inside, as the window is resized): which
// declaration is in effect and what the colours come to are told again, without the rules being
// walked. The system's scheme changes what media queries hold: that is a look.
// A root element whose attributes change for another reason (a scroll position, sixty times a
// second) is asked only what could matter: nothing is made again, and nothing sent.
//
// The page's stylesheets replaced while the view is up (a hot reload swaps a <link> or a <style>,
// a route puts its own in): the rules are read again, and a value set is written in the rule now
// in the place of the one it was in. Rules taken out and put in by script say nothing to anyone:
// it is asked, while a value is set, whether its rule is still the page's.
// A value set outlasts the view (the page is looked at beside a working agent, the values still
// on it): while one is set the stylesheets are watched, and its rule asked after, view or none.
let seen = null, sheets = null, dark = null, due = 0, soon = 0, asking = 0, pace = 0;
let heard = []; // the media queries listened to
const THEME = 1, INLINE = 2;

/** What a declaration's conditions come to now (see remark). */
const condOf = (w, d) => !d.dead && d.still && d.media.every((q) => w.media.get(q)?.on);
/** Whether a declaration's stylesheet is off now, or one that imports it: a script that turns a
 *  stylesheet on and off (a theme's) tells no one. */
function deadNow(d) {
  try {
    let sheet = d.style.parentRule?.parentStyleSheet;
    for (let i = 0; sheet && i < 20; i++) {
      if (sheet.disabled) return true;
      sheet = sheet.ownerRule?.parentStyleSheet;
    }
  } catch {}
  return false;
}
const matchesRoot = (sel) => {
  try {
    return document.documentElement.matches(sel);
  } catch {
    return false;
  }
};
const inlineNow = () => `${document.documentElement.getAttribute("style") || ""}|${document.body?.getAttribute("style") || ""}`;
const litNow = (cs = getComputedStyle(document.documentElement)) => `${cs.colorScheme}|${cs.color}`;
/** What `changed` compares with: the page as it was when the tokens were last made. */
function snap(w) {
  w.lit = litNow();
  w.inline = inlineNow();
}
const mediaMoved = (w) => {
  for (const m of w.media.values()) if (!!m.mql?.matches !== m.on) return true;
  return false;
};
/** Whether anything the tokens are made of is no longer as it was: a selector some declaration
 *  has that the root element now matches or no longer does, a media query, the root element's
 *  colour scheme (THEME); the root element's own style, or the body's (INLINE). 0: nothing. */
function changed() {
  const w = T.walk;
  let what = mediaMoved(w) ? THEME : 0;
  if (!what) {
    for (const [sel, was] of w.sels) {
      if (matchesRoot(sel) === was) continue;
      what = THEME;
      break;
    }
  }
  if (!what && litNow() !== w.lit) what = THEME;
  if (inlineNow() !== w.inline) what |= INLINE;
  return what;
}
const stale = () => {
  if (!T.want || due) return;
  due = setTimeout(() => {
    due = 0;
    if (!T.want || !T.walk) return;
    const what = changed();
    if (!what) return;
    remark(what);
    put();
    quiet();
  }, 100);
};
const schemed = () => T.want && look(true);
/** The layer's own writes to the root element's style are not the page's changes. */
const quiet = () => {
  seen?.takeRecords();
  if (T.walk) T.walk.inline = inlineNow();
};

/** The media queries the variables are declared inside are listened to (the last look's). */
function hear(w) {
  for (const mql of heard) mql.removeEventListener("change", stale);
  heard = [];
  if (!T.want || !w) return;
  for (const m of w.media.values()) {
    if (!m.mql) continue;
    m.mql.addEventListener("change", stale);
    heard.push(m.mql);
  }
}

/** A look, a moment after the page's stylesheets changed (a timer, not a frame: a page that is
 *  not shown is given none); longer after a look that took long, on a page that changes them
 *  all the time. */
const again = () => {
  if (!T.want && !T.edits.size) return;
  clearTimeout(soon);
  soon = setTimeout(() => {
    soon = 0;
    look();
  }, Math.max(SWAP_MS, took * 4));
};
const isSheet = (n) => n?.nodeType === 1 && (n.localName === "style" || (n.localName === "link" && /\bstylesheet\b/i.test(n.getAttribute("rel") || ""))) && !n.closest("b42-review, b42-marks");
/** …or has one inside (a part of the page put in whole, its stylesheet with it). */
const has = (n) => n.nodeType === 1 && !!n.firstElementChild && !/^b42-/.test(n.localName) && !!n.querySelector("style, link[rel~=stylesheet i]");
/** A stylesheet's element came, went, or was written (its text, where it is from, its media). */
function swapped(records) {
  if (soon) return; // (a look is already to come)
  for (const r of records) {
    const t = r.target.nodeType === 1 ? r.target : r.target.parentNode;
    if (r.type !== "childList") {
      if (isSheet(t)) return again();
      continue;
    }
    if (isSheet(t)) return again();
    for (const n of r.addedNodes) if (isSheet(n) || has(n)) return again();
    for (const n of r.removedNodes) if (n.nodeType === 1 && (n.localName === "style" || n.localName === "link" || has(n))) return again();
  }
}
/** A <link>'s rules are there once it has loaded, not when it is put in. */
const loaded = (e) => isSheet(e.target) && e.target.localName === "link" && again();

/** Whether the rule a value is set in is no longer the page's: taken out of its stylesheet, or
 *  its stylesheet out of the page (its element gone or written again, no longer adopted). */
function gone(s) {
  let rule, sheet;
  try {
    rule = s.style?.parentRule;
    if (!rule) return false; // (an element's own style)
    sheet = rule.parentStyleSheet;
    for (let i = 0; sheet && i < 20; i++) {
      const owner = /** @type {any} */ (sheet.ownerNode);
      if (owner) return !owner.isConnected;
      if (!sheet.ownerRule) return !(document.adoptedStyleSheets?.includes(sheet) || s.root?.adoptedStyleSheets?.includes(sheet));
      sheet = sheet.ownerRule.parentStyleSheet;
    }
  } catch {}
  return true;
}
/** Whether any value set is in a rule that is gone (one known to be, and not found again, apart). */
function astray() {
  for (const ed of T.edits.values()) for (const [k, s] of ed.slots) if (k !== ROOT && !s.lost && gone(s)) return true;
  return false;
}
let counted = -1, countedAt = 0; // the document's version when moved() was last asked, and when
/** Whether moved() is worth asking: something in the document changed since it was, or a while went. */
function stirred() {
  const now = performance.now();
  if (domVersion === counted && now - countedAt < COUNT_MS) return false;
  counted = domVersion;
  countedAt = now;
  return true;
}
/** While a value is set, it is asked every so often whether its rule is still there: rules a
 *  script takes out and puts in (CSS in JS) are told to no one. Less often while the view is not up. */
function tend() {
  const every = !T.edits.size ? 0 : T.want ? SWAP_MS : AWAY_MS;
  if (every === pace) return;
  pace = every;
  clearInterval(asking);
  asking = 0;
  if (every) {
    asking = setInterval(() => {
      if (!astray()) {
        // An element of a component came or went: the value is written in the new one's rule.
        if (!stirred() || !moved()) return;
        if (!T.walk) return look();
        write();
        for (const name of T.edits.keys()) {
          settle(name);
          relist(name);
        }
        restyled();
        put();
        return quiet();
      }
      look();
      // (Not found again and still set: not asked of again, until the rules are next read.)
      for (const ed of T.edits.values()) for (const [k, s] of ed.slots) if (k !== ROOT && gone(s)) s.lost = true;
    }, every);
  }
}

/** What is watched is what there is someone to tell: the page's theme while the view is up, its
 *  stylesheets while the view is up or a value is set. Asked whenever either changes. */
function watch() {
  if (!T.want) {
    seen?.disconnect();
    seen = null;
    dark?.removeEventListener("change", schemed);
    dark = null;
    hear(null);
    clearTimeout(due);
    due = 0;
  } else if (!seen) {
    seen = new MutationObserver(stale);
    seen.observe(document.documentElement, { attributes: true });
    if (document.body) seen.observe(document.body, { attributes: true });
    dark = matchMedia("(prefers-color-scheme: dark)");
    dark.addEventListener("change", schemed);
  }
  if (!T.want && !T.edits.size) {
    sheets?.disconnect();
    sheets = null;
    document.removeEventListener("load", loaded, true);
    clearTimeout(soon);
    soon = 0;
  } else if (!sheets) {
    sheets = new MutationObserver(swapped);
    if (document.head) sheets.observe(document.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["href", "rel", "media", "disabled"] });
    if (document.body) sheets.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("load", loaded, true);
  }
  tend();
}

/** Which declarations hold for the root element as it now is (its selectors, the media queries
 *  they are inside), and which is in effect; the tokens made again (the ones that come out the
 *  same are the objects that went, and the list itself where every one is). Where only the root
 *  element's own style changed (`what` is INLINE), only the tokens whose value did. */
function remark(what = THEME) {
  const w = T.walk, rootEl = document.documentElement;
  if (!(what & THEME)) {
    relist(null);
    return snap(w);
  }
  const cs = getComputedStyle(rootEl);
  for (const m of w.media.values()) m.on = !!m.mql?.matches;
  for (const sel of w.sels.keys()) w.sels.set(sel, matchesRoot(sel));
  fresh();
  for (const [name, e] of w.found) {
    for (const d of e.decls) {
      if (d.match == null) continue;
      d.cond = condOf(w, d);
      d.live = d.cond && !!w.sels.get(d.match);
    }
    const ed = T.edits.get(name);
    e.tie = null;
    const on = mark(name, e, cs, ed);
    e.on = -1;
    e.on = enlist(e, on, ed);
  }
  contest(true);
  for (const name of T.edits.keys()) settle(name);
  const old = w.tokens, loose = w.looseOut, pairs = w.pairsOut;
  list(w);
  keep(w, old, loose, pairs);
  snap(w);
}

/** The literal values worth saying: those a variable already says, and those written often
 *  enough to want one (a size only where the page has a scale of its kind). */
function looseOf(loose, tokens) {
  const colours = new Map(), sizes = { space: new Map(), radius: new Map(), text: new Map() };
  const uses = new Map();
  learnColours(tokens.filter((t) => t.kind === "colour").map((t) => t.css || t.value), root);
  const add = (map, key, t) => {
    (map.get(key) || map.set(key, []).get(key)).push(t.name);
    uses.set(t.name, t.uses);
  };
  for (const t of tokens) {
    if (t.local || t.set !== undefined || t.where.some((w) => w.set !== undefined)) continue;
    if (t.kind === "colour") {
      const c = colourOf(t.css || t.value, root);
      if (c) add(colours, c, t);
    } else if (t.kind === "size" && Number.isFinite(t.size)) {
      const k = familyOf(t.name);
      if (k) add(sizes[k], String(Math.round(t.size * 100) / 100), t);
    }
  }
  const out = [];
  for (const l of loose.values()) {
    const names = (l.kind === "colour" ? colours.get(l.key) : sizes[l.kind].get(l.key)) || [];
    const scale = l.kind === "colour" || sizes[l.kind].size > 0;
    if (!names.length && (!scale || l.rules < (l.kind === "colour" ? 2 : 3))) continue;
    const value = [...l.said].sort((a, b) => b[1] - a[1])[0][0];
    out.push({ kind: l.kind, value, rules: l.rules, where: l.where, tokens: [...names].sort((a, b) => uses.get(b) - uses.get(a) || a.length - b.length).slice(0, 4) });
  }
  return out.sort((a, b) => b.rules - a.rules).slice(0, MAX_LOOSE).map((o) => {
    const lch = o.kind === "colour" ? lchOf(o.value) : null;
    return lch ? { ...o, lch } : o;
  });
}

// ── a value set from the view ───────────────────────────────────────────────────────────────
/** One declaration written in a style of the page's, what was there kept. False where it is
 *  not taken (a stylesheet that will not be written, a value the engine drops). */
function putIn(style, name, value, pri) {
  let m = T.written.get(style);
  let k = m?.get(name);
  try {
    const cur = style.getPropertyValue(name), curPri = style.getPropertyPriority(name);
    // (Written by the page since, its value or how important it is: that is what was there.)
    if (k && (cur !== k.ours || curPri !== k.oursPri)) k = null;
    if (k && k.said === value && curPri === pri) return k.ok;
    if (!k) {
      if (!m) {
        T.written.set(style, (m = new Map()));
        const el = ownerOf(style);
        if (el) T.attrs.set(style, { had: el.getAttribute("style"), ours: el.getAttribute("style"), page: false });
      }
      m.set(name, (k = { had: cur, pri: curPri, ours: cur, oursPri: curPri, said: "", ok: false }));
    }
    k.said = value;
    const a = T.attrs.get(style), el = a && ownerOf(style);
    // (Written by the page since the layer last did: no longer the layer's to put back whole.)
    if (a && el?.getAttribute("style") !== a.ours) a.page = true;
    style.setProperty(name, value, pri);
    // (As the engine now reads it, which is not always as it was said: what is looked for when
    // it is taken back.)
    k.ours = style.getPropertyValue(name);
    k.oursPri = style.getPropertyPriority(name);
    if (a) a.ours = el?.getAttribute("style") ?? null;
    k.ok = !!k.ours && (same(k.ours, value) || k.ours !== cur) && style.getPropertyPriority(name) === pri;
  } catch {
    if (k) k.ok = false;
    return false;
  }
  return k.ok;
}

/** …and taken back: what was there, as important as it was. (Unless the page has written there
 *  since, another value or the same one more or less important: then it is the page's.) */
function takeBack(style, name) {
  const m = T.written.get(style);
  const k = m?.get(name);
  if (!k) return;
  m.delete(name);
  if (!m.size) T.written.delete(style);
  // An element's own style: its attribute as it was before the layer first wrote there, to the
  // letter (the engine writes a style its own way: `--x:1px` comes back as `--x: 1px;`), once the
  // last of the layer's values is out of it and nothing else in it has changed since.
  const a = T.attrs.get(style), el = a && ownerOf(style);
  if (a && el?.getAttribute("style") !== a.ours) a.page = true;
  try {
    if (style.getPropertyValue(name) !== k.ours || style.getPropertyPriority(name) !== k.oursPri) return;
    if (k.had) style.setProperty(name, k.had, k.pri);
    else style.removeProperty(name);
  } catch {
  } finally {
    if (a && m.size) a.ours = el?.getAttribute("style") ?? null;
    else if (a) {
      T.attrs.delete(style);
      if (el && !a.page) a.had === null ? el.removeAttribute("style") : el.setAttribute("style", a.had);
    }
  }
}

/** The element a style is the own style of, of the two the layer writes: the root element, the body. */
const ownerOf = (style) => (style === document.documentElement.style ? document.documentElement : style === document.body?.style ? document.body : null);

/** Everything of the layer's out of the page's rules, the values set kept: before a walk. */
function unwrite() {
  for (const [style, m] of [...T.written]) for (const name of [...m.keys()]) takeBack(style, name);
  if (T.sheet) T.sheet.replaceSync("");
}

/** The values set, on the page: one for a rule in the rule itself, as important as the rule
 *  had it; one set with no rule named in the layer's stylesheet, `:root`, important, and on the
 *  root element itself where that did not hold (`forced`). What is no longer set is put back. */
function write() {
  const rules = [];
  const want = new Map(); // a style → name → [value, priority, slot]
  const ask = (style, name, v) => (want.get(style) || want.set(style, new Map()).get(style)).set(name, v);
  for (const [name, ed] of T.edits) {
    const e = T.walk?.found.get(name);
    for (const [k, s] of ed.slots) {
      if (k === ROOT) rules.push(`:root{${name}:${s.value} !important}`);
      else if (e?.listed[k]) {
        const pri = e.listed[k].important ? "important" : "";
        ask(s.style, name, [s.value, pri, s]);
        if (s.place && e.listed[k].root) instances(name, s, e.listed[k], pri, ask);
      }
    }
    if (ed.forced !== undefined) ask(document.documentElement.style, name, [ed.forced, "important", null]);
  }
  if (!rules.length) {
    if (T.sheet) adopt(T.sheet, false);
  } else {
    T.sheet ||= new CSSStyleSheet();
    // (One rule at a time: a value the parser will not take loses its own rule, not the rest.)
    T.sheet.replaceSync("");
    for (const r of rules) {
      try {
        T.sheet.insertRule(r, T.sheet.cssRules.length);
      } catch {}
    }
    adopt(T.sheet, true);
  }
  for (const [style, m] of [...T.written]) for (const name of [...m.keys()]) if (!want.get(style)?.has(name)) takeBack(style, name);
  for (const [style, m] of want) {
    for (const [name, [value, pri, s]] of m) {
      const ok = putIn(style, name, value, pri);
      if (s) s.failed = !ok;
    }
  }
}

/** The properties that take what a registered variable's syntax takes: to ask whether a value
 *  is one. */
const TAKES = { "<color>": "color", "<length>": "margin-left", "<length-percentage>": "margin-left", "<angle>": "rotate", "<time>": "transition-delay", "<integer>": "z-index" };

/** What a value comes to on an element of the layer's own that inherits the root's variables. */
function comesTo(name, value) {
  probing();
  probe.style.setProperty(name, value);
  const v = short(getComputedStyle(probe).getPropertyValue(name));
  probe.style.removeProperty(name);
  return v;
}

/** Whether the root element now has the value set: what it computes for the variable is what
 *  the value comes to. */
function shows(name, e, ed, value) {
  const reg = e?.registered;
  const strict = reg && reg.syntax !== "*";
  // (A registered variable keeps what it had for a value that is not of its syntax.)
  if (strict && !value.includes("var(") && TAKES[reg.syntax] && !supports(TAKES[reg.syntax], value)) return false;
  const now = short(getComputedStyle(document.documentElement).getPropertyValue(name));
  if (now === comesTo(name, value)) return true;
  // (A registered one is computed, and by the root element's own measures, not the layer's: it
  // is enough that it moved.)
  return !!strict && now !== ed.base;
}

/** Whether a rule's own elements show the value set in it: one of the first few it is for
 *  does. True where it cannot be told (a rule whose conditions do not hold now or with no
 *  element, a value with a `var()` in it, which an element may read its own way). */
function follows(name, e, d, value, s) {
  if (!d.cond || value.includes("var(") || (e.registered && e.registered.syntax !== "*")) return true;
  // (A component's own rule, written in each of its elements: every one that had the rule's
  // value is to show the one set, not one of them.)
  const all = s?.should;
  const els = all ? [...all.keys()].filter((el) => el.isConnected) : elsFor(d, MAX_ASKED);
  // (On the root element another declaration is in effect, and is marked: nothing is held.)
  if (!els.length || els.includes(document.documentElement)) return true;
  const want = comesTo(name, value);
  let some = false;
  for (const el of els) {
    if (shown(el, name) === want) some = true;
    else if (all?.get(el)) return false;
  }
  return some;
}

/** After a write: does each value set show where it is for? One for no rule, on the root
 *  element: where `:root` does not hold over the page's own declaration it is put on the root
 *  element itself. One for the declaration in effect, on the root element; one for another rule,
 *  on an element the rule is for. `held` where one does not show, or could not be written. */
function settle(name) {
  const ed = T.edits.get(name);
  if (!ed) return;
  const e = T.walk?.found.get(name);
  let held = false;
  const r = ed.slots.get(ROOT);
  if (!r) {
    if (ed.forced !== undefined) {
      delete ed.forced;
      write();
    }
  } else {
    if (ed.forced !== undefined && ed.forced !== r.value) {
      ed.forced = r.value;
      write();
    }
    let ok = shows(name, e, ed, r.value);
    if (!ok && ed.forced === undefined) {
      ed.forced = r.value;
      write();
      ok = shows(name, e, ed, r.value);
    }
    held = !ok;
  }
  for (const [k, s] of ed.slots) {
    const d = k === ROOT ? null : e?.listed[k];
    if (!d) continue;
    if (s.failed || s.over || s.apart || !(k === e.on ? r || shows(name, e, ed, s.value) : follows(name, e, d, s.value, s))) held = true;
  }
  if (held) ed.held = true;
  else delete ed.held;
}

/** The value set for the declaration taken to be in effect does not show on the root element:
 *  another one is (a selector of more weight, a later layer). The others that hold are tried,
 *  the value written in each in turn: the one the root element follows is the one in effect, and
 *  the value set goes to it (the rule named was named for being the one in effect: a value in a
 *  rule that does not show is no use). False where none takes: it stays where it was, held. */
function reseat(name, e, ed, k) {
  const s = ed.slots.get(k);
  const w = T.walk;
  // (Which hold is asked again: the page may have switched its theme this moment.)
  for (const m of w.media.values()) m.on = !!m.mql?.matches;
  // …and a stylesheet may have been turned on or off by script since.
  for (const d of e.decls) {
    if (d.match == null) continue;
    d.dead = deadNow(d);
    d.cond = condOf(w, d);
    d.live = d.cond && matchesRoot(d.match);
  }
  const tried = e.decls.filter((d) => d.live && d !== e.listed[k] && !setOf(ed, d)).sort((a, b) => b.rank - a.rank || e.decls.indexOf(b) - e.decls.indexOf(a)).slice(0, MAX_TRIED);
  ed.slots.delete(k);
  write();
  for (const d of tried) {
    const pri = d.important ? "important" : "";
    let took = false;
    try {
      const had = d.style.getPropertyValue(name);
      d.style.setProperty(name, s.value, pri);
      took = shows(name, e, ed, s.value);
      d.style.setProperty(name, had, pri);
    } catch {}
    if (!took) continue;
    e.on = -1;
    const i = enlist(e, d, ed);
    if (i < 0) break;
    e.on = i;
    e.tie = d;
    ed.slots.set(i, { value: s.value, code: s.code, ...slotOf(e, d) });
    write();
    return true;
  }
  ed.slots.set(k, s);
  write();
  return false;
}

/** `code`: a host's script sets it (see setOwn); without it the value is the reviewer's from now
 *  on, a script's before or not. Returns the slot the value is in. */
function setValue(name, value, scope, code) {
  if (typeof name !== "string" || !TOKEN_NAME.test(name) || typeof value !== "string") return;
  value = short(value).slice(0, MAX_VALUE);
  // (Nothing that would end the declaration, or the rule.)
  if (/[;{}]/.test(value)) return;
  if (!T.walk) read();
  else {
    // A rule a value is set in, or the one this is for, is no longer the page's (its stylesheet
    // was replaced this moment): the rules are read again first, and the rule named is the one
    // in its place.
    const was = T.walk.found.get(name);
    const aim = Number.isInteger(scope) ? was?.listed[scope] : was?.listed[was.on];
    if (astray() || (aim && gone(aim))) {
      const at = aim && Number.isInteger(scope) ? slotOf(was, aim) : null;
      clearTimeout(due);
      due = 0;
      read();
      if (at) {
        const e = T.walk.found.get(name);
        const of = e ? e.decls.filter((x) => x.scope === at.scope) : [];
        const d = of.length === at.of ? of[at.nth] : of.find((x) => exact(x.value, at.orig));
        scope = d ? enlist(e, d, T.edits.get(name)) : -1;
        if (scope < 0) return put(); // (its rule went: the view is told what there is now)
      }
    }
    // (A change of the page's not yet told: told first, so the rule in effect is the one now.)
    else if (due || seen?.takeRecords().length || mediaMoved(T.walk)) {
      clearTimeout(due);
      due = 0;
      const what = changed();
      if (what) remark(what);
    }
  }
  const w = T.walk;
  const e = w.found.get(name);
  let ed = T.edits.get(name);
  // Which rule: the one named; else the one in effect on the root element; else, of a variable
  // the root element has none of (a component's own), the first rule listed; else none (`:root`).
  const first = () => (e?.listed.length && !ed?.slots.has(ROOT) && (ed?.slots.has(0) || !short(getComputedStyle(document.documentElement).getPropertyValue(name))) ? 0 : ROOT);
  let slots;
  if (scope === undefined || scope === null) {
    const k = e && e.on >= 0 ? e.on : first();
    slots = value ? [k] : [...new Set([ROOT, k])];
  } else {
    if (!Number.isInteger(scope) || !e?.listed[scope]) return; // (not listed)
    slots = [scope];
  }
  if (!value) {
    if (!ed) return;
    for (const k of slots) ed.slots.delete(k);
    if (!ed.slots.size) T.edits.delete(name);
  } else {
    if (!ed) T.edits.set(name, (ed = { base: short(getComputedStyle(document.documentElement).getPropertyValue(name)), slots: new Map() }));
    const k = slots[0];
    ed.slots.set(k, k === ROOT ? { value, scope: "", code } : { ...ed.slots.get(k), value, code, ...(ed.slots.has(k) ? {} : slotOf(e, e.listed[k])) });
  }
  write();
  // (Said to be in effect, and the root element does not follow: it was not. See reseat.)
  const k = slots[0];
  if (value && k !== ROOT && k === e.on && !ed.slots.get(k).failed && !ed.slots.has(ROOT) && !shows(name, e, ed, value)) reseat(name, e, ed, k);
  settle(name);
  // (A reseat put it with the rule that is in effect.)
  const slot = ed?.slots.get(k) || ed?.slots.get(e?.on);
  restyled();
  relist(name);
  put();
  quiet();
  watch();
  // (Asked for while the view is not up: nothing of the page's rules is kept.)
  if (!T.want) forget();
  return slot;
}

/** Nothing of the page's rules is kept past the view (a stylesheet replaced since would be held
 *  for good): only the rules values are still set in, to put them back. */
function forget() {
  T.walk = null;
  comes.clear();
}

/** After a value set (or a change of the root element's own style: no name): the tokens whose
 *  value on the root element is no longer what was sent, and the one set, made again; the others, and the literal values and pairs, are the objects that
 *  went (putView sends only what is not). The rules are not walked. */
function relist(name) {
  const w = T.walk;
  probing();
  const cs = getComputedStyle(document.documentElement);
  let next = null;
  for (let i = 0; i < w.tokens.length; i++) {
    const t = w.tokens[i];
    if (t.name !== name && (t.local || short(cs.getPropertyValue(t.name)) === t.value)) continue;
    const now = tokenOf(t.name, w.found.get(t.name));
    if (now) (next ||= w.tokens.slice())[i] = now;
  }
  if (next) w.tokens = next;
}

// ── what a host's script does with them ─────────────────────────────────────────────────────
// Code Mode's b42.tokens (command.js, which says what may be written). What a script sets is a
// value set as the view's are: in the same rule, in the same list of changes, put back there by
// the reviewer. Only the slot says it is a script's, so a script takes back its own alone.

/** The rules read now, for `fn`, the view up or not; kept after only where it is. */
function reading(fn) {
  T.want ? look() : read();
  try {
    return fn(T.walk);
  } finally {
    if (!T.want) forget();
  }
}

/** The variables as the view has them. */
export const readTokens = () => reading((w) => ({ tokens: w.tokens, unread: w.unread, partial: w.partial }));

/** Whether the reviewer has set a value of this variable's (in any rule). */
export const isReviewers = (name) => [...(T.edits.get(name)?.slots.values() || [])].some((s) => !s.code);
export const reviewersCount = () => [...T.edits.keys()].filter(isReviewers).length;

/** One value a script set, in plain words: the rule, what is written there, what it comes to. */
function ownOf(name, ed, s) {
  const shown = valueAt(name); // (none of a component's own variable)
  return { name, value: s.value, was: s.orig ?? ed.base, ...(shown ? { shown } : {}), scope: s.scope || ":root", ...(ed.held || s.lost ? { held: true } : {}) };
}
/** Every value a script set and the reviewer has not changed. The page is not written to. */
export function ownValues() {
  const out = [];
  for (const [name, ed] of T.edits) for (const s of ed.slots.values()) if (s.code) out.push(ownOf(name, ed, s));
  return out;
}

/** Whether a variable these values use is made of `name`, by any rule: set to one of them, it
 *  would be made of itself, and the engine would have no value for either. */
function circular(w, name, value) {
  const to = [value], met = new Set();
  for (let i = 0; i < to.length; i++) {
    for (const m of to[i].matchAll(USES)) {
      if (m[1] === name) return true;
      if (met.has(m[1])) continue;
      met.add(m[1]);
      for (const d of w.found.get(m[1])?.decls || []) to.push(d.value);
      for (const s of T.edits.get(m[1])?.slots.values() || []) to.push(s.value);
    }
  }
  return false;
}

/** A script's value for a variable the page has, in the rule in effect. `check(token, kinds)`
 *  throws for a value it may not have, and says of which kinds the variable is: asked of the
 *  page's value, and kept (`kinds`) while a script's is in its place. */
export function setOwn(name, value, check) {
  return reading((w) => {
    const e = w.found.get(name), t = e && tokenOf(name, e);
    if (!t) throw new Error(`The page has no token ${name}`);
    if (isReviewers(name)) throw new Error(`The reviewer has changed ${name}: leave it as it is`);
    const ed = T.edits.get(name);
    const code = check(t, ed ? [...ed.slots.values()][0].code : null);
    if (circular(w, name, value)) throw new Error(`${name} would be made of itself`);
    const had = ed?.slots.get(e.on >= 0 ? e.on : ed.slots.has(ROOT) ? ROOT : 0)?.value || "";
    const slot = setValue(name, value, undefined, code);
    const now = T.edits.get(name);
    if (!slot || (!t.local && !valueAt(name))) {
      setValue(name, had, undefined, code);
      throw new Error(`${name} does not take that value here`);
    }
    const said = ownOf(name, now, slot);
    // (What the rule writes itself is no change.)
    if (exact(value, said.was)) {
      setValue(name, "", undefined, code);
      return { ...said, changed: false };
    }
    return { ...said, changed: true };
  });
}

/** A script's values put back, of one variable or all; the names. The reviewer's stay. */
export function resetOwn(name) {
  const names = [];
  for (const [n, ed] of T.edits) {
    if (name !== undefined && n !== name) continue;
    const size = ed.slots.size;
    for (const [k, s] of ed.slots) if (s.code) ed.slots.delete(k);
    if (ed.slots.size === size) continue;
    names.push(n);
    if (!ed.slots.size) T.edits.delete(n);
  }
  if (!names.length) return names;
  // (With any left, the look takes all out of the page and writes those again.)
  if (!T.edits.size) write();
  look(true);
  restyled();
  quiet();
  return names;
}

function act(a) {
  switch (a?.type) {
    case "view":
      T.want = true;
      watch();
      return look(true);
    case "refresh":
      return look(true);
    case "stop":
      if (!T.want) return;
      T.want = false;
      watch();
      forget();
      return putView("tokens", null);
    case "set":
      return setValue(a.name, a.value, a.scope);
    case "reset":
      T.edits.clear();
      write();
      restyled();
      look(true);
      watch();
      return quiet();
  }
}
onAct("tokens", act);
// As the facts: a host whose view is up hears that nothing is read yet (null), and asks.
onHosted("tokens", () => {
  if (!hosted("tokens")) {
    T.want = false;
    watch();
    forget();
  } else if (!T.want) putView("tokens", null);
});
