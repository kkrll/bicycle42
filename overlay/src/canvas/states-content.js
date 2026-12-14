// ── states: what a copy says (the text stress presets) ──────────────────────────────────────
// The states stage (states.js) can show copies of the element with other words in them: short,
// long, doubled, blank, right to left, or the user's own per field. This module says which words
// can change (contentPlan) and puts the new words in a copy (applyContent).
//  - Plan once, on the element itself, laid out: contentPlan reads the page's computed style when
//    it can (display, visibility, screen-reader-only clipping, icon fonts), so what the page hides
//    by CSS is left out as well as what the markup hides. A copy is not laid out yet, so the plan
//    is never made from a copy: it is made from the element and applied to each copy by path.
//  - Every eligible slot changes, not only the longest: a card's title, body and button each get
//    the preset. A slot is a visible text node, a field's value, or a field's placeholder.
//  - Only ever a copy: applyContent changes the clone it is given, in place, and nothing else. The
//    structure stays: a text node's data, a field's value or its placeholder attribute is set;
//    no node is added or taken out (a blank text node stays, empty), so a copy's nodes still match
//    the element's by their place (sameIn, sourceOf in states.js), and an icon stays where it was.
//  - Not words, so left alone: script/style/template/svg/math, a select and its options, a password
//    or number field, code/kbd/samp/var/pre/time, translate="no", a closed <details>' body, an icon
//    font's ligature, and text with under two letters once numbers, prices, dates, units, e-mail
//    addresses, links and emoji are set aside. Numbers inside words that do change are kept, in
//    their place ("3 items selected" → short "3 items").
//  - RTL sets dir and lang on the copy so the page's [dir=rtl] / :lang(ar) rules apply.

/** @typedef {"short" | "long" | "double" | "blank" | "rtl" | "custom"} Preset */
/**
 * One place in the element whose words a preset changes.
 * @typedef {{
 *   key: string,      // stable: kind, path and original words; what `custom` is keyed by
 *   orig: string,     // the words, spaces squashed
 *   path: number[],   // indices into childNodes from the root ([] is the root itself)
 *   kind: "text" | "value" | "placeholder",
 *   raw: string,      // exactly what was there (a text node's data with its spaces), to put back
 * }} Slot
 */

export const PRESETS = /** @type {const} */ (["short", "long", "double", "blank", "rtl", "custom"]);

const LABELS = { original: "Original", short: "Short", long: "Long", double: "Double", blank: "Blank", rtl: "RTL", custom: "Custom" };
/** A short English label for a preset, for the stage's chip and its menu. */
export const contentLabel = (preset) => (Object.hasOwn(LABELS, preset) ? LABELS[preset] : LABELS.original);

// ── what is not words ─────────────────────────────────────────────────────────────────────
const SKIP = new Set(["SCRIPT", "STYLE", "TEMPLATE", "NOSCRIPT", "SELECT", "DATALIST", "OPTION", "OPTGROUP", "SVG", "MATH", "IFRAME", "OBJECT", "EMBED", "CANVAS", "VIDEO", "AUDIO", "PICTURE", "IMG", "HEAD", "META", "LINK"]);
/** Shown, but not copy a translator or a writer would change: code, keys, machine dates. */
const AS_IS = new Set(["CODE", "KBD", "SAMP", "VAR", "PRE", "TIME"]);
const SR_ONLY = /(?:^|\s)(?:sr-only|visually-hidden|visuallyhidden|screen-reader-text|screenreader-only|screen-reader-only|a11y-hidden|assistive-text|u-hidden-visually)(?:\s|$)/;
const NO_TRANSLATE = /(?:^|\s)notranslate(?:\s|$)/;
const ICON_CLASS = /(?:^|\s)(?:material-icons[\w-]*|material-symbols[\w-]*|icons?|[\w-]+-icons?|icons?-[\w-]+|fa[srlbdt]?|fa-[\w-]+|bi|bi-[\w-]+|glyphicons?[\w-]*|codicon[\w-]*|ti|ti-[\w-]+|ph|ph-[\w-]+|lucide[\w-]*|iconify[\w-]*)(?:\s|$)/i;
const ICON_FONT = /material (?:icons|symbols)|font ?awesome|glyphicons|icomoon|codicon|remixicon|bootstrap-icons|ionicons|lucide|tabler|phosphor|feather|fontello|dashicons|octicons/i;
/** An icon font's ligature: arrow_forward, chevron_right. */
const LIGATURE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;
const TEXT_INPUT = new Set(["", "text", "search", "email", "url", "tel"]);
const LABEL_INPUT = new Set(["button", "submit", "reset"]);

// ── tokens: words change, data stays ──────────────────────────────────────────────────────
const UNITS = new Set("% ‰ ° °c °f k m b bn kb mb gb tb pb kib mib gib b/s kb/s mb/s mbps gbps kbps fps hz khz mhz ghz mg g kg t lb lbs oz ml l cl dl gal mm cm km mi ft yd px pt em rem vh vw dpi ppi ms s sec secs min mins h hr hrs d mo mos y yr yrs w wk wks am pm a.m. p.m. mph kph km/h kmh kcal cal kw kwh w v ma mah usd eur gbp jpy chf cad aud cny inr rub uah btc eth".split(" "));
const MONTHS_DAYS = new Set("jan feb mar apr may jun jul aug sep sept oct nov dec january february march april june july august september october november december mon tue tues wed thu thur thurs fri sat sun monday tuesday wednesday thursday friday saturday sunday".split(" "));
const EMAILISH = /^\S+@\S+\.\S+$/;
const URLISH = /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+$|^[\w-]+(?:\.[\w-]+)+\/\S*$/i;
const LETTER = /\p{L}/gu;
const letters = (s) => (s.match(LETTER) || []).length;
/** The letters of a token, punctuation round it left out: "(Save)," → "Save". */
const core = (t) => t.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

/**
 * The words of a text, each marked: a word a preset may change, or data it keeps as it is
 * (a number, a price, a date's parts, a unit after a number, an address, an emoji, a dash).
 * @param {string} s squashed text
 * @returns {{ t: string, word: boolean }[]}
 */
function tokens(s) {
  const list = s ? s.split(" ").map((t) => ({ t, word: true })) : [];
  const numeric = (t) => /\p{N}/u.test(t);
  for (const x of list) {
    if (numeric(x.t) || EMAILISH.test(x.t) || URLISH.test(x.t) || !letters(x.t)) x.word = false;
  }
  // A unit, a currency code or a month next to a number is part of that number.
  for (let i = 0; i < list.length; i++) {
    const x = list[i];
    if (!x.word) continue;
    const c = core(x.t).toLowerCase();
    const near = (j) => j >= 0 && j < list.length && numeric(list[j].t);
    if ((UNITS.has(c) || UNITS.has(x.t.toLowerCase())) && near(i - 1)) x.word = false;
    else if (/^[A-Z]{3}$/.test(core(x.t)) && UNITS.has(c) && near(i + 1)) x.word = false;
    else if (MONTHS_DAYS.has(c) && (near(i - 1) || near(i + 1))) x.word = false;
  }
  return list;
}
/** Words enough to be worth changing: two letters or more in tokens that are words. */
const wordy = (s) => tokens(s).reduce((n, x) => n + (x.word ? letters(x.t) : 0), 0) >= 2;

const tag = (el) => String(el.tagName || el.nodeName || "").toUpperCase();
const squash = (s) => String(s).replace(/\s+/g, " ").trim();
const attr = (el, n) => (el.getAttribute ? el.getAttribute(n) : null);

/** The page's computed style, when the root is laid out in a window; null in a test's fake DOM. */
function styler(root) {
  const v = root.ownerDocument && root.ownerDocument.defaultView;
  return v && typeof v.getComputedStyle === "function" ? (el) => v.getComputedStyle(el) : null;
}
const px = (v) => (v == null || v === "" || v === "auto" ? Infinity : parseFloat(v));
/** Clipped to nothing for sighted people, for screen readers only (Bootstrap's .sr-only and kin). */
function srOnlyCss(cs) {
  if (cs.position !== "absolute" && cs.position !== "fixed") return false;
  const clip = String(cs.clip || ""), clipPath = String(cs.clipPath || "");
  if (/rect\(\s*0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?[\s,]+0(?:px)?\s*\)/.test(clip)) return true;
  if (/inset\(\s*50%/.test(clipPath)) return true;
  return px(cs.width) <= 1 && px(cs.height) <= 1;
}

/** Hidden by its markup: the same on the element and on any copy of it. */
function hiddenByMarkup(el) {
  const t = tag(el);
  if (SKIP.has(t) || AS_IS.has(t) || String(el.namespaceURI || "").endsWith("/svg")) return true;
  if (el.hasAttribute("hidden") || el.hasAttribute("inert") || attr(el, "aria-hidden") === "true") return true;
  if (t === "INPUT" && (attr(el, "type") || "").toLowerCase() === "hidden") return true;
  if (attr(el, "translate") === "no") return true;
  const style = (attr(el, "style") || "").toLowerCase().replace(/\s+/g, "");
  if (/(?:^|;)display:none|(?:^|;)content-visibility:hidden/.test(style)) return true;
  const cls = attr(el, "class") || "";
  return SR_ONLY.test(cls) || NO_TRANSLATE.test(cls);
}
/** Hidden by the page's CSS (a laid-out element only). "texts" when only its own text is hidden. */
function hiddenByCss(cs) {
  if (!cs) return false;
  if (cs.display === "none" || cs.contentVisibility === "hidden") return true;
  if (srOnlyCss(cs) || ICON_FONT.test(String(cs.fontFamily || ""))) return true;
  if (cs.visibility && cs.visibility !== "visible") return "texts"; // a visible child still shows
  return false;
}

/** A field whose words show as text: an input of a text-ish type, a textarea, a button input. */
function fieldKind(el) {
  const t = tag(el);
  if (t === "TEXTAREA") return "text";
  if (t !== "INPUT") return null;
  const type = (attr(el, "type") || "").toLowerCase();
  return TEXT_INPUT.has(type) ? "text" : LABEL_INPUT.has(type) ? "label" : null;
}
/** A field's slot: its value when it has one, else its placeholder (a text field's only). */
function fieldSlot(el, path) {
  const kind = fieldKind(el);
  if (!kind) return null;
  const value = String(el.value ?? attr(el, "value") ?? "");
  if (value) return wordy(squash(value)) ? { kind: "value", raw: value } : null;
  const ph = kind === "text" ? attr(el, "placeholder") || "" : "";
  return ph && wordy(squash(ph)) ? { kind: "placeholder", raw: ph } : null;
}

const keyOf = (kind, path, orig) => `${kind}@${path.join(".")}:${orig}`;
const slot = (kind, path, raw) => {
  const orig = squash(raw);
  return { key: keyOf(kind, path, orig), orig, path, kind, raw };
};

/**
 * The places in `src` whose words a preset changes, in document order. Made once, from the
 * element as the page lays it out (never from a copy), and applied to every copy by path.
 * @param {Element} src
 * @returns {Slot[]} empty when there is nothing to change (an image, only icons, only numbers)
 */
export function contentPlan(src) {
  /** @type {Slot[]} */
  const out = [];
  if (!src || src.nodeType !== 1) return out;
  const css = styler(src);
  const walk = (el, path) => {
    if (hiddenByMarkup(el)) return;
    const cs = css ? css(el) : null;
    const hid = hiddenByCss(cs);
    if (hid === true) return;
    const f = fieldSlot(el, path);
    if (fieldKind(el)) {
      if (f && !hid) out.push(slot(f.kind, path, f.raw));
      return; // a field's children (a textarea's default text) are not shown as text
    }
    const iconish = ICON_CLASS.test(attr(el, "class") || "");
    const closed = tag(el) === "DETAILS" && !el.hasAttribute("open");
    const kids = el.childNodes || [];
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if (closed && !(k.nodeType === 1 && tag(k) === "SUMMARY")) continue;
      if (k.nodeType === 1) walk(k, [...path, i]);
      else if (k.nodeType === 3 && !hid) {
        const raw = k.data || "", t = squash(raw);
        if (!t || !wordy(t) || LIGATURE.test(t)) continue;
        if (iconish && /^[a-z][a-z0-9_]*$/.test(t)) continue; // <i class="material-icons">home</i>
        out.push(slot("text", [...path, i], raw));
      }
    }
  };
  walk(src, []);
  return out;
}

// ── the words each preset puts in a slot ────────────────────────────────────────────────
/** A word with nowhere to break (no space, no hyphen): what overflows a narrow box. */
export const UNBREAKABLE = "ProjectWorkspaceConfigurationReference";
const ARABIC = "حفظ جميع التغييرات والمتابعة إلى الحساب رسالة جديدة البحث عن المزيد من الإعدادات".split(" ");

const join = (list) => list.map((x) => x.t).join(" ");
/** The first word or two (two when it has more than three), with the numbers that go with them. */
function short(orig) {
  const list = tokens(orig);
  const words = list.filter((x) => x.word).length;
  let n = words > 3 ? 2 : 1, end = 0;
  for (; end < list.length && n > 0; end++) if (list[end].word) n--;
  while (end < list.length && !list[end].word) end++; // "3 items selected" → "3 items", "Page 3 of 9" → "Page 3"
  return join(list.slice(0, end));
}
/** Some 1.4 times as long, by words added at the end (a word at least). */
function long(orig, unbreakable) {
  const want = Math.ceil(orig.length * 1.4);
  // Reuse the label's own language without repeating prices or other data.
  const words = tokens(orig).filter((x) => x.word);
  let s = orig;
  for (let i = 0; words.length && s.length < want; i++) s += ` ${words[i % words.length].t}`;
  return unbreakable ? `${s} ${UNBREAKABLE}` : s;
}
/** Arabic, a word for each word, numbers and data where they were, punctuation round a word kept. */
function rtl(orig) {
  let i = 0;
  return tokens(orig)
    .map((x) => {
      if (!x.word) return x.t;
      const [, lead, , trail] = x.t.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u) || ["", "", x.t, ""];
      return lead + ARABIC[i++ % ARABIC.length] + trail;
    })
    .join(" ");
}

/**
 * The words `preset` puts in `s`: null for "original" (or anything not a preset), and for a
 * custom slot with no entry in `custom`: the slot goes back to what it was.
 * @param {Slot} s
 * @param {Preset | "original"} preset
 * @param {{ custom?: Record<string, string> | null, largest?: boolean }} [o]
 * @returns {string | null}
 */
export function slotText(s, preset, o = {}) {
  switch (preset) {
    case "short": return short(s.orig);
    case "long": return long(s.orig, !!o.largest);
    case "double": return `${s.orig} ${s.orig}`;
    case "blank": return "";
    case "rtl": return rtl(s.orig);
    case "custom": return o.custom && Object.hasOwn(o.custom, s.key) ? String(o.custom[s.key] ?? "") : null;
    default: return null;
  }
}

const at = (root, path) => path.reduce((n, i) => (n && n.childNodes ? n.childNodes[i] : null), root) || null;

/**
 * Put a preset's words in a copy of the element, every slot of `plan` (from contentPlan on the
 * element). Changes `clone` only, in place: text nodes' data, fields' values or placeholders, and
 * dir/lang on `clone` for "rtl"; no node added or taken out. Meant for a fresh clone, or one this
 * already changed with the same preset (custom words typed again).
 * @param {Element} clone a clone of the element (cloneNode(true)), never the element itself
 * @param {Slot[]} plan
 * @param {Preset | "original"} preset "original" puts every slot's own words back
 * @param {Record<string, string>} [custom] for "custom": words by slot key; a key not there keeps
 *   the slot's own words, "" leaves it empty
 * @returns {boolean} whether there was a slot to change
 */
export function applyContent(clone, plan, preset, custom) {
  if (!clone || clone.nodeType !== 1 || !Array.isArray(plan) || !plan.length) return false;
  // Only Long needs to find the longest text.
  const largest = preset === "long" ? plan.reduce((a, b) => b.orig.length > a.orig.length ? b : a) : null;
  let any = false;
  for (const s of plan) {
    const node = s.path.length ? at(clone, s.path) : clone;
    if (!node || node.nodeType !== (s.kind === "text" ? 3 : 1)) continue; // not this element's copy
    const text = slotText(s, preset, { custom, largest: s === largest });
    any = true;
    if (s.kind === "text") {
      if (text == null) node.data = s.raw;
      else if (text === "") node.data = ""; // blank: the spaces go too
      else {
        const lead = s.raw.match(/^\s*/)[0], trail = s.raw.slice(lead.length).match(/\s*$/)[0];
        node.data = lead + text + trail;
      }
    } else if (s.kind === "value") node.value = text == null ? s.raw : text;
    else node.setAttribute("placeholder", text == null ? s.raw : text);
  }
  if (any && preset === "rtl") {
    clone.setAttribute("dir", "rtl");
    clone.setAttribute("lang", "ar");
  }
  return any;
}
