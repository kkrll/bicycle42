import { S, send } from "../state.js";
import { adopt, describe, editSel, line, plainLabel, rectOf, round, union, vp } from "../page.js";
import { dispatch } from "../sent.js";
import { C, EMPTY, MAX_CLASS, MAX_CSS, MAX_SHEET, MAX_TEXT, newBatch } from "./state.js";
import { elOf, stableSel } from "./stamps.js";
import { topProps, varsIn } from "./css.js";
import { applyAll, runAt } from "./apply.js";
import { commit, countEdits } from "./batch.js";
import { select } from "./select.js";
import { copyAround, dropInside } from "./copies.js";
import { drawBar, flash } from "./bar.js";
import { syncFields } from "./host.js";
import { hostEl } from "../mount.js";

// ── sending ─────────────────────────────────────────────────────────────────────────────────
const tidy = (e, selector = e.selector) => {
  const out = { selector, tag: e.tag, label: e.label };
  if (e.component) out.component = e.component;
  if (e.repeated) out.repeated = e.repeated;
  return out;
};
export const value = (s) => line(s).slice(0, 400);
/** How an element lays its children out, as a move's note says of the parent it moved into. */
const layoutOf = (cs) =>
  cs.display.includes("flex") ? (cs.flexDirection.startsWith("column") ? "flex-column" : "flex-row") : cs.display.includes("grid") ? "grid" : "block";

export function submitCanvas(background) {
  if (C.typeTimer) commit();
  if (S.pending) return;
  const B = C.draft.B;
  const entries = Object.values(B.els);
  const css = B.sheet.trim() ? B.sheet : "";
  if (!countEdits(B) && !css) return flash("Nothing to send yet: edit something first");
  if (css.length > MAX_SHEET || entries.some((e) => e.css.length > MAX_CSS || (e.cls && e.cls.to.length > MAX_CLASS)))
    return flash("Too long to send: shorten the text marked in the inspector");
  // (The host takes no longer text: sent as it is, the edit would be dropped there without a word.)
  if (B.ops.some((o) => o.kind === "text" && line(o.to).length > MAX_TEXT))
    return flash(`Too long to send: a text edit holds ${MAX_TEXT} characters at most. Double-click the text to shorten it`);
  const rss = [...new Set([...entries.map((e) => e.rs), ...B.ops.flatMap((o) => o.group ? o.group.map((g) => g.rs) : [o.rs])])];
  const els = rss.map(elOf).filter(Boolean);
  // The copies are the page's own only while the batch is on: outlined and in the crop, not targets.
  const copies = B.ops.filter((o) => o.kind === "duplicate").map((o) => C.copies.get(o.copy)).filter(Boolean);
  const props = new Map(entries.map((e) => [e.rs, topProps(e.css)]));
  // Elements the new rules match: only where nothing else says where the note is about.
  const matched = [];
  if (!els.length && C.draft.free)
    for (const r of [...C.draft.free.cssRules].slice(0, 20)) {
      const found = r.selectorText ? document.querySelectorAll(r.selectorText) : [];
      for (let i = 0; i < found.length && matched.length < 20; i++) if (found[i] !== hostEl) matched.push(found[i]);
    }
  // A text edit beside elements says which of the element's words: those after one of them, or
  // before the first. Which element that is, is read now, while the edit is on its run…
  const beside = new Map();
  for (const op of B.ops) {
    const el = op.kind === "text" && elOf(op.rs);
    if (!el) continue;
    const { runs, at } = runAt(el, op);
    const by = at >= 0 && runs.length > 1 && (at ? runs[at - 1] : runs[0]).end;
    if (by) beside.set(op, [at ? "textAfter" : "textBefore", by]);
  }
  // Measure with the batch switched off, then on: the note carries both sides.
  const measure = () => {
    const vals = new Map();
    for (const [rs, list] of props) {
      const el = elOf(rs);
      const cs = el && getComputedStyle(el);
      vals.set(rs, list.map((p) => (cs ? value(cs.getPropertyValue(p)) : "")));
    }
    return { vals, rects: [...els, ...copies, ...matched].map(rectOf) };
  };
  C.draft.id = "measuring";
  C.hide.add("measuring");
  applyAll();
  const before = measure();
  // Each element is reported under the selector it has now, read while the batch is off: the
  // page may have moved it since the edit was made, and its classes are the page's own here.
  const where = new Map();
  const locate = (x) => {
    const el = x && !where.has(x.rs) && elOf(x.rs);
    if (el) where.set(x.rs, editSel(el));
  };
  for (const e of entries) locate(e);
  for (const op of B.ops) {
    locate(op);
    locate(op.parent);
    locate(op.before);
    locate(op.into);
    if (Array.isArray(op.group)) for (const g of op.group) locate(g);
  }
  // …and how the container an element is moved into lays out its children, as the page has it
  // here (not as the batch's clone in it shows it), as a move's note says of its parent.
  const intoLayout = new Map();
  for (const op of B.ops) {
    const el = op.into && elOf(op.into.rs);
    const cs = el && getComputedStyle(el);
    if (cs) intoLayout.set(op, layoutOf(cs));
  }
  // …and its name here, as the code has it: not as this batch reworded it.
  for (const x of beside.values()) x[1] = line(plainLabel(x[1]));
  const sel = (x) => where.get(x.rs) || x.selector;
  C.hide.delete("measuring");
  applyAll();
  const after = measure();

  /** @type {any[]} */
  const edits = [], who = []; // (who: each edit's element, and its op if it has one)
  for (const e of entries) {
    if (e.css.trim())
      edits.push({ kind: "style", ...tidy(e, sel(e)), css: e.css,
        changes: props.get(e.rs).map((prop, i) => {
          // (and the page's variables it was set with: the agent is to use those, not the px)
          const tokens = varsIn(e.css, prop);
          return { prop, from: before.vals.get(e.rs)[i], to: after.vals.get(e.rs)[i], ...(tokens.length ? { tokens } : {}) };
        }) });
    if (e.cls) edits.push({ kind: "class", ...tidy(e, sel(e)), from: line(e.cls.from), to: line(e.cls.to) });
    while (who.length < edits.length) who.push({ rs: e.rs });
  }
  for (const op of B.ops) {
    who.push({ rs: op.rs, op });
    /** @type {any} */
    const out = { kind: op.kind, ...tidy(op, sel(op)) };
    if (op.kind === "duplicate") {
      // The four forms of a structural edit, all "duplicate": a copy (nothing more said), a wrap
      // of one element or of a group of them, an element moved into a container, a new empty div.
      if (op.wrap) {
        out.wrap = true;
        // (their metas, the edit's own first: the prompt names the group once, not the first twice)
        if (Array.isArray(op.group) && op.group.length > 1) out.group = op.group.map((g) => tidy(g, sel(g)));
      }
      if (op.into) out.into = { selector: sel(op.into), label: op.into.label || "", layout: intoLayout.get(op) || "block" };
      if (op.insert) out.insert = true;
    }
    if (op.kind === "text") {
      Object.assign(out, { from: line(op.from), to: line(op.to) });
      if (beside.has(op)) out[beside.get(op)[0]] = beside.get(op)[1];
    }
    if (op.kind === "move")
      Object.assign(out, {
        parent: { selector: sel(op.parent), label: op.parent.label, layout: op.parent.layout },
        fromIndex: op.fromIndex, toIndex: op.toIndex,
        before: op.before ? { selector: sel(op.before), label: op.before.label } : null,
      });
    edits.push(out);
  }
  // An edit made in a copy says which "duplicate" made it: in the code that element is still to
  // come. A copy an earlier note asked for is named by what it copies.
  const dupAt = new Map(who.flatMap((w, i) => (w.op && w.op.kind === "duplicate" ? [[w.op.copy, i]] : [])));
  const earlier = new Map(C.sent.flatMap((b) => b.B.ops.filter((o) => o.kind === "duplicate").map((o) => [o.copy, o])));
  const priorKind = (op) => op.insert ? "insert" : op.into ? "move" : op.wrap ? "wrap" : "copy";
  edits.forEach((x, i) => {
    // A newly inserted destination has no selector in the original code.
    if (x.into) {
      const dest = elOf(who[i].op.into.rs);
      const stamp = dest ? copyAround(dest) : who[i].op.into.rs;
      const by = dupAt.get(stamp);
      if (by !== undefined && by < i) x.into.createdBy = by;
      else if (earlier.has(stamp)) {
        const previous = earlier.get(stamp);
        x.into.priorKind = priorKind(previous);
        x.into.priorLabel = previous.label || "";
      }
      if (stamp && dest && dest !== C.copies.get(stamp)) x.into.nested = true;
    }
    const el = elOf(who[i].rs);
    const c = el ? copyAround(el) : "";
    const at = dupAt.get(c);
    if (at !== undefined && at !== i) x.copyOf = at;
    else if (earlier.has(c)) {
      x.inCopy = earlier.get(c).label || "";
      x.priorKind = priorKind(earlier.get(c));
    }
    else return;
    // (That edit's copy of the page's own element, in a new place: in a wrap's div, in the div a
    // note added, or moved into another container. The edit that made it says which.)
    const made = at !== undefined ? who[at].op : earlier.get(c);
    const root = el === C.copies.get(c); // (the div, or the node the edit moved, itself)
    if (x.kind === "duplicate") return; // the new operation has its own structural kind
    if (made.wrap) {
      x.wrap = true;
      if (root) x.wrapper = true;
    } else if (root && (made.into || made.insert)) x.wrapper = true; // (no copy: the node itself)
  });
  const seen = [...before.rects, ...after.rects].filter((r) => r.w > 0 && r.h > 0);
  const bounds = union(seen);
  const note = {
    id: `n_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    text: C.note.trim(),
    url: location.href,
    title: document.title,
    viewport: vp(),
    // Described as they are now, but under the selector they had before this batch's class edits.
    // (Not those in a copy: there is no such element in the code, and their edits say so.)
    targets: els.filter((el) => !copyAround(el)).map((el) => {
      const rs = stableSel(el);
      const known = B.els[rs] || B.ops.find((o) => o.rs === rs);
      return { ...describe(el), ...(known ? { selector: sel(known) } : {}) };
    }),
    area: null,
    strokes: [],
    bounds: bounds && round(bounds),
    time: Date.now(),
    ...(background ? { lane: /** @type {const} */ ("bg") } : {}),
    ...(edits.length ? { edits } : {}),
    ...(css ? { css } : {}),
  };
  // The batch stays applied under the note's id; a new empty draft takes its place.
  C.unsent = { id: note.id, snap: C.snap, past: C.past, future: C.future, note: C.note, sel: C.sel };
  C.draft.id = note.id;
  C.sent.push(C.draft);
  C.draft = { id: "draft", B: newBatch() };
  C.snap = EMPTY;
  C.past = [];
  C.future = [];
  C.note = "";
  S.quiet = note.id; // no "Sent" chip over the page: the host's footer says it
  select(null);
  // Outlines for the screenshot: the edited elements, wherever they are in each picture.
  S.sel = [...els.filter((_, i) => after.rects[i].w > 0 || before.rects[i].w > 0), ...copies.filter((n) => n.isConnected)];
  syncFields(true);
  drawBar();
  dispatch(note);
}

/** The host refused the note: its batch is the unsent one again, with its undo steps and its
 *  words, and the bar says why. Anything typed since (the Global box and the note field stay
 *  usable while the answer is awaited) is added to it, not lost. */
export function unsendCanvas(id, say) {
  const u = C.unsent;
  const i = C.sent.findIndex((b) => b.id === id);
  if (i < 0 || !u || u.id !== id) return flash(say); // another note's refusal: what is unsent stays
  C.unsent = null;
  if (C.typeTimer) commit();
  const b = C.sent.splice(i, 1)[0];
  const later = C.draft;
  C.hide.delete(id);
  for (const k of ["gen", "free"]) if (later[k]) adopt(later[k], false);
  b.id = "draft";
  b.seen = b.n = undefined;
  for (const rs in later.B.els) {
    const e = later.B.els[rs], old = b.B.els[rs];
    if (!old) b.B.els[rs] = e;
    else {
      if (e.css.trim()) old.css = old.css.trim() ? `${old.css}\n${e.css}` : e.css;
      if (e.cls) old.cls = { from: old.cls ? old.cls.from : e.cls.from, to: e.cls.to };
    }
  }
  b.B.ops.push(...later.B.ops);
  if (later.B.sheet.trim()) b.B.sheet = b.B.sheet.trim() ? `${b.B.sheet}\n${later.B.sheet}` : later.B.sheet;
  C.draft = b;
  C.snap = u.snap;
  C.past = u.past;
  C.future = u.future;
  C.note = [u.note, C.note].filter((w) => w.trim()).join(" ");
  S.sel = []; // the outlines that were for the screenshot
  commit(); // what was added since, if anything, is one more undo step
  select(u.sel && u.sel.isConnected ? u.sel : null);
  syncFields(true);
  flash(say);
}

/** The host took the note: its batch is no longer one to give back. */
export function finish() {
  C.unsent = null;
}

/** A sent batch is a preview until the agent is finished with its note. */
export function dropFinished() {
  let changed = false, lost = 0;
  C.sent = C.sent.filter((b) => {
    const p = S.pins.find((x) => x.id === b.id);
    if (p) b.seen = b.n = p.n || true;
    const over = p ? p.status === "done" || p.status === "failed" || p.status === "stopped" : b.seen;
    if (!over) return true;
    changed = true;
    // Its copies go with it: what the unsent batch did in them goes too (the agent's copy, if it
    // made one, is another element).
    const dups = b.B.ops.filter((o) => o.kind === "duplicate").map((o) => o.copy);
    const dropped = dups.length ? dropInside(dups) : 0;
    lost += dropped;
    C.hide.delete(b.id);
    for (const k of ["gen", "free"]) if (b[k]) adopt(b[k], false);
    // Done: the agent's own change is (or is about to be) in the page, so the class and text we
    // wrote are left for it to replace. Failed or stopped: they are put back (by applyAll).
    if (p && p.status === "done") {
      for (const rs in b.B.els) if (b.B.els[rs].cls) forget(rs, "cls");
      for (const op of b.B.ops) if (op.kind === "text") forget(op.rs, "text", op.run || 0);
    }
    // Say what just happened to the preview, for a few seconds, where the reviewer is looking.
    const name = typeof b.n === "number" ? `Note ${b.n}` : "Note";
    C.done = !p ? `${name} removed · preview removed` : p.status === "done" ? `${name} done · preview removed` : `${name} ${p.status} · edits put back`;
    if (dropped) C.done += ` · ${dropped === 1 ? "an edit" : `${dropped} edits`} made in its copy dropped`;
    clearTimeout(C.doneTimer);
    C.doneTimer = setTimeout(() => {
      C.done = "";
      drawBar();
    }, 4000);
    return false;
  });
  if (lost) {
    commit();
    syncFields(true);
  } else if (changed) applyAll();
  drawBar();
}

/** (Of an element's words, the one run: another batch's edit of another run keeps what it wrote.) */
function forget(rs, k, run) {
  const el = elOf(rs);
  const st = el && C.applied.get(el);
  if (!st) return;
  if (k !== "text") delete st[k];
  else if (st.text) {
    delete st.text[run];
    if (!Object.keys(st.text).length) delete st.text;
  }
}

export function showEdits(msg) {
  const b = C.sent.find((x) => x.id === msg.id);
  if (b) {
    if (msg.show === false) C.hide.add(b.id);
    else C.hide.delete(b.id);
    applyAll();
    // A host that never asks for them back must not leave the page without its chrome.
    clearTimeout(C.hideTimer);
    if (C.hide.size)
      C.hideTimer = setTimeout(() => {
        C.hide.clear();
        applyAll();
      }, 5000);
  }
  let told = false;
  const tell = () => {
    if (told) return;
    told = true;
    send({ type: "edits-shown", id: msg.id, show: msg.show });
  };
  requestAnimationFrame(() => requestAnimationFrame(tell));
  setTimeout(tell, 400); // frames may not come (a hidden window): the host waits a second at most
}

