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
// A value the view sets is for one rule: the layer's own stylesheet, adopted after the page's,
// says the variable's declarations again, each in its own selector and at-rules, with the one
// that is set changed. Said again in the page's order, they win over the page's as the page's
// did over each other: another theme's rule keeps its value, in that theme too. A variable no
// rule is named for is set on `:root`, over everything. It is on the page until it is put back
// or the document goes.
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
/** Rules listed for one variable; and its declarations kept, to say again when one is set. */
const MAX_WHERE = 8;
const MAX_KEEP = 24;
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
  sheet: null, // the layer's stylesheet of set values
  /** name → { base, slots, forced?, held? }: `slots` is a place in the variable's listed rules
   *  (or ROOT) → { value, scope }; `base` what the root element had before any; `forced` the
   *  value put on the root element itself, where the rule did not hold. */
  edits: new Map(),
  /** name → { had, pri, ours }: the root element's own style, as it was before the layer wrote it. */
  inline: new Map(),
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
  const body = v.replace(/\s*\/\s*[\d.]+%?$/, "");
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

/** The selector that reaches, from the document, what `sel` is for where it is written: inside
 *  `@scope (.card)`, `:scope` is `.card`; in a shadow root's stylesheet, `:host` is the host's
 *  tag. "" for what the document cannot reach (anything else in a shadow root). */
function reach(sel, c) {
  if (c.shadow) {
    const m = /^:host(?:\((.+)\))?$/.exec(sel);
    return m ? (m[1] ? `${c.shadow}:is(${m[1]})` : c.shadow) : "";
  }
  if (!c.start) return sel;
  const start = `:is(${c.start})`;
  if (sel.includes(":scope")) return sel.replaceAll(":scope", start);
  return sel.includes("&") ? sel.replaceAll("&", start) : `${start} ${sel}`;
}

/** Every readable rule of the page, once: the variables its rules declare (each declaration with
 *  what says it again in the layer's stylesheet: selector, at-rules, priority), how many rules use
 *  each, the literal values, the pairs of colours. `unread`: stylesheets with no rules to read. */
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
  /** What a rule's own rules are inside: `text` as it is shown, `wraps` the at-rules to write
   *  around a rule to be inside the same, `live` while all of them hold for the root element. */
  const within = (r, c) => {
    const cond = short(r.conditionText || "");
    if (r.type === CSSRule.MEDIA_RULE) return { ...c, text: `${c.text}@media ${cond} `, wraps: [...c.wraps, `@media ${cond}`], live: c.live && holds("m", cond) };
    if (r.type === CSSRule.SUPPORTS_RULE) return { ...c, text: `${c.text}@supports ${cond} `, wraps: [...c.wraps, `@supports ${cond}`], live: c.live && holds("s", cond) };
    // (The root element is in no container, and is never what is starting.)
    if (isA(r, "CSSContainerRule")) return { ...c, text: `${c.text}@container ${cond} `, wraps: [...c.wraps, `@container ${cond}`], live: false };
    if (isA(r, "CSSStartingStyleRule")) return { ...c, text: `${c.text}@starting-style `, wraps: [...c.wraps, "@starting-style"], live: false };
    // (A layer with no name cannot be written into again: its rule is said outside any.)
    if (isA(r, "CSSLayerBlockRule")) return { ...c, text: `${c.text}@layer ${r.name ? `${r.name} ` : ""}`, wraps: r.name ? [...c.wraps, `@layer ${r.name}`] : c.wraps, layered: true };
    if (isA(r, "CSSScopeRule")) return { ...c, text: `${c.text}@scope ${r.start ? `(${short(r.start)}) ` : ""}`, start: r.start ? short(r.start) : c.start };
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
          to = reach(sel, c);
          live = false;
          try {
            live = c.live && !c.shadow && !!to && rootEl.matches(to);
          } catch {}
        }
        const important = style.getPropertyPriority(name) === "important";
        // (Which wins of two that hold: an important one, in a layer before outside one; else
        // one outside a layer; of two alike, the later. Specificity is not weighed.)
        const rank = important ? (c.layered ? 3 : 2) : c.layered ? 0 : 1;
        const d = { scope: (c.text + sel).slice(0, 160), value, sel: to, wraps: c.wraps, important, rank, live, plain: !c.text };
        const e = entry(name);
        if (e.decls.length < MAX_KEEP) e.decls.push(d);
        else if (live) e.decls[MAX_KEEP - 1] = d; // (the one in effect is kept, whatever is not)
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
          if (r.styleSheet) rules(r.styleSheet.cssRules, c);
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
        rules(s.cssRules, c);
      } catch {
        unread++; // another origin's: no rules to read
      }
    }
  };
  const top = { text: "", wraps: [], live: true, layered: false, start: "", shadow: "" };
  sheets([...document.styleSheets, ...(document.adoptedStyleSheets || [])], top);

  // Open shadow roots: one host of a tag (a component's stylesheet is the same in each).
  const all = document.querySelectorAll("*");
  const tags = new Set();
  for (let i = 0; i < all.length && i < MAX_ELEMENTS && tags.size < MAX_HOSTS; i++) {
    const sr = all[i].shadowRoot, tag = all[i].localName;
    if (!sr || tags.has(tag) || /^b42-/.test(tag)) continue;
    tags.add(tag);
    sheets([...sr.styleSheets, ...(sr.adoptedStyleSheets || [])], { ...top, text: `<${tag}> `, live: false, shadow: tag });
  }

  // The root element's own style: a declaration as any rule's, over them all. (One the layer
  // wrote there itself is read as what was there before.)
  const own = rootEl.style;
  for (let i = 0; i < own.length; i++) {
    const name = own[i];
    if (!listable(name)) continue;
    const k = T.inline.get(name);
    const ours = k && same(own.getPropertyValue(name), k.ours);
    const value = short(ours ? k.had : own.getPropertyValue(name));
    if (!value || value.length > MAX_VALUE) continue;
    const important = (ours ? k.pri : own.getPropertyPriority(name)) === "important";
    const d = { scope: "<html style>", value, sel: "", inline: true, wraps: [], important, rank: important ? 4 : 1.5, live: true, plain: false };
    const e = entry(name);
    if (e.decls.length < MAX_KEEP) e.decls.push(d);
    else e.decls[MAX_KEEP - 1] = d;
  }
  // …and the variables elements' own styles use.
  const styled = document.querySelectorAll('[style*="var("]');
  for (let i = 0; i < styled.length && i < MAX_INLINE; i++) {
    const names = new Set();
    for (const m of (styled[i].getAttribute("style") || "").matchAll(USES)) names.add(m[1]);
    for (const name of names) if (listable(name)) entry(name).uses++;
  }

  // The rules listed for each, and which of them is in effect on the root element.
  for (const e of found.values()) {
    let on = -1;
    e.decls.forEach((d, i) => {
      if (d.live && (on < 0 || d.rank >= e.decls[on].rank)) on = i;
    });
    e.listed = e.decls.slice(0, MAX_WHERE);
    // (The one in effect is listed, whatever is not: a value set with no rule named is for it.)
    if (on >= MAX_WHERE) {
      e.listed[MAX_WHERE - 1] = e.decls[on];
      on = MAX_WHERE - 1;
    }
    e.on = on;
  }
  return { found, loose, pairs, unread, tokens: [], partial: false, looseOut: [], pairsOut: [] };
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
    for (const d of e.decls) {
      if (!d.plain) continue;
      let el = null;
      try {
        el = document.querySelector(d.sel);
      } catch {}
      if (el && !el.closest("b42-review")) value = short(getComputedStyle(el).getPropertyValue(name));
      if (value) break;
    }
    value ||= e.decls[0]?.value || "";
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

/** The page's rules read again. The values set stay with their rules as the rules now are: one
 *  whose rule is gone goes, and so does one the rule now says itself (the agent wrote it into
 *  the code and the page took it: the page shows its code, not the layer's word over it). */
function read() {
  const w = (T.walk = walk());
  for (const [name, ed] of T.edits) {
    const e = w.found.get(name);
    const slots = new Map();
    for (const [k, s] of ed.slots) {
      if (k === ROOT) {
        if (!(e && e.on >= 0 && same(e.listed[e.on].value, s.value))) slots.set(k, s);
        continue;
      }
      const i = !e ? -1 : e.listed[k]?.scope === s.scope ? k : e.listed.findIndex((d) => d.scope === s.scope);
      if (i >= 0 && !slots.has(i) && !same(e.listed[i].value, s.value)) slots.set(i, s);
    }
    ed.slots = slots;
    if (!slots.size) T.edits.delete(name);
  }
  write();
  for (const name of T.edits.keys()) settle(name);
  list(w);
}

function look() {
  if (!T.want) return;
  read();
  put();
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
/** The layer's stylesheet, from the values set: for a variable with a rule's value set, all its
 *  declarations again, each where it was and as important as it was, that one with the value set;
 *  for one set with no rule named, `:root`, important. */
function write() {
  const rules = [];
  for (const [name, ed] of T.edits) {
    const e = T.walk?.found.get(name);
    if (e && [...ed.slots.keys()].some((k) => k !== ROOT)) {
      for (const d of e.decls) {
        if (!d.sel) continue; // (the root element's own style: inlines; a shadow root's inside: out of reach)
        const s = ed.slots.get(e.listed.indexOf(d));
        rules.push(`${d.wraps.map((w) => `${w}{`).join("")}${d.sel}{${name}:${s ? s.value : d.value}${d.important ? " !important" : ""}}${"}".repeat(d.wraps.length)}`);
      }
    }
    const s = ed.slots.get(ROOT);
    if (s) rules.push(`:root{${name}:${s.value} !important}`);
  }
  if (!rules.length) {
    if (T.sheet) adopt(T.sheet, false);
  } else {
    T.sheet ||= new CSSStyleSheet();
    // (One rule at a time: a selector the parser will not take loses its own rule, not the rest.)
    T.sheet.replaceSync("");
    for (const r of rules) {
      try {
        T.sheet.insertRule(r, T.sheet.cssRules.length);
      } catch {}
    }
    adopt(T.sheet, true);
  }
  inlines();
}

/** The root element's own style, where a value set is written there: one set for that style
 *  itself (`<html style>` is a rule as any), and one no rule of the layer's could make hold
 *  (`forced`). What was there is kept, and put back when the value is. */
function inlines() {
  const own = document.documentElement.style;
  const want = new Map();
  for (const [name, ed] of T.edits) {
    const e = T.walk?.found.get(name);
    const i = e ? e.listed.findIndex((d) => d.inline) : -1;
    const s = i >= 0 ? ed.slots.get(i) : undefined;
    if (ed.forced !== undefined) want.set(name, [ed.forced, "important"]);
    else if (s) want.set(name, [s.value, e.listed[i].important ? "important" : ""]);
  }
  for (const [name, k] of [...T.inline]) {
    if (want.has(name)) continue;
    T.inline.delete(name);
    // (Unless the page has written there since: then it is the page's.)
    if (!same(own.getPropertyValue(name), k.ours)) continue;
    if (k.had) own.setProperty(name, k.had, k.pri);
    else own.removeProperty(name);
  }
  for (const [name, [value, pri]] of want) {
    let k = T.inline.get(name);
    if (!k) T.inline.set(name, (k = { had: own.getPropertyValue(name), pri: own.getPropertyPriority(name), ours: "" }));
    if (same(own.getPropertyValue(name), value) && own.getPropertyPriority(name) === pri && k.ours) continue;
    own.setProperty(name, value, pri);
    k.ours = value;
  }
}

/** The properties that take what a registered variable's syntax takes: to ask whether a value
 *  is one. */
const TAKES = { "<color>": "color", "<length>": "margin-left", "<length-percentage>": "margin-left", "<angle>": "rotate", "<time>": "transition-delay", "<integer>": "z-index" };

/** Whether the root element now has the value set: what it computes for the variable is what
 *  the value comes to on an element of the layer's own that inherits the root's variables. */
function shows(name, e, ed, value) {
  const reg = e?.registered;
  const strict = reg && reg.syntax !== "*";
  // (A registered variable keeps what it had for a value that is not of its syntax.)
  if (strict && !value.includes("var(") && TAKES[reg.syntax] && !supports(TAKES[reg.syntax], value)) return false;
  const now = short(getComputedStyle(document.documentElement).getPropertyValue(name));
  probing();
  probe.style.setProperty(name, value);
  const want = short(getComputedStyle(probe).getPropertyValue(name));
  probe.style.removeProperty(name);
  if (now === want) return true;
  // (A registered one is computed, and by the root element's own measures, not the layer's: it
  // is enough that it moved.)
  return !!strict && now !== ed.base;
}

/** After a write: does the value set for the root element (for the declaration in effect on it,
 *  or for no rule) show there? Where the page's own declaration still wins (an important one in a
 *  layer of no name), it is put on the root element itself; `held` where that does not hold either. */
function settle(name) {
  const ed = T.edits.get(name);
  if (!ed) return;
  const e = T.walk?.found.get(name);
  const s = ed.slots.get(ROOT) ?? (e && e.on >= 0 ? ed.slots.get(e.on) : undefined);
  if (!s) {
    delete ed.held;
    if (ed.forced !== undefined) {
      delete ed.forced;
      inlines();
    }
    return;
  }
  if (ed.forced !== undefined && ed.forced !== s.value) {
    ed.forced = s.value;
    inlines();
  }
  let ok = shows(name, e, ed, s.value);
  if (!ok && ed.forced === undefined) {
    ed.forced = s.value;
    inlines();
    ok = shows(name, e, ed, s.value);
  }
  if (ok) delete ed.held;
  else ed.held = true;
}

function setValue(name, value, scope) {
  if (typeof name !== "string" || !TOKEN_NAME.test(name) || typeof value !== "string") return;
  value = short(value).slice(0, MAX_VALUE);
  // (Nothing that would end the declaration, or the rule.)
  if (/[;{}]/.test(value)) return;
  if (!T.walk) read();
  const w = T.walk;
  const e = w.found.get(name);
  let ed = T.edits.get(name);
  // Which rule: the one named, else the one in effect on the root element, else none (`:root`).
  let slots;
  if (scope === undefined || scope === null) slots = value ? [e && e.on >= 0 ? e.on : ROOT] : [ROOT, ...(e && e.on >= 0 ? [e.on] : [])];
  else {
    const d = Number.isInteger(scope) ? e?.listed[scope] : null;
    if (!d || (!d.sel && !d.inline)) return; // (not listed, or out of the document's reach)
    slots = [scope];
  }
  if (!value) {
    if (!ed) return;
    for (const k of slots) ed.slots.delete(k);
    if (!ed.slots.size) T.edits.delete(name);
  } else {
    if (!ed) T.edits.set(name, (ed = { base: short(getComputedStyle(document.documentElement).getPropertyValue(name)), slots: new Map() }));
    ed.slots.set(slots[0], { value, scope: slots[0] === ROOT ? "" : e.listed[slots[0]].scope });
  }
  write();
  settle(name);
  restyled();
  relist(name);
  put();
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
      return look();
    case "refresh":
      return look();
    case "stop":
      if (!T.want) return;
      T.want = false;
      return putView("tokens", null);
    case "set":
      return setValue(a.name, a.value, a.scope);
    case "reset":
      T.edits.clear();
      write();
      restyled();
      return look();
  }
}
onAct("tokens", act);
// As the facts: a host whose view is up hears that nothing is read yet (null), and asks.
onHosted("tokens", () => {
  if (!hosted("tokens")) T.want = false;
  else if (!T.want) putView("tokens", null);
});
