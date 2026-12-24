import { parentOf } from "../frames.js";
import { S } from "../state.js";
import { adopt, BOOST } from "../page.js";
import { C, MAX_CSS, MAX_EDITS } from "./state.js";
import { entry, stableSel } from "./stamps.js";
import { addOwn, dropOwn, usable } from "./css.js";
import { applyAll } from "./apply.js";
import { commit, countEdits } from "./batch.js";
import { syncFields } from "./host.js";

// ── a host's script previews a style ────────────────────────────────────────────────────────
// b42.canvas.set, diff and reset (command.js). What a script sets is an edit of the unsent batch
// like the reviewer's own: a declaration in Element styles, an undo step, a row in the edits
// list, sent only when the reviewer sends the batch. Two things keep it apart from theirs:
//  - it is added after what they wrote, never over it, so taking it out leaves their text;
//  - the entry says which declarations are a script's (`code`: property → value). It is part of
//    the batch, so undo, redo and the draft carry it. A declaration the reviewer changes or
//    deletes is no longer the script's (batch.js, prune).

const mine = (el) => {
  const e = C.draft.B.els[stableSel(el)];
  return e && e.code ? e : null;
};

/** Not while the batch is in someone's hands: a drag, typing, a scrub, a picture being taken. */
export function assertIdle() {
  if (S.pending || C.hide.size) throw new Error("Wait for the note being sent");
  if (C.drag || C.edit || C.typeTimer) throw new Error("The reviewer is editing now. Try again in a moment.");
}

/** Runs `fn` with these elements' transitions off, so that what it reads is where a value ends
 *  and not where its transition starts. */
function still(entries, fn) {
  const docs = new Map();
  for (const [el, e] of entries) docs.set(el.ownerDocument, [...(docs.get(el.ownerDocument) || []), `${e.rs}${BOOST}`]);
  const sheets = [...docs].map(([doc, sels]) => {
    const sheet = new doc.defaultView.CSSStyleSheet();
    sheet.replaceSync(`${sels.join(", ")} { transition: none !important; }`);
    adopt(sheet, true, doc);
    return [doc, sheet];
  });
  try {
    return fn();
  } finally {
    for (const [doc, sheet] of sheets) adopt(sheet, false, doc);
  }
}

/** `prop: value` on every one of `els`, as one undo step. Checked for all before any is written.
 *  `read(el, prop)`: the computed value. */
export function setOwn(els, prop, value, read) {
  const B = C.draft.B, texts = new Map();
  let more = 0;
  for (const el of els) {
    const e = B.els[stableSel(el)], css = e ? e.css : "";
    const next = usable(css, MAX_CSS) || !css.trim() ? addOwn(dropOwn(css, prop, e?.code?.[prop]), prop, value) : null;
    if (next === null) throw new Error("The element's styles have an unfinished declaration in them. The reviewer has to complete it first.");
    if (next.length > MAX_CSS) throw new Error("The element's styles are full");
    if (!css.trim()) more++;
    texts.set(el, next);
  }
  if (countEdits(B) + more > MAX_EDITS) throw new Error(`${MAX_EDITS} edits is the limit: the reviewer has to send these first`);
  const entries = els.map((el) => [el, entry(el)]);
  return still(entries, () => {
    const from = els.map((el) => read(el, prop)), was = C.snap;
    for (const [el, e] of entries) {
      e.css = texts.get(el);
      e.code = { ...e.code, [prop]: value };
    }
    commit();
    syncFields(true);
    return { changed: C.snap !== was, values: els.map((el, i) => ({ el, from: from[i], to: read(el, prop) })) };
  });
}

/** Where these elements and what they are in are scrolled to: a page measured without an edit
 *  that makes it taller may be cut to a shorter scroll. */
function scrolls(els) {
  const all = new Set();
  for (const el of els)
    for (let x = el; x; x = parentOf(x)) {
      all.add(x);
      if (x === x.ownerDocument.body) all.add(x.ownerDocument.scrollingElement || x);
    }
  return [...all].map((x) => [x, x.scrollTop, x.scrollLeft]);
}

/** What scripts have set on `els`: each property with its computed value without the scripts'
 *  declarations and with them. The reviewer's own edits are on in both. */
export function diffOwn(els, read) {
  const entries = els.map((el) => [el, mine(el)]).filter(([, e]) => e);
  if (!entries.length) return new Map();
  const scrolled = scrolls(els);
  return still(entries, () => {
    const all = () => entries.map(([el, e]) => Object.keys(e.code).map((p) => read(el, p)));
    const to = all(), css = entries.map(([, e]) => e.css);
    let from;
    try {
      // (never empty: the count of edits, which the host is told, stays what it is)
      for (const [, e] of entries) e.css = without(e) || "/**/";
      applyAll();
      from = all();
    } finally {
      entries.forEach(([, e], i) => (e.css = css[i]));
      applyAll();
      all(); // (the values are back before the transitions are)
      for (const [x, top, left] of scrolled) if (x.scrollTop !== top || x.scrollLeft !== left) x.scrollTo({ top, left, behavior: "instant" });
    }
    return new Map(entries.map(([el, e], i) => [el, Object.entries(e.code).map(([property, value], k) => ({ property, value, from: from[i][k], to: to[i][k] }))]));
  });
}

const without = (e) => Object.entries(e.code).reduce((css, [p, v]) => dropOwn(css, p, v), e.css);

/** The scripts' declarations taken off `els`, as one undo step; the properties, by element. */
export function resetOwn(els) {
  const out = new Map();
  for (const el of els) {
    const e = mine(el);
    if (!e) continue;
    out.set(el, Object.keys(e.code));
    e.css = without(e);
    delete e.code;
  }
  if (out.size) {
    commit();
    syncFields(true);
  }
  return out;
}

/** How many elements other than `els` have something a script set. */
export const ownElsewhere = (els) =>
  Object.values(C.draft.B.els).filter((e) => e.code).length - els.filter(mine).length;
export const unsentEdits = () => countEdits(C.draft.B) + (C.draft.B.sheet.trim() ? 1 : 0);
