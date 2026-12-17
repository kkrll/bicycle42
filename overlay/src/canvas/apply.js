import { dropRows } from "./tree.js";
import { adopt, BOOST, FRAME, line, q, restyled } from "../page.js";
import { C, MAX_CLASS, MAX_CSS, MAX_SHEET } from "./state.js";
import { elOf, stableSel, STAMP, stampOf } from "./stamps.js";
import { usable } from "./css.js";
import { MEMBER, syncCopies } from "./copies.js";
import { stageDups } from "./states.js";
import { drawBar } from "./bar.js";
import { kick } from "../render.js";
import { hostEl } from "../mount.js";
import { attached, frameOf } from "../frames.js";

// ── applying the batches ────────────────────────────────────────────────────────────────────
/** A top-level cut of stylesheet text: one string per rule, so a change re-inserts one rule. */
export function splitRules(text) {
  const out = [];
  let depth = 0, start = 0;
  const cut = (end) => {
    const t = text.slice(start, end);
    if (t.replace(/\/\*[\s\S]*?(\*\/|$)/g, "").trim()) out.push(t.trim());
    start = end;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "/" && text[i + 1] === "*") {
      const j = text.indexOf("*/", i + 2);
      i = j < 0 ? text.length : j + 1;
    } else if (ch === '"' || ch === "'") {
      for (i++; i < text.length && text[i] !== ch; i++) if (text[i] === "\\") i++;
    } else if (ch === "{") depth++;
    else if (ch === "}") {
      if (--depth <= 0) {
        depth = 0;
        cut(i + 1);
      }
    } else if (ch === ";" && !depth) cut(i + 1);
  }
  cut(text.length);
  return out;
}

// Constructed sheets belong to one document. Keep the global stylesheet in the
// reviewed page and route generated element rules to the stamped node's document.
function generated(batch, entries) {
  const groups = new Map([[document, []]]);
  for (const [rs, rule] of entries) {
    const doc = stampOf(rs) ? elOf(rs)?.ownerDocument : document;
    if (!doc) continue;
    if (!groups.has(doc)) groups.set(doc, []);
    groups.get(doc).push(rule);
  }
  const frames = batch.frames || (batch.frames = new Map());
  for (const doc of frames.keys()) if (!groups.has(doc)) groups.set(doc, []);
  let changed = false;
  for (const [doc, rules] of groups) {
    const holder = doc === document ? batch : frames.get(doc) || {};
    if (setRules(holder, "gen", rules, doc)) changed = true;
    if (doc !== document && rules.length) frames.set(doc, holder);
    else frames.delete(doc);
  }
  return changed;
}

export function dropSheets(batch) {
  generated(batch, []);
  if (batch.free) adopt(batch.free, false);
}

/** Keep one of a batch's stylesheets in step with its rules. Only the rules whose text changed
 *  are replaced (the browser then restyles for that rule, not for the sheet); a rule the browser
 *  cannot parse keeps its place as an empty one. Adopted only while it has rules. */
function setRules(b, k, rules, doc = document) {
  if (!b[k]) {
    if (!rules.length) return false;
    b[k] = new doc.defaultView.CSSStyleSheet();
    b[`${k}Rules`] = [];
  }
  const sheet = b[k], old = b[`${k}Rules`];
  const put = (text, i) => {
    try {
      sheet.insertRule(text, i);
    } catch {
      sheet.insertRule("b42-none {}", i);
    }
  };
  let changed = false;
  if (old.length !== rules.length) {
    while (sheet.cssRules.length) sheet.deleteRule(sheet.cssRules.length - 1);
    rules.forEach(put);
    changed = true;
  } else
    for (let i = 0; i < rules.length; i++)
      if (old[i] !== rules[i]) {
        sheet.deleteRule(i);
        put(rules[i], i);
        changed = true;
      }
  b[`${k}Rules`] = rules;
  adopt(sheet, rules.length > 0, doc);
  return changed;
}

/** The children of P in the order the move ops ask for. */
export function ordered(base, ops) {
  const L = base.slice();
  for (const op of ops) {
    const el = elOf(op.rs);
    const i = L.indexOf(el);
    if (i < 0) continue;
    L.splice(i, 1);
    const b = op.before && elOf(op.before.rs);
    let j = b ? L.indexOf(b) : -1;
    if (j < 0) j = op.before ? Math.min(op.toIndex, L.length) : L.length;
    L.splice(j, 0, el);
  }
  return L;
}

/** The children of P that a reorder in block flow moves about: those laid out one under the
 *  other, in DOM order, with where they are (offsetTop and offsetHeight: a `translate` does not
 *  change them, so the preview never measures itself). Null when P's children are not such a
 *  stack: text runs among them, or they sit side by side (inline, inline-block, a table's cells).
 *  Floated and positioned ones take no part. */
export function stackOf(P) {
  for (const n of P.childNodes) if (n.nodeType === 3 && n.data.trim()) return null;
  const out = [];
  for (const el of P.children) {
    if (el === hostEl) continue;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.display === "contents" || cs.position === "absolute" || cs.position === "fixed" || cs.float !== "none") continue;
    if (/^(inline|table-|ruby)/.test(cs.display)) return null;
    if (typeof (/** @type {any} */ (el).offsetTop) !== "number") return null; // (an <svg> has no offsetTop to place it by)
    out.push({ el, top: /** @type {HTMLElement} */ (el).offsetTop, h: /** @type {HTMLElement} */ (el).offsetHeight });
  }
  for (let i = 1; i < out.length; i++) if (out[i].top < out[i - 1].top + out[i - 1].h - 0.5) return null;
  return out;
}

/** Reorder in block flow, where `order` does nothing: each child that changes place is shifted
 *  by `translate` to where the new order puts it. The places are the old ones' (the first box
 *  starts where the first one did, and the space between two boxes is the space that was at that
 *  place), so what follows the stack does not move. Rules as in flex: by child position. */
function blockRules(prs, stack, L, kidsNow) {
  const at = new Map(kidsNow.map((el, i) => [el, i + 1]));
  const inStack = new Map(stack.map((s) => [s.el, s]));
  const now = L.filter((el) => inStack.has(el)).map((el) => inStack.get(el));
  const rules = [];
  let y = stack.length ? stack[0].top : 0;
  now.forEach((s, k) => {
    const dy = Math.round((y - s.top) * 100) / 100;
    if (Math.abs(dy) >= 0.5) rules.push(`${prs} > :nth-child(${at.get(s.el)}) { translate: 0 ${dy}px !important; }`);
    y += s.h + (k + 1 < stack.length ? stack[k + 1].top - stack[k].top - stack[k].h : 0);
  });
  return rules;
}

// An element's own words are the runs of text between its child elements: one run more than it
// has children (`hello <img> world` has two, a paragraph of plain words one), each the text nodes
// it is made of now. A text edit is on one run, so what is inside the element stays as it is.
// (A copy we put in is not the page's child: it parts no run.)
export function runsOf(el) {
  const ours = C.copies.size || C.stage.size ? new Set([...C.copies.values(), ...C.stage]) : null;
  const out = [{ nodes: [], end: null }];
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3) out[out.length - 1].nodes.push(n);
    else if (n.nodeType === 1 && n !== hostEl && !(ours && ours.has(n))) {
      out[out.length - 1].end = n; // (the element the run ends at; none after the last)
      out.push({ nodes: [], end: null });
    }
  }
  return out;
}
export const runText = (run) => run.nodes.map((n) => n.data).join("");

/** Write a run's words: into its first text node (the node a framework holds stays the one on the
 *  page), the others emptied; a run without one gets one. Returns, node by node, what it held and
 *  what it holds now, to put the run back exactly: [node, before, now] (before: null for a node
 *  made here). */
function writeRun(el, run, to) {
  const was = run.nodes.map((n, k) => [n, n.data, k ? "" : to]);
  for (const [n, , s] of was) if (n.data !== s) n.data = s;
  if (!run.nodes.length && to) {
    const t = el.ownerDocument.createTextNode(to);
    el.insertBefore(t, run.end);
    was.push([t, null, to]);
  }
  return was;
}

/** The run an edit is on, as the element is now. It is the i-th only while the page keeps the
 *  same elements in front of it (a spinner comes, a badge goes), so it is found by more than its
 *  place: by the text nodes the edit was written into (`st`), while the page still has one; else
 *  it is the one at its place if the words there are the edit's (as they were, or as an edit
 *  made them: `texts`); else the one run that has those words. An element of plain words has one
 *  run, which is it whatever it says now. Null: the edit is on nothing for now, rather than on
 *  the run next to its own. */
function runFor(el, runs, i, texts, st) {
  const mine = st && st.was && st.was.find(([n]) => n.parentNode === el);
  if (mine) return runs.find((r) => r.nodes.includes(mine[0])) || null;
  const known = (r) => texts.has(line(runText(r)));
  if (runs[i] && known(runs[i])) return runs[i];
  const same = runs.filter(known);
  return same.length === 1 ? same[0] : runs.length === 1 && !i ? runs[0] : null;
}

/** Where a text edit's run is among the element's runs now (-1: nowhere), with the runs: the
 *  note says which words by the element beside them (send.js). */
export function runAt(el, op) {
  const runs = runsOf(el), i = op.run || 0, st = C.applied.get(el);
  return { runs, at: runs.indexOf(runFor(el, runs, i, new Set([line(op.from), line(op.to)]), st && st.text && st.text[i])) };
}

/** A run as it was before our edit: the same nodes with what each held, while the page still has
 *  them (wherever the run is among its children now); after it built them anew, the words, where
 *  ours are. */
function restoreRun(el, i, st) {
  if (st.was && st.was.every(([n]) => n.parentNode === el)) {
    for (const [n, d] of st.was) {
      if (d === null) n.remove();
      else if (n.data !== d) n.data = d;
    }
    return;
  }
  const run = runFor(el, runsOf(el), i, new Set([line(st.to)]), st);
  if (run && runText(run) !== st.from) writeRun(el, run, st.from);
}
const setClass = (el, v) => (v === null ? el.removeAttribute("class") : el.setAttribute("class", v));

/** Make the page show every batch that is not hidden. Idempotent: it writes only what differs,
 *  so it is also what runs after the page re-renders. */
export function applyAll() {
  if (C.edit) return;
  clearTimeout(C.slowTimer);
  C.slowTimer = 0;
  const want = new Map();
  const need = (el) => want.get(el) || want.set(el, {}).get(el);
  const groups = new Map();
  const marks = new Map(); // Element → "ed" | "hid" | "ed hid", for the tree
  const docs = new Set([document]); // the documents an edit is in: each is watched (watch())
  const note = (rs, m) => {
    const el = elOf(rs);
    if (el) {
      marks.set(el, marks.has(el) && marks.get(el) !== m ? "ed hid" : m);
      docs.add(el.ownerDocument);
    } else savedDoc(rs, docs);
    return el;
  };
  let dirty = syncCopies(), watchClass = false, watchDom = false;
  const named = new Set();
  // A copy shows the style edits of what it copies: its root in the copy's own rule (its own edits
  // are in a rule of twice the weight, so they win), a descendant at the same place in the copy
  // (in a :where(), of no weight: an edit made there wins), and so on down a copy of a copy.
  const dups = [];
  const wrapped = new Set(); // the elements a wrap stands in for: hidden, and not in the tree
  for (const b of [...C.sent, C.draft])
    if (!C.hide.has(b.id))
      for (const op of b.B.ops)
        if (op.kind === "duplicate") {
          const node = C.copies.get(op.copy);
          if (!node || !node.isConnected || op.insert) continue; // (an inserted div copies nothing)
          if (op.wrap)
            // (a wrap's div holds a copy of each of its elements, marked with its place in the group;
            // one made before groups were is the one thing in its div)
            (op.group || [op]).forEach((g, k) => {
              const src = elOf(g.rs), marked = node.querySelector(`:scope > [${MEMBER}="${k}"]`);
              const img = marked || (k === 0 && !node.querySelector(`:scope > [${MEMBER}]`) ? node.firstElementChild : null);
              if (!src || !img) return;
              dups.push({ src, node: img, rs: marked ? `${op.copy} > [${MEMBER}="${k}"]` : `${op.copy} > *` });
              wrapped.add(src);
            });
          else {
            const src = elOf(op.rs);
            if (!src) continue;
            dups.push({ src, node, rs: op.copy });
            if (op.into) wrapped.add(src); // (moved: the copy in its new place stands in for it)
          }
        }
  dups.push(...stageDups()); // (the states stage's copies, the same way: states.js)
  const imagesOf = (rs) => {
    const el = dups.length && elOf(rs);
    if (!el) return [];
    const out = [], seen = new Set([el]), todo = [el];
    while (todo.length) {
      const x = todo.shift();
      for (const d of dups) {
        if (!d.src.contains(x)) continue;
        const ix = [];
        for (let y = x; y !== d.src; y = y.parentElement) ix.unshift([...y.parentElement.children].indexOf(y) + 1);
        let img = d.node;
        for (const i of ix) img = img && img.children[i - 1];
        if (!img || seen.has(img)) continue;
        seen.add(img);
        todo.push(img);
        out.push(ix.length ? `:where(${d.rs} > ${ix.map((i) => `:nth-child(${i})`).join(" > ")})` : d.rs);
      }
    }
    return out;
  };
  const ruleSel = (rs) => [(C.copyRs.has(rs) ? rs + rs : rs) + BOOST, ...imagesOf(rs).map((c) => c + BOOST)].join(", ");
  for (const b of [...C.sent, C.draft]) {
    const off = C.hide.has(b.id);
    const ok = b.ok || (b.ok = {}); // per element (and "" for the stylesheet): the last complete text
    for (const k in ok) if (k && !(k in b.B.els)) delete ok[k];
    const rules = [];
    for (const rs in b.B.els) {
      const e = b.B.els[rs];
      named.add(rs);
      // While a brace is still open the last complete text stays applied, so a rule being typed
      // does not switch the rest of the box off and on.
      if (usable(e.css, MAX_CSS)) ok[rs] = e.css;
      else if (!e.css.trim() || e.css.length > MAX_CSS) delete ok[rs];
      if (ok[rs]) rules.push([rs, `${ruleSel(rs)} {\n${ok[rs]}\n}`]);
      if (e.css.trim() || e.cls) note(rs, "ed");
      if (!e.cls || off || e.cls.to.length > MAX_CLASS) continue;
      watchClass = true;
      const el = elOf(rs);
      if (!el) continue;
      const w = need(el);
      w.cls = { from: w.cls ? w.cls.from : e.cls.from, to: e.cls.to };
    }
    for (const op of b.B.ops) {
      named.add(op.rs);
      if (op.parent) named.add(op.parent.rs);
      if (op.before) named.add(op.before.rs);
      if (op.kind === "duplicate") {
        named.add(op.copy);
        note(op.copy, "ed");
        if (op.into) named.add(op.into.rs);
        for (const g of op.group || []) named.add(g.rs);
        // (what a wrap or a move stands in for is hidden; an inserted div, empty, still shows)
        if (op.wrap) for (const g of op.group || [op]) rules.push([g.rs, `${g.rs} { display: none !important; }`]);
        if (op.into) rules.push([op.rs, `${op.rs} { display: none !important; }`]);
        if (op.insert) rules.push([op.copy, `:where(${op.copy}:empty) { height: 48px; outline: 1px dashed rgba(127, 127, 127, 0.6); outline-offset: -1px; }`]);
        if (!off) watchDom = true; // (the page may re-render it away: it is put back)
        continue;
      }
      note(op.rs, op.kind === "hide" ? "hid" : "ed");
      if (op.kind === "hide") rules.push([op.rs, `${op.rs} { display: none !important; }`]);
      if (off || op.kind === "hide") continue;
      watchDom = true;
      if (op.kind === "move") (groups.get(op.parent.rs) || groups.set(op.parent.rs, []).get(op.parent.rs)).push(op);
      else {
        const el = elOf(op.rs);
        if (!el) continue;
        const w = need(el), i = op.run || 0, runs = w.text || (w.text = {});
        // (from: as it was before the first of the batches that edit it; texts: all it may say)
        const t = runs[i] || (runs[i] = { from: op.from, texts: new Set() });
        t.to = op.to;
        t.texts.add(line(op.from)).add(line(op.to));
      }
    }
    const sheet = b.B.sheet;
    if (usable(sheet, MAX_SHEET)) ok[""] = sheet;
    else if (!sheet.trim() || sheet.length > MAX_SHEET) delete ok[""];
    if (b.freeText !== ok[""]) b.split = (b.freeText = ok[""]) ? splitRules(ok[""]) : [];
    if (generated(b, off ? [] : rules)) dirty = true;
    if (setRules(b, "free", off ? [] : b.split || [])) dirty = true;
  }
  // Reorder: `order` on the children from the first one that moves; worked out again only when
  // the parent's children or its moves changed (this runs on every re-render of the page).
  const order = [];
  const stacked = [];
  for (const [prs, ops] of groups) {
    const P = elOf(prs);
    if (!P) {
      savedDoc(prs, docs);
      continue;
    }
    docs.add(P.ownerDocument);
    const all = P.children;
    // In block flow the rules are offsets, so where the children are is part of what they say.
    const stack = /flex|grid/.test(getComputedStyle(P).display) ? null : stackOf(P) || [];
    const sig = ops.map((o) => `${o.rs}>${o.before ? o.before.rs : ""}`).join("|") + (stack ? `@${stack.map((s) => `${s.top},${s.h}`).join(" ")}` : "");
    if (stack) for (const x of stack) stacked.push(x.el);
    let c = C.orders.get(prs);
    let same = !!c && c.P === P && c.sig === sig && c.kids.length === all.length;
    for (let i = 0; same && i < all.length; i++) same = c.kids[i] === all[i];
    if (!same && stack) {
      const kidsNow = [...all];
      C.orders.set(prs, (c = { P, sig, kids: kidsNow, rules: blockRules(prs, stack, ordered(kidsNow.filter((x) => x !== hostEl), ops), kidsNow) }));
    } else if (!same) {
      const kidsNow = [...all];
      const base = kidsNow.filter((x) => x !== hostEl);
      const L = ordered(base, ops);
      const rules = [];
      let first = 0, last = L.length - 1;
      while (first <= last && L[first] === base[first]) first++;
      while (last > first && L[last] === base[last]) last--;
      if (first <= last) {
        const at = new Map(kidsNow.map((el, i) => [el, i + 1]));
        // Those before the first change keep their order (0); the changed run is numbered; the
        // rest follow under one rule.
        for (let i = first; i <= last; i++) rules.push(`${prs} > :nth-child(${at.get(L[i])}) { order: ${i - first + 1} !important; }`);
        if (base[last + 1]) rules.push(`${prs} > :nth-child(n + ${at.get(base[last + 1])}) { order: ${last - first + 2} !important; }`);
      }
      C.orders.set(prs, (c = { P, sig, kids: kidsNow, rules }));
    }
    for (const rule of c.rules) order.push([prs, rule]);
  }
  for (const k of C.orders.keys()) if (!groups.has(k)) C.orders.delete(k);
  // The tree shows the children in the order the moves ask for: walked again when they change.
  const moved = new Map();
  let movedKey = "";
  for (const [prs, ops] of groups) {
    const P = elOf(prs);
    if (P) moved.set(P, ops);
    movedKey += `${prs}:${ops.map((o) => `${o.rs}>${o.before ? o.before.rs : ""}@${o.toIndex}`).join("|")};`;
  }
  C.movedKids = moved;
  if (movedKey !== C.movedKey) {
    C.movedKey = movedKey;
    dropRows();
  }
  if (generated(C.moves, order)) dirty = true;
  watchSizes(stacked);
  // What has to be written into the DOM: first put back what is no longer wanted, then write.
  for (const [el, st] of C.applied) {
    const w = want.get(el);
    // (one in a frame's old document is not the page's any more: forgotten, not put back)
    const live = attached(el);
    if (live) {
      if ("cls" in st && !(w && w.cls)) {
        if (el.getAttribute("class") !== st.cls) setClass(el, st.cls);
        delete st.cls;
        dirty = true;
      }
      if ("text" in st) {
        for (const i in st.text) {
          if (w && w.text && w.text[i]) continue;
          restoreRun(el, +i, st.text[i]);
          delete st.text[i];
          dirty = true;
        }
        if (!Object.keys(st.text).length) delete st.text;
      }
    }
    if (!live || !("cls" in st || "text" in st)) C.applied.delete(el);
  }
  for (const [el, w] of want) {
    docs.add(el.ownerDocument);
    const st = C.applied.get(el) || {};
    if (w.cls) {
      const to = w.cls.to === "" && w.cls.from === null ? null : w.cls.to;
      if (el.getAttribute("class") !== to) {
        setClass(el, to);
        dirty = true;
      }
      st.cls = w.cls.from;
    }
    if (w.text) {
      const runs = runsOf(el), had = st.text || {};
      for (const i in w.text) {
        const t = w.text[i], old = had[i], run = runFor(el, runs, +i, t.texts, old);
        if (!run) continue; // (the page has other words there now)
        if (runText(run) !== t.to) {
          const was = writeRun(el, run, t.to);
          // What is put back is what the page had before our words. A node it still has from
          // the last time keeps what was remembered for it then, unless the page wrote into it
          // since: that one, like a node it built since, is put back as the page has it now.
          for (const x of (old && old.was) || []) {
            const now = was.find(([n]) => n === x[0]);
            if (now && now[1] === x[2]) now[1] = x[1];
          }
          had[i] = { from: t.from, to: t.to, was };
          dirty = true;
        } else if (!old) had[i] = { from: t.from, to: t.to };
      }
      if (Object.keys(had).length) st.text = had;
    }
    C.applied.set(el, st);
  }
  // A stamp no batch names any more comes off its element (an undo puts it back, see elOf).
  for (const [rs, el] of C.found) {
    if (named.has(rs)) continue;
    if (stampOf(rs) && el.getAttribute(STAMP) === stampOf(rs)) {
      el.removeAttribute(STAMP);
      if (el === C.sel) C.selRs = stableSel(el);
    }
    if (!attached(el)) C.found.delete(rs);
  }
  C.marks = marks;
  if (wrapped.size !== C.wrapped.size || [...wrapped].some((x) => !C.wrapped.has(x))) {
    C.wrapped = wrapped;
    dropRows(); // (the tree is walked again without them)
  }
  for (const node of C.copies.values()) if (attached(node)) docs.add(node.ownerDocument);
  watch(watchClass ? 2 : watchDom || docs.size > 1 ? 1 : 0, docs);
  if (dirty) {
    C.rev++; // the selection's geometry, the computed list and the tree's marks are read again
    restyled(); // (the facts pane's counts: an edit can fix a tap target)
  }
  drawBar();
  kick();
}

// A block reorder's offsets are in pixels: worked out again when a box of the stack changes size
// (the window's width, an image that loads, a font, a <details> that opens; none is a mutation).
let sizes = null, sized = [], fresh = false;
function watchSizes(els) {
  if (els.length === sized.length && els.every((x, i) => x === sized[i])) return;
  sized = els;
  if (sizes) sizes.disconnect();
  if (!els.length) return;
  fresh = true; // (an observer says each size once when it starts: that is no change)
  sizes = sizes || new ResizeObserver(() => (fresh ? (fresh = false) : applyAll()));
  for (const x of els) sizes.observe(x);
}

/** An edited element not there now (a framework that empties its root and fills it again later,
 *  a frame's new document that fills itself after its load): the document of the frame its saved
 *  place names goes in `docs`, so that document is still watched and the edit is put back when
 *  the element comes. */
function savedDoc(rs, docs) {
  const path = C.paths.get(rs)?.path;
  const k = path ? path.lastIndexOf(FRAME) : -1;
  if (k < 0) return;
  const frame = q(path.slice(0, k));
  const doc = frame?.localName === "iframe" ? /** @type {HTMLIFrameElement} */ (frame).contentDocument : null;
  if (doc) docs.add(doc);
}

/** Re-apply after the page changes under us. Only observed while a batch needs it: class and
 *  text edits (the DOM was written) and reorders (the rules go by child position). Every
 *  document an edit is in is observed (a same-origin frame's re-render is not a mutation of the
 *  top one), with the documents of the frames around it. */
function watch(mode, docs) {
  const all = new Set();
  for (let d of docs) for (; d && !all.has(d); d = frameOf(d)?.ownerDocument) all.add(d);
  for (const d of all) onLoads(d);
  const list = mode ? [...all] : [];
  if (mode !== C.obsMode || list.length !== C.obsDocs.length || list.some((d, i) => d !== C.obsDocs[i])) {
    C.obsMode = mode;
    C.obsDocs = list;
    if (C.obs) C.obs.disconnect();
    if (mode) {
      C.obs = C.obs || new MutationObserver(() => applyAll());
      for (const d of list)
        C.obs.observe(d.documentElement || d, {
          childList: true, subtree: true, characterData: true, ...(mode === 2 ? { attributes: true, attributeFilter: ["class"] } : {}),
        });
    }
  }
  if (C.obs && mode) C.obs.takeRecords(); // our own writes are not news
}

// A frame's document replaced (a reload, a new srcdoc, a navigation) takes our stylesheets,
// stamps and written words with it, and no mutation says so: its `load` (heard in the document
// the frame is in) has the batches applied again, found anew where they were.
const loadsHeard = new WeakSet();
function onLoads(doc) {
  if (loadsHeard.has(doc)) return;
  loadsHeard.add(doc);
  doc.addEventListener("load", (e) => {
    const t = /** @type {Element} */ (e.target);
    if (t && t.localName === "iframe" && (C.found.size || C.applied.size || C.copies.size)) frameReplaced();
  }, true);
}

/** A same-origin frame got a new document: what was found in the old one is forgotten, and the
 *  batches are applied again. */
function frameReplaced() {
  for (const [rs, el] of C.found) if (!attached(el)) C.found.delete(rs);
  for (const el of C.applied.keys()) if (!attached(el)) C.applied.delete(el);
  for (const k of [...C.orders.keys()]) if (!attached(C.orders.get(k).P)) C.orders.delete(k);
  for (const b of [...C.sent, C.draft, C.moves]) {
    const frames = b.frames; // (the sheets each frame's document adopted: generated())
    if (frames) for (const d of [...frames.keys()]) if (!d.defaultView || !attached(d.documentElement)) frames.delete(d);
  }
  applyAll();
}
