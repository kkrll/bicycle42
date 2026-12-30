// ── where the selection comes from ──────────────────────────────────────────────────────────
// The inspector's "open in the editor": the files the selection is written in, as hints only.
// Two things the page already knows are read, and nothing is fetched:
//  - what the framework says about the element (React's `_debugSource`, Vue's `__file`, read in
//    the page's own world by component.js): the component's own file, first in the list;
//  - the rules of the page's stylesheets that match the element, each placed by the stylesheet
//    it is in: a <link>'s or an @import's by its URL (no line: the text is not here, and
//    fetching it is not worth a hint), a dev server's inline <style> by the file it says it is
//    (Vite's `data-vite-dev-id`, Next's `data-href`) and the line of the rule in its text.
// What the framework says is passed in (page.js reads it; here nothing but the CSSOM is read).
// A sheet with no file of its own is skipped before its rules are read, which leaves out the
// overlay's own (constructed: no owner node), anything another origin serves, and CSS in JS.
// A line is a guess from the text: the rules of a stylesheet stand in the order its text has
// them, so the n-th top-level rule is the n-th block; a rule the browser would not take shifts
// what follows it, and a nested one is looked for inside its block by its selector. Wrong by a
// few lines beats nothing when the point is to land in the right file.

/** @typedef {{ label: string; file: string; line?: number; column?: number }} Source */

const MAX_SOURCES = 12; // what goes in the view
const MAX_MATCHED = 60; // matching rules looked at before the cascade's last ones are taken
const MAX_RULES = 3000; // rules read per look
const MAX_TEXT = 1e6; // a <style> longer than this is not counted through for lines
const MAX_LABEL = 60;

/** A list cut at its top-level `sep`s: not inside brackets, so a selector whose attribute value
 *  or arbitrary value holds a comma stays one. Motion mode cuts a selector list with it too. */
export const splitTop = (s, sep = ",") => {
  const out = [];
  let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(" || s[i] === "[") depth++;
    else if (s[i] === ")" || s[i] === "]") depth--;
    else if (s[i] === sep && !depth) {
      out.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(s.slice(start).trim());
  return out.filter(Boolean);
};

const cut = (s) => (s.length > MAX_LABEL ? `${s.slice(0, MAX_LABEL - 1)}…` : s);

/** A dev server's query and hash off a path, and `/@fs/` (Vite's way of serving a file outside
 *  the project) back to the path it stands for. */
function plain(raw) {
  let s = String(raw || "").split("#")[0].replace(/\?.*$/, "");
  if (s.startsWith("/@fs/")) s = s.slice(4);
  try {
    if (/%[0-9a-f]{2}/i.test(s)) s = decodeURIComponent(s);
  } catch {}
  return /[\n\r]/.test(s) || s.length > 300 ? "" : s;
}

/** A file from a URL: this origin's only, as a path under the project ("src/app.css"), since
 *  that is what a dev server serves it as. Another origin's is no file of ours. */
export function fileFromUrl(href) {
  let u;
  try {
    u = new URL(href, location.href);
  } catch {
    return "";
  }
  if (u.origin !== location.origin || !/^https?:$/.test(u.protocol)) return "";
  if (u.pathname.startsWith("/@fs/")) return plain(u.pathname);
  return plain(u.pathname).replace(/^\/+/, "");
}

/** A file from what a bundler wrote on a <style> (an absolute path, or one under the project). */
export const fileFromId = (id) => plain(id);

/** "src/Hero.tsx:42:7" (what component.js makes of React's `_debugSource` or Vue's `__file`)
 *  as a place. A Windows drive letter is not the line. */
export function parseAt(at) {
  const m = /^(.*?)(?::(\d+))?(?::(\d+))?$/.exec(String(at || "").trim());
  if (!m) return null;
  const file = /^https?:\/\//.test(m[1]) ? fileFromUrl(m[1]) : plain(m[1].replace(/^webpack:\/\/[^/]*\/(?:\.\/)?/, "").replace(/^file:\/\/(?=\/)/, ""));
  if (!file || file.length < 2) return null;
  /** @type {Source} */
  const out = { label: "", file };
  if (m[2]) out.line = Math.min(1e6, Number(m[2]));
  if (m[3]) out.column = Math.min(1e6, Number(m[3]));
  return out;
}

// ── a rule's line in a <style> ──────────────────────────────────────────────────────────────
/** What was counted through for a <style>'s text: where each top-level rule starts, and where
 *  each line does. Recounted when the stylesheet text changes. */
const COUNTED = new WeakMap();

/** The offsets at which the top-level rules of a stylesheet's text begin: the cut splitRules
 *  (apply.js) makes, as offsets, so the n-th is the n-th rule the browser read. Comments and
 *  strings are stepped over; a statement that ends in a semicolon (`@import`) is a rule too. */
export function ruleStarts(text) {
  const out = [];
  let depth = 0, start = -1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "*") {
      const j = text.indexOf("*/", i + 2);
      i = j < 0 ? text.length : j + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      for (i++; i < text.length && text[i] !== ch; i++) if (text[i] === "\\") i++;
      continue;
    }
    if (start < 0 && depth === 0 && !/\s/.test(ch)) start = i;
    if (ch === "{") depth++;
    else if (ch === "}") {
      if (--depth <= 0) {
        depth = 0;
        if (start >= 0) out.push(start);
        start = -1;
      }
    } else if (ch === ";" && depth === 0 && start >= 0) {
      out.push(start);
      start = -1;
    }
  }
  if (start >= 0) out.push(start);
  return out;
}

function counted(node, text) {
  const was = COUNTED.get(node);
  if (was && was.text === text) return was;
  const lines = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines.push(i + 1);
  const now = { text, starts: ruleStarts(text), lines };
  COUNTED.set(node, now);
  return now;
}

/** The line and column an offset is on (both from 1). */
function placeOf(lines, at) {
  let lo = 0, hi = lines.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lines[mid] <= at) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: at - lines[lo] + 1 };
}

/** Where a selector stands in a block's text as the head of a rule (before its `{` or the next
 *  selector of its list), and not as part of a longer word. -1 for nowhere. A nested rule as the
 *  browser writes it may start with `&`, which the text need not. */
function findSel(block, sel) {
  for (const one of sel.startsWith("&") ? [sel, sel.slice(1).trim()] : [sel]) {
    if (!one) continue;
    const re = new RegExp(`(^|[^\\w-])(${one.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})\\s*[{,]`);
    const m = re.exec(block);
    if (m) return m.index + m[1].length;
  }
  return -1;
}

/** Where a rule is in its <style>'s text: the top-level block it is the `top`-th of, and inside
 *  that block the nested rule's own selector when it is one. Null when the text says otherwise
 *  (a rule the browser dropped, a selector written another way). */
export function ruleAt(node, text, top, sel) {
  if (!text || text.length > MAX_TEXT || top < 0) return null;
  const { starts, lines } = counted(node, text);
  if (top >= starts.length) return null;
  let at = starts[top];
  if (sel) {
    const end = top + 1 < starts.length ? starts[top + 1] : text.length;
    // A nested rule (one written in another, or one inside a media query): its own selector
    // where the block has it, else the block's own line. Looked for as a selector and not as
    // text, so the `p` of `p { … }` is not the one in `#plans`.
    const head = splitTop(sel)[0] || "";
    const found = head ? findSel(text.slice(at, end), head) : -1;
    if (found >= 0) at += found;
  }
  return placeOf(lines, at);
}

// ── the rules that match ────────────────────────────────────────────────────────────────────
/** A nested rule's selector written out, as motion/states.js writes it: `&` is its parent, and
 *  a selector without one is inside it. */
const nest = (sel, parent) =>
  splitTop(sel).map((s) => (s.includes("&") ? s.replace(/&/g, `:is(${parent})`) : `:is(${parent}) ${s}`)).join(", ");

const AT_SKIP = /Keyframe|FontFace|Property|CounterStyle|FontPalette|ViewTransition|Page|Margin/;

/** Whether a rule's selector matches the element now. The whole list is asked first (the browser
 *  reads a list itself, and that is most of the work this does); one selector in it the browser
 *  will not read refuses the list, and then they are asked one by one. A pseudo-element's rule,
 *  and a selector this browser does not know, match nothing. */
function hits(el, sel) {
  try {
    return el.matches(sel);
  } catch {}
  for (const one of splitTop(sel)) {
    try {
      if (el.matches(one)) return true;
    } catch {}
  }
  return false;
}

/** Every rule of the page's stylesheets that matches `el` now, each placed in its file. In the
 *  page's order, so the cascade's last are the list's last. */
function cssSources(el) {
  /** @type {Source[]} */
  const out = [];
  let seen = 0;
  const sheets = new Set(); // (a sheet an @import brought in, once: an import may go in a circle)
  // What each media query of the page says now, by its text: a page repeats the same few queries
  // in hundreds of blocks, and asking the window for one is a parse each time (`matchMedia`
  // builds a new MediaQueryList per call). Read once per look, as the walk's own answer is: a
  // resize is another look.
  const media = new Map();
  const asks = (text) => {
    let m = media.get(text);
    if (m === undefined) media.set(text, (m = matchMedia(text).matches));
    return m;
  };
  const add = (node, text, top, label, nested, file) => {
    out.push({ label: cut(label), file, ...(ruleAt(node, text, top, nested) || {}) });
  };
  const walk = (list, node, text, parent, top, file) => {
    for (let i = 0; i < list.length; i++) {
      if (seen >= MAX_RULES || out.length >= MAX_MATCHED) return;
      const r = list[i];
      seen++;
      const at = top < 0 ? i : top; // the top-level rule it is in: where the text is counted from
      if (AT_SKIP.test(r.constructor.name)) continue;
      if (typeof r.selectorText === "string" && r.style) {
        const sel = parent ? nest(r.selectorText, parent) : r.selectorText;
        // A rule inside anything (a media query, another rule) is looked for by its own selector
        // in the block; a top-level one is the block.
        if (hits(el, sel)) add(node, text, at, r.selectorText, top < 0 ? "" : r.selectorText, file);
        if (r.cssRules?.length) walk(r.cssRules, node, text, sel, at, file);
      } else if (r.cssRules) {
        if (r.media?.mediaText && !asks(r.media.mediaText)) continue;
        walk(r.cssRules, node, text, parent, at, file);
      } else if (r.styleSheet) {
        // An @import's own sheet is not one of the document's: its rules are read here, in the
        // file its URL names (and no text, so no line). Its conditions are read as a block's.
        const mq = r.media?.mediaText;
        if (mq && !asks(mq)) continue;
        if (r.supportsText && !CSS.supports(r.supportsText)) continue;
        const sheet = /** @type {CSSStyleSheet} */ (r.styleSheet), into = fileFromUrl(sheet.href);
        if (!into || sheets.has(sheet)) continue;
        sheets.add(sheet);
        try {
          walk(sheet.cssRules, node, "", "", -1, into);
        } catch {} // another origin's: no rules to read
      } else if (r.style && parent && hits(el, parent)) {
        // Declarations written after a rule nested in another: the rule they are in is theirs.
        add(node, text, at, parent, "", file);
      }
    }
  };
  for (const sheet of document.styleSheets) {
    if (seen >= MAX_RULES || out.length >= MAX_MATCHED) break;
    const node = /** @type {any} */ (sheet.ownerNode);
    if (!node || sheet.disabled || node.closest?.("b42-review")) continue; // constructed (the overlay's own previews), switched off, or ours
    const file = sheet.href
      ? fileFromUrl(sheet.href)
      : fileFromId(node.getAttribute?.("data-vite-dev-id") || node.getAttribute?.("data-href") || "");
    if (!file) continue; // nothing to point at: another origin's, or a <style> no one signed
    const text = sheet.href ? "" : String(node.textContent || "");
    const from = out.length;
    sheets.add(sheet);
    try {
      walk(sheet.cssRules, node, text, "", -1, file);
    } catch {
      out.length = from; // another origin's: no rules to read
      continue;
    }
  }
  return out;
}

/** The files the selection is written in: its component first, then the rules of the page's
 *  stylesheets that match it, the cascade's last ones when there are more than fit. Hints: a
 *  file that is not there, or a line a build moved, is the editor's to find out.
 *  @param {Element | null} el @param {{ name?: string; source?: string } | null} [c] what the
 *  page's framework calls it (page.js's component()), when it says anything. */
export function sourcesOf(el, c) {
  /** @type {Source[]} */
  const out = [];
  if (!el || el.nodeType !== 1) return out;
  // Vue Inspector and Astro dev builds can put the authored location directly on the node.
  const marker = el.getAttribute("data-v-inspector") || el.getAttribute("data-astro-source-file");
  if (marker) {
    const at = parseAt(marker);
    if (at) out.push({ ...at, label: c?.name || el.localName });
  }
  if (c?.source) {
    const at = parseAt(c.source);
    if (at && !out.some((s) => s.file === at.file && s.line === at.line)) out.push({ ...at, label: cut(c.name || "Component") });
  }
  let rules = [];
  try {
    rules = cssSources(el);
  } catch {}
  // Prefer later matching rules over early resets, keeping one entry per location.
  const seen = new Set(out.map((s) => `${s.file}:${s.line ?? ""}`));
  for (const r of rules.reverse()) {
    const key = `${r.file}:${r.line ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
    if (out.length === MAX_SOURCES) break;
  }
  return out;
}
