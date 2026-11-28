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
import { root } from "../mount.js";
import { TOKEN_NAME } from "../canvas/suggest-model.js";
import { colourOf, sizeOf, tokensOf } from "../canvas/tokens.js";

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
/** Elements with a shadow root whose stylesheets are read (one of a tag), of this many looked at. */
const MAX_HOSTS = 300;
const MAX_ELEMENTS = 20000;
/** Elements whose style attribute is read for the variables it uses. */
const MAX_INLINE = 3000;
const MAX_PAIRS = 200;
/** The slot of a value set where no rule is named: the root element's own rule. */
const ROOT = "root";

const T = {
  want: false,
  sheet: null, // the layer's stylesheet of values set where no rule is named
  /** name → { base, slots, forced?, held? }: `slots` is a place in the variable's listed rules
   *  (or ROOT) → { value, scope, style, orig, nth, failed? }: the rule's own declarations, what
   *  was written there, and which of the rules of that scope it is; `base` what the root element
   *  had before any; `forced` the value put on the root element itself, where `:root` did not hold. */
  edits: new Map(),
  /** A style declaration (a rule's, the root element's, the body's) → name → { had, pri, ours,
   *  said, ok }: what was there before the layer wrote it, and what it reads as since. */
  written: new Map(),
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

/** `value` as [l, c, h, alpha], null when the engine reads no colour in it.
 *  @returns {import("../../protocol-tokens").Lch | null} */
function lchOf(value) {
  let c = lchs.get(value);
  if (c !== undefined) return c;
  c = null;
  if (!/^(inherit|initial|unset|revert|revert-layer|currentcolor)$/i.test(value)) {
    // (Put back to a colour no value comes to by chance before each: one the engine does not
    // take leaves that, never the colour of the value before.)
    probe.style.color = NO_COLOUR;
    probe.style.color = `oklch(from ${value} l c h)`;
    if (probe.style.color !== NO_COLOUR) {
      const m = /^oklch\(\s*(\S+)\s+(\S+)\s+(\S+?)(?:\s*\/\s*(\S+?))?\s*\)$/.exec(getComputedStyle(probe).color);
      if (m) {
        const lch = [part(m[1], 1), part(m[2], 0.4), part(m[3], 360), m[4] === undefined ? 1 : part(m[4], 1)];
        if (lch[1] < 2e-4) lch[1] = 0;
        if (lch.every(Number.isFinite)) c = /** @type {any} */ (lch);
      }
    }
  }
  if (lchs.size >= MAX_LCH) lchs.delete(lchs.keys().next().value);
  lchs.set(value, c);
  return c;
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
  const loose = new Map(); // kind and value → { kind, key, rules, said, where }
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
  const held = new Map(); // a condition → whether it holds now
  const holds = (kind, cond) => {
    let ok = held.get(kind + cond);
    if (ok === undefined) {
      try {
        ok = kind === "m" ? matchMedia(cond).matches : CSS.supports(cond);
      } catch {
        ok = false;
      }
      held.set(kind + cond, ok);
    }
    return ok;
  };
  /** What a rule's own rules are inside: `text` as it is shown, `live` while all the conditions
   *  hold (the at-rules', the stylesheet's own, an import's). */
  const within = (r, c) => {
    const cond = short(r.conditionText || "");
    if (r.type === CSSRule.MEDIA_RULE) return { ...c, text: `${c.text}@media ${cond} `, live: c.live && holds("m", cond) };
    if (r.type === CSSRule.SUPPORTS_RULE) return { ...c, text: `${c.text}@supports ${cond} `, live: c.live && holds("s", cond) };
    // (The root element is in no container, and is never what is starting.)
    if (isA(r, "CSSContainerRule")) return { ...c, text: `${c.text}@container ${cond} `, live: false };
    if (isA(r, "CSSStartingStyleRule")) return { ...c, text: `${c.text}@starting-style `, live: false };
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
    if (media && media !== "all") c = { ...c, text: `${c.text}@media ${media} `, live: c.live && holds("m", media) };
    return s.disabled ? { ...c, live: false } : c;
  };
  /** …and an import's: the layer it puts its rules in, what it asks the engine to support. */
  const importIn = (r, c) => {
    c = sheetIn(r.styleSheet, c, r.media);
    if (typeof r.layerName === "string") c = { ...c, text: `${c.text}@layer ${r.layerName ? `${r.layerName} ` : ""}`, layered: true };
    if (r.supportsText) c = { ...c, text: `${c.text}@supports (${short(r.supportsText)}) `, live: c.live && holds("s", `(${r.supportsText})`) };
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
      const once = new Set(); // a value counts once a rule, on however many sides it is
      for (let i = 0; i < style.length; i++) {
        const name = style[i];
        const kind = LOOSE.get(name);
        if (kind) {
          const value = short(style.getPropertyValue(name));
          if (!value || value.includes("var(")) continue;
          const key = looseKey(kind, value);
          if (!key || once.has(`${kind} ${key}`)) continue;
          once.add(`${kind} ${key}`);
          let l = loose.get(`${kind} ${key}`);
          if (!l) loose.set(`${kind} ${key}`, (l = { kind, key, rules: 0, said: new Map(), where: [] }));
          l.rules++;
          l.said.set(value, (l.said.get(value) || 0) + 1);
          if (l.where.length < 3) l.where.push((c.text + sel).slice(0, 80));
          continue;
        }
        if (!listable(name)) continue;
        const value = short(style.getPropertyValue(name));
        if (!value || value.length > MAX_VALUE) continue;
        if (to === undefined) {
          // (A shadow root's rules are never for the root element.)
          to = c.shadow ? null : reach(sel, c);
          live = c.live && to !== null && matches(to);
        }
        const important = style.getPropertyPriority(name) === "important";
        // (A first guess at which wins of two that hold: an important one, in a layer before
        // outside one; else one outside a layer; of two alike, the later. Specificity and the
        // layers' order are not weighed here: see mark, and reseat.)
        const rank = important ? (c.layered ? 3 : 2) : c.layered ? 0 : 1;
        // (`sel`: what finds the rule's elements, in the document or its shadow root; none inside a scope.)
        const d = { scope: (c.text + sel).slice(0, 160), value, style, sel: c.scoped ? "" : sel, root: c.root, match: to, cond: c.live, important, rank, live };
        const e = entry(name);
        if (e.decls.length < MAX_KEEP) e.decls.push(d);
        else if (live) e.decls[MAX_KEEP - 1] = d; // (one that may be in effect is kept, whatever is not)
      }
    }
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
  const top = { text: "", live: true, layered: false, start: "", scoped: false, shadow: "", root: null };
  sheets([...document.styleSheets, ...(document.adoptedStyleSheets || [])], top);

  // Open shadow roots: one host of a tag (a component's stylesheet is the same in each).
  const all = document.querySelectorAll("*");
  const tags = new Set();
  for (let i = 0; i < all.length && i < MAX_ELEMENTS && tags.size < MAX_HOSTS; i++) {
    const sr = all[i].shadowRoot, tag = all[i].localName;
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
      const d = { scope: isRoot ? "<html style>" : "<body style>", value, style: own, sel: "", root: null, inline: el, match: null, cond: true, important, rank: important ? 4 : 1.5, live: isRoot };
      const e = entry(name);
      if (e.decls.length < MAX_KEEP) e.decls.push(d);
      else e.decls[MAX_KEEP - 1] = d;
    }
  }
  // …and the variables elements' own styles use.
  const styled = document.querySelectorAll('[style*="var("]');
  for (let i = 0; i < styled.length && i < MAX_INLINE; i++) {
    const names = new Set();
    for (const m of (styled[i].getAttribute("style") || "").matchAll(USES)) names.add(m[1]);
    for (const name of names) if (listable(name)) entry(name).uses++;
  }

  // The rules listed for each, and which of them is in effect on the root element.
  const cs = getComputedStyle(rootEl);
  for (const [name, e] of found) {
    e.listed = e.decls.slice(0, MAX_WHERE);
    e.on = enlist(e, mark(name, e, cs, null), null);
  }
  return { found, loose, pairs, unread, tokens: [], partial: false, looseOut: [], pairsOut: [] };
}

/** The value set for a declaration, if one is. */
function setOf(ed, d) {
  if (ed) for (const [k, s] of ed.slots) if (k !== ROOT && s.style === d.style) return s;
  return null;
}

/** Which of a variable's declarations is in effect on the root element: of those that hold
 *  there, the one that writes what the root element has (where the value written is no `var()`,
 *  and two or more hold); else the highest by rank, the later of two alike. Null: none holds. */
function mark(name, e, cs, ed) {
  let on = null, n = 0;
  for (const d of e.decls) {
    if (!d.live) continue;
    n++;
    if (!on || d.rank >= on.rank) on = d;
  }
  if (n < 2) return on;
  const now = short(cs.getPropertyValue(name));
  const said = (d) => setOf(ed, d)?.value ?? d.value;
  if (!now || same(said(on), now)) return on;
  let best = null;
  for (const d of e.decls) {
    if (!d.live || said(d).includes("var(") || !same(said(d), now)) continue;
    if (!best || d.rank >= best.rank) best = d;
  }
  return best || on;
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

/** The elements a declaration's rule is for (a few of them): to ask what they show. */
function elsFor(d, max) {
  if (d.inline) return [d.inline];
  if (!d.sel) return [];
  try {
    if (d.root) return /^:host\b/.test(d.sel) ? [d.root.host] : [...d.root.querySelectorAll(d.sel)].slice(0, max);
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
  names.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }));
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
  if (T.want && w) putView("tokens", { tokens: w.tokens, loose: w.looseOut, pairs: w.pairsOut, unread: w.unread, partial: w.partial });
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
  for (const [name, ed] of T.edits) {
    const e = w.found.get(name);
    const slots = new Map(), taken = new Set();
    for (const [k, s] of ed.slots) {
      if (k === ROOT) {
        if (!(e && e.on >= 0 && same(e.listed[e.on].value, s.value))) slots.set(k, s);
        continue;
      }
      if (!e) continue;
      let d = e.decls.find((x) => x.style === s.style);
      if (!d) {
        const of = e.decls.filter((x) => x.scope === s.scope && !taken.has(x));
        const alike = of.filter((x) => same(x.value, s.orig));
        d = alike.length === 1 ? alike[0] : alike.includes(of[s.nth]) || !alike.length ? of[s.nth] : alike[0];
      }
      if (!d || taken.has(d) || same(d.value, s.value)) continue;
      const i = enlist(e, d, { slots });
      if (i < 0 || slots.has(i)) continue;
      taken.add(d);
      slots.set(i, { value: s.value, ...slotOf(e, d) });
    }
    ed.slots = slots;
    if (!slots.size) T.edits.delete(name);
  }
  write();
  for (const name of T.edits.keys()) settle(name);
  list(w);
}

/** What a value set keeps of its rule: to find it again. */
const slotOf = (e, d) => ({ scope: d.scope, style: d.style, orig: d.value, nth: e.decls.filter((x) => x.scope === d.scope).indexOf(d) });

function look() {
  if (!T.want) return;
  read();
  put();
  quiet();
}

// ── a page that changes under the view ──────────────────────────────────────────────────────
// A theme switched while the view is up (the root element's class, a data attribute, its colour
// scheme; the system's scheme): which declaration is in effect and what the colours come to are
// told again, without the rules being walked. The system's scheme changes what media queries
// hold: that is a look.
let seen = null, dark = null, due = 0;
const stale = () => {
  if (!T.want || due) return;
  due = setTimeout(() => {
    due = 0;
    if (!T.want || !T.walk) return;
    remark();
    put();
    quiet();
  }, 100);
};
const schemed = () => T.want && look();
/** The layer's own writes to the root element's style are not the page's changes. */
const quiet = () => void seen?.takeRecords();
function watch(on) {
  if (!on) {
    seen?.disconnect();
    seen = null;
    dark?.removeEventListener("change", schemed);
    dark = null;
    clearTimeout(due);
    due = 0;
    return;
  }
  if (seen) return;
  seen = new MutationObserver(stale);
  seen.observe(document.documentElement, { attributes: true });
  if (document.body) seen.observe(document.body, { attributes: true });
  dark = matchMedia("(prefers-color-scheme: dark)");
  dark.addEventListener("change", schemed);
}

/** Which declarations hold for the root element as it now is, and which is in effect; the
 *  tokens made again (the ones that come out the same are the objects that went). */
function remark() {
  const w = T.walk, rootEl = document.documentElement;
  const cs = getComputedStyle(rootEl);
  const matched = new Map();
  for (const [name, e] of w.found) {
    for (const d of e.decls) {
      if (d.match == null) continue;
      let ok = matched.get(d.match);
      if (ok === undefined) {
        ok = false;
        try {
          ok = rootEl.matches(d.match);
        } catch {}
        matched.set(d.match, ok);
      }
      d.live = d.cond && ok;
    }
    const ed = T.edits.get(name);
    const on = mark(name, e, cs, ed);
    e.on = -1;
    e.on = enlist(e, on, ed);
  }
  for (const name of T.edits.keys()) settle(name);
  const was = new Map(w.tokens.map((t) => [t.name, t]));
  const loose = w.looseOut, pairs = w.pairsOut;
  list(w);
  w.tokens = w.tokens.map((t) => {
    const old = was.get(t.name);
    return old && JSON.stringify(old) === JSON.stringify(t) ? old : t;
  });
  if (JSON.stringify(loose) === JSON.stringify(w.looseOut)) w.looseOut = loose;
  if (JSON.stringify(pairs) === JSON.stringify(w.pairsOut)) w.pairsOut = pairs;
}

/** The literal values worth saying: those a variable already says, and those written often
 *  enough to want one (a size only where the page has a scale of its kind). */
function looseOf(loose, tokens) {
  const colours = new Map(), sizes = { space: new Map(), radius: new Map(), text: new Map() };
  const uses = new Map();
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
    // (Written by the page since: that is what was there.)
    if (k && cur !== k.ours) k = null;
    if (k && k.said === value && curPri === pri) return k.ok;
    if (!k) {
      if (!m) T.written.set(style, (m = new Map()));
      m.set(name, (k = { had: cur, pri: curPri, ours: cur, said: "", ok: false }));
    }
    k.said = value;
    style.setProperty(name, value, pri);
    // (As the engine now reads it, which is not always as it was said: what is looked for when
    // it is taken back.)
    k.ours = style.getPropertyValue(name);
    k.ok = !!k.ours && (same(k.ours, value) || k.ours !== cur) && style.getPropertyPriority(name) === pri;
  } catch {
    if (k) k.ok = false;
    return false;
  }
  return k.ok;
}

/** …and taken back: what was there, as important as it was. (Unless the page has written there
 *  since: then it is the page's.) */
function takeBack(style, name) {
  const m = T.written.get(style);
  const k = m?.get(name);
  if (!k) return;
  m.delete(name);
  if (!m.size) T.written.delete(style);
  try {
    if (style.getPropertyValue(name) !== k.ours) return;
    if (k.had) style.setProperty(name, k.had, k.pri);
    else style.removeProperty(name);
  } catch {}
}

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
      else if (e?.listed[k]) ask(s.style, name, [s.value, e.listed[k].important ? "important" : "", s]);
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
function follows(name, e, d, value) {
  if (!d.cond || value.includes("var(") || (e.registered && e.registered.syntax !== "*")) return true;
  const els = elsFor(d, MAX_ASKED);
  // (On the root element another declaration is in effect, and is marked: nothing is held.)
  if (!els.length || els.includes(document.documentElement)) return true;
  const want = comesTo(name, value);
  return els.some((el) => short(getComputedStyle(el).getPropertyValue(name)) === want);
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
    if (s.failed || !(k === e.on ? r || shows(name, e, ed, s.value) : follows(name, e, d, s.value))) held = true;
  }
  if (held) ed.held = true;
  else delete ed.held;
}

/** The value set for the declaration taken to be in effect does not show on the root element:
 *  another one is (a selector of more weight, a later layer). The others that hold are tried,
 *  the value written in each in turn: the one the root element follows is the one in effect.
 *  `move`: the value set goes to it (no rule was named). False where none takes. */
function reseat(name, e, ed, k, move) {
  const s = ed.slots.get(k);
  // (Which hold is asked again: the page may have switched its theme this moment.)
  for (const d of e.decls) {
    if (d.match == null) continue;
    try {
      d.live = d.cond && document.documentElement.matches(d.match);
    } catch {}
  }
  const tried = e.decls.filter((d) => d.live && d !== e.listed[k] && !setOf(ed, d)).sort((a, b) => b.rank - a.rank || e.decls.indexOf(b) - e.decls.indexOf(a)).slice(0, MAX_TRIED);
  if (move) {
    ed.slots.delete(k);
    write();
  }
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
    const i = enlist(e, d, move ? ed : { slots: new Map([...ed.slots, [k, s]]) });
    if (i < 0) break;
    e.on = i;
    if (move) {
      ed.slots.set(i, { value: s.value, ...slotOf(e, d) });
      write();
    }
    return true;
  }
  if (move) {
    ed.slots.set(k, s);
    write();
  }
  return false;
}

function setValue(name, value, scope) {
  if (typeof name !== "string" || !TOKEN_NAME.test(name) || typeof value !== "string") return;
  value = short(value).slice(0, MAX_VALUE);
  // (Nothing that would end the declaration, or the rule.)
  if (/[;{}]/.test(value)) return;
  if (!T.walk) read();
  // (A change of the page's not yet told: told first, so the rule in effect is the one now.)
  else if (due || seen?.takeRecords().length) {
    clearTimeout(due);
    due = 0;
    remark();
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
    ed.slots.set(k, k === ROOT ? { value, scope: "" } : { ...ed.slots.get(k), value, ...(ed.slots.has(k) ? {} : slotOf(e, e.listed[k])) });
  }
  write();
  // (Said to be in effect, and the root element does not follow: it was not. See reseat.)
  const k = slots[0];
  if (value && k !== ROOT && k === e.on && !ed.slots.get(k).failed && !ed.slots.has(ROOT) && !shows(name, e, ed, value)) reseat(name, e, ed, k, scope === undefined || scope === null);
  settle(name);
  restyled();
  relist(name);
  put();
  quiet();
}

/** After a value set: the tokens whose value on the root element is no longer what was sent, and
 *  the one set, made again; the others, and the literal values and pairs, are the objects that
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

function act(a) {
  switch (a?.type) {
    case "view":
      T.want = true;
      watch(true);
      return look();
    case "refresh":
      return look();
    case "stop":
      if (!T.want) return;
      T.want = false;
      watch(false);
      return putView("tokens", null);
    case "set":
      return setValue(a.name, a.value, a.scope);
    case "reset":
      T.edits.clear();
      write();
      restyled();
      look();
      return quiet();
  }
}
onAct("tokens", act);
// As the facts: a host whose view is up hears that nothing is read yet (null), and asks.
onHosted("tokens", () => {
  if (!hosted("tokens")) {
    T.want = false;
    watch(false);
  } else if (!T.want) putView("tokens", null);
});
