import { C } from "./state.js";
import { elOf, freshStamp, meta, STAMP, stampOf, stampSel } from "./stamps.js";
import { commit } from "./batch.js";
import { flash } from "./bar.js";
import { select } from "./select.js";
import { syncFields } from "./host.js";
import { hostEl } from "../mount.js";

// ── duplicate: a copy of an element, right after it ─────────────────────────────────────────
// The one edit that adds to the page's tree. The copy is the element as the page shows it then
// (cloned, with the class and text edits written into it), stamped with a stamp of its own that
// the edit carries, so edits made on the copy are keyed to it as to any element. It is the
// batch's: taken out when the edit is undone, hidden with its batch, put back after its source
// when the page re-renders it away, and gone when the note is done (the agent's copy is then the
// real one). The style edits of the source show on it too (applyAll lists both in one rule), its
// own come after them and win.

/** Make the page hold the copies the batches ask for, after their sources. True when it changed. */
export function syncCopies() {
  const want = new Map();
  C.copyRs = new Set();
  for (const b of [...C.sent, C.draft])
    for (const op of b.B.ops)
      if (op.kind === "duplicate") {
        C.copyRs.add(op.copy);
        if (!C.hide.has(b.id)) want.set(op.copy, op);
      }
  let changed = false;
  for (const [rs, node] of C.copies) {
    if (want.has(rs)) continue;
    if (node.isConnected) {
      node.remove();
      changed = true;
    }
    if (!C.copyRs.has(rs)) C.copies.delete(rs); // (one only hidden is kept, edits and all, to come back)
  }
  const mine = new Set(C.copies.values());
  for (const [rs, op] of want) {
    let node = C.copies.get(rs);
    const src = elOf(op.rs);
    // (where the copy goes: in the destination for a move or an insert, else beside its source)
    const home = op.into ? elOf(op.into.rs) : op.insert ? src : src && src.parentElement;
    if (node && node.isConnected && (!home || node.parentElement === home)) continue;
    if (!src || !home || src === hostEl || home === hostEl || !src.parentElement) continue;
    const members = op.wrap ? (op.group || [op]).map((g) => elOf(g.rs)) : [];
    if (members.some((m) => !m)) continue; // (a group comes back whole, or not yet)
    if (!node) {
      const id = stampOf(rs);
      const doc = home.ownerDocument; // (a copy in a frame is made by the frame's document)
      if (op.insert) node = doc.createElement("div");
      else if (op.wrap) {
        // A wrap: the copy is a new div with copies of the elements in it (they are hidden by
        // their batch's rule while the wrap is on: apply.js). The page's own nodes are not
        // moved: a framework that renders the page would lose them, or put them back.
        node = doc.createElement("div");
        members.forEach((m, k) => {
          const c = cleanClone(m, id);
          c.setAttribute(MEMBER, String(k));
          node.append(c);
        });
      } else node = cleanClone(src, id);
      node.setAttribute(STAMP, id);
      C.copies.set(rs, node);
      mine.add(node);
    }
    if (op.into || op.insert) home.append(node);
    else {
      let at = members.length ? members[members.length - 1] : src;
      while (at.nextElementSibling && mine.has(at.nextElementSibling)) at = at.nextElementSibling;
      at.after(node);
    }
    C.found.set(rs, node);
    changed = true;
  }
  return changed;
}

/** On a wrap's copy of one of its elements: which of them (`[data-b42w="k"]`). */
export const MEMBER = "data-b42w";

/** An element as the page shows it now, to put in as a copy: no stamps, no ids, its radios in a
 *  group of their own. (Ids are the source's: two of one would make #id name both, and its edits
 *  land on the copy too. A checked radio would uncheck the source's.) */
function cleanClone(src, id) {
  const node = /** @type {Element} */ (src.cloneNode(true));
  for (const x of [node, ...node.querySelectorAll(`[${STAMP}], [${MEMBER}]`)]) {
    x.removeAttribute(STAMP);
    x.removeAttribute(MEMBER);
  }
  for (const x of [node, ...node.querySelectorAll("[id]")]) x.removeAttribute("id");
  for (const x of node.querySelectorAll("input[type=radio][name]")) x.setAttribute("name", `${x.getAttribute("name")}~${id}`);
  node.removeAttribute("contenteditable");
  return node;
}

/** The copy an element is, or is inside: its stamp, or "". */
export function copyAround(el) {
  let best = "", depth = Infinity;
  for (const [rs, node] of C.copies) {
    if (!node.isConnected || !node.contains(el)) continue;
    let d = 0;
    for (let x = el; x !== node; x = x.parentElement) d++;
    if (d < depth) [best, depth] = [rs, d];
  }
  return best;
}

/** mod+D: a copy of the selection, right after it, and the copy selected. */
export function duplicateSel() {
  const src = C.sel;
  if (!src) return;
  if (fixed(src)) return flash("This element can't be duplicated");
  const op = { kind: "duplicate", ...meta(src), copy: stampSel(freshStamp()) };
  C.draft.B.ops.push(op);
  commit(); // (applyAll makes the copy)
  const node = C.copies.get(op.copy);
  if (node && node.isConnected) select(node);
}

/** mod+G: the selection in a new div, where it is, and the div selected. A "duplicate" edit that
 *  says `wrap`: all a copy is and does (undo, the batch's list, what is edited in it, going with
 *  its note) is the wrap's too. */
export function wrapSel() {
  const src = C.sel;
  if (!src) return;
  if (fixed(src)) return flash("This element can't be wrapped");
  if (/^(TR|TD|TH|TBODY|THEAD|TFOOT|LI|OPTION|COL|COLGROUP|CAPTION|DT|DD|SUMMARY)$/.test(src.tagName)) return flash(`A <${src.localName}> can't sit in a div`);
  const op = { kind: "duplicate", wrap: true, ...meta(src), copy: stampSel(freshStamp()) };
  C.draft.B.ops.push(op);
  commit(); // (applyAll makes the div)
  const node = C.copies.get(op.copy);
  if (node && node.isConnected) {
    select(node);
    flash("Wrapped in a div · Delete on the div unwraps");
  }
}

// ── structure: a group in a new div, a move into another element, an empty div put in ──────
// Each is a "duplicate" edit too, so undo, the batch's list, Delete on what it made, a hidden
// batch and a restored draft treat it as they treat a copy. The page's own nodes stay where they
// are: what shows is a copy (and the originals hidden by the batch's rule, apply.js).
//  - group: `wrap` with `group`, every element's meta in page order (the first is the edit's own);
//  - move:  `into`, the meta of the element the copy is put last in; the element is hidden;
//  - insert: `insert`; the edit's meta is of the element the new, empty div is put last in.

const NO_DIV = /^(TR|TD|TH|TBODY|THEAD|TFOOT|LI|OPTION|COL|COLGROUP|CAPTION|DT|DD|SUMMARY)$/;
const NO_KIDS = /^(IMG|INPUT|TEXTAREA|SELECT|BR|HR|AREA|BASE|COL|EMBED|IFRAME|LINK|META|PARAM|SOURCE|TRACK|WBR|VIDEO|AUDIO|CANVAS|SVG|PICTURE|OBJECT|SCRIPT|STYLE|TEMPLATE|OPTION)$/i;
// (a frame's body and <html> are as fixed as the page's: checked by the element's own document)
const fixed = (el) => !el || el === el.ownerDocument.body || el === hostEl || !el.parentElement || el.parentElement === el.ownerDocument.documentElement;
const inSvg = (el) => !!el && el.namespaceURI !== "http://www.w3.org/1999/xhtml";

/** Push one structural edit, apply it, select what it made. */
function add(op, msg) {
  C.draft.B.ops.push(op);
  commit(); // (applyAll makes the node)
  const node = C.copies.get(op.copy);
  if (!node || !node.isConnected) return null;
  select(node);
  if (msg) flash(msg);
  return node;
}

/** The elements in a new div, where they are, and the div selected. They must be siblings next
 *  to one another (in any order: they are put in page order). The div made, or null. */
export function groupSelection(elements) {
  const els = [...new Set(elements || [])].filter(Boolean);
  if (!els.length) return null;
  const parent = els[0].parentElement;
  if (els.some((el) => fixed(el) || inSvg(el))) return flash("This element can't be wrapped"), null;
  if (els.some((el) => el.parentElement !== parent)) return flash("Only elements side by side in one parent can be grouped"), null;
  const bad = els.find((el) => NO_DIV.test(el.tagName));
  if (bad) return flash(`A <${bad.localName}> can't sit in a div`), null;
  const previews = new Set(C.copies.values());
  if (els.some((el) => previews.has(el))) return flash("Group original elements before duplicating or moving them"), null;
  const kids = [...parent.children].filter((c) => !C.wrapped.has(c) && !previews.has(c) && !C.stage.has(c));
  const at = els.map((el) => kids.indexOf(el)).sort((a, b) => a - b);
  if (at[0] < 0 || at[at.length - 1] - at[0] !== at.length - 1) return flash("Only elements side by side can be grouped"), null;
  const group = at.map((i) => meta(kids[i]));
  /** @type {any} */
  const op = { kind: "duplicate", wrap: true, ...group[0], copy: stampSel(freshStamp()) };
  if (group.length > 1) op.group = group;
  return add(op, `${group.length > 1 ? `${group.length} elements` : "Wrapped"} in a div · Delete on the div unwraps`);
}

/** The element put last in another one: its copy there, it hidden where it was. The copy, or null. */
export function moveInto(src, dest) {
  if (!src || !dest) return null;
  if (fixed(src) || inSvg(src) || inSvg(dest) || dest === hostEl) return flash("This element can't be moved"), null;
  if (src === dest || src.contains(dest)) return flash("An element can't go inside itself"), null;
  if (src.ownerDocument !== dest.ownerDocument) return flash("An element can't move to another frame"), null;
  if (NO_KIDS.test(dest.tagName)) return flash(`A <${dest.localName}> can't hold other elements`), null;
  if (src.parentElement === dest && dest.lastElementChild === src) return flash("It is the last one in there already"), null;
  const op = { kind: "duplicate", ...meta(src), into: meta(dest), copy: stampSel(freshStamp()) };
  return add(op, "Moved · Delete on it puts it back");
}

/** A new, empty div put last in an element, and selected. The div, or null. */
export function insertDiv(parent) {
  if (!parent || parent === hostEl || parent === parent.ownerDocument.documentElement || inSvg(parent)) return flash("A div can't go in here"), null;
  if (NO_KIDS.test(parent.tagName) || /^(TABLE|TBODY|THEAD|TFOOT|TR|UL|OL|SELECT|DL)$/.test(parent.tagName)) return flash(`A <${parent.localName}> can't hold a div`), null;
  const op = { kind: "duplicate", insert: true, ...meta(parent), copy: stampSel(freshStamp()) };
  return add(op, "New div · Delete on it takes it out");
}

/** Take out of the unsent batch what is in the given copies: the edits made in them, and the
 *  copies made of them or of something in them (and so on). For a copy deleted, and for one that
 *  goes with its note: left in, such an edit would be found again by a place that is no more.
 *  How many edits went. */
export function dropInside(rss) {
  const B = C.draft.B, gone = new Set(rss);
  const nodes = () => [...gone].map((r) => C.copies.get(r)).filter(Boolean);
  const inside = (x) => {
    if (!x) return false;
    if (gone.has(x)) return true;
    const el = elOf(x) || C.found.get(x); // (in a copy that is out with its batch: still in it)
    return !!el && nodes().some((n) => n.contains(el));
  };
  for (let more = true; more; ) {
    more = false;
    for (const o of B.ops)
      if (o.kind === "duplicate" && !gone.has(o.copy) && (inside(o.rs) || (o.into && inside(o.into.rs)) || (o.group || []).some((g) => inside(g.rs)))) {
        gone.add(o.copy);
        more = true;
      }
  }
  const n0 = B.ops.length + Object.keys(B.els).length;
  B.ops = B.ops.filter((o) => !(o.kind === "duplicate" && gone.has(o.copy)) && !inside(o.rs) && !inside(o.parent && o.parent.rs));
  for (const k in B.els) if (inside(k)) delete B.els[k];
  if (C.sel && nodes().some((n) => n.contains(C.sel))) select(null);
  return n0 - B.ops.length - Object.keys(B.els).length;
}

/** Delete on a copy this batch made, or × on its row: the copy goes, with what was edited in it. */
export function dropCopy(rs) {
  dropInside([rs]);
  commit();
  syncFields(true);
}

/** Whether a copy is one the unsent batch made (Delete takes it out rather than hiding it). */
export const draftCopy = (rs) => C.draft.B.ops.some((o) => o.kind === "duplicate" && o.copy === rs);
