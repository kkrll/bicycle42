// ── what the reviewer chose among the variants ──────────────────────────────────────────────
// Which option of a group shows, which are starred, which are removed, and what an undo takes
// back. By the group's id and the option's key, for the browser session: a reload or a framework
// that draws the wrapper anew loses nothing. The page's elements are never held here.
//
// A key alone does not say which design it is: a new round writes other designs under the same
// numbers. So a mark is kept with the label it was put on, and, from the moment a round is asked
// for, with a print of the option as it was then. When either differs, the mark is of a design
// that is gone, and goes with it.
const KEY = "b42-variants";
const UNDO_MAX = 20;

/** @typedef {{ label: string, starred?: boolean, removed?: boolean, print?: string }} Mark */
/** @typedef {{ op: "star" | "unstar" | "remove" | "restore", key: string, on: boolean, choice: string }} Step */
/** @typedef {{ choice: string, marks: Record<string, Mark>, undo: Step[], kept?: boolean }} GroupState */

/** @type {Map<string, GroupState>} */
const states = new Map();
// (No prototype: a key is the page's word, and may be "__proto__" or "constructor".)
const bare = () => Object.create(null);

try {
  for (const [id, v] of Object.entries(JSON.parse(sessionStorage.getItem(KEY) || "{}") || {})) {
    if (typeof v === "string") states.set(id, { choice: v, marks: bare(), undo: [] }); // (as an older version wrote it: the choice alone)
    else if (v && typeof v === "object" && typeof v.choice === "string")
      states.set(id, { choice: v.choice, marks: Object.assign(bare(), v.marks), undo: Array.isArray(v.undo) ? v.undo.filter((s) => s && typeof s === "object") : [], ...(v.kept ? { kept: true } : {}) });
  }
} catch {}

export function save() {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries(states)));
  } catch {}
}

/** @returns {GroupState} */
export function stateOf(id) {
  let st = states.get(id);
  if (!st) states.set(id, (st = { choice: "", marks: bare(), undo: [] }));
  return st;
}

export const isRemoved = (g, key) => !!stateOf(g.id).marks[key]?.removed;
/** Starred and there: a removed option keeps its star for when it comes back, and it does not count. */
export const isStarred = (g, key) => !!stateOf(g.id).marks[key]?.starred && !isRemoved(g, key);
export const visibleOf = (g) => g.options.filter((o) => !isRemoved(g, o.k));

/** What an option is made of: its tags, classes and words. Not its numbers (a clock, a counter)
 *  and not its attributes, which scripts and the layer itself write on. */
export function printOf(el) {
  let h = 5381;
  const add = (s) => {
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  };
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let left = 2000;
  for (let n = /** @type {any} */ (el); n && left--; n = walker.nextNode())
    add(n.nodeType === 1 ? `<${n.tagName} ${n.getAttribute("class") || ""}>` : n.data.replace(/[\d\s]+/g, " "));
  return h.toString(36);
}

// An option's print is kept until something in the option changes: a round is waited for while the
// rest of the page goes on changing, and an option may have thousands of nodes. Each is watched
// for what its print is made of, until the first change; the next print watches again.
/** @type {WeakMap<Element, { print: string, seen: MutationObserver }>} */
const prints = new WeakMap();
const WATCHED = { subtree: true, childList: true, characterData: true, attributeFilter: ["class"] };

function forgetPrint(el) {
  prints.get(el)?.seen.disconnect();
  prints.delete(el);
}

function keptPrint(el) {
  const was = prints.get(el);
  // (takeRecords: a change made just now, that the observer has not been told of yet.)
  if (was && !was.seen.takeRecords().length) return was.print;
  forgetPrint(el);
  const seen = new MutationObserver(() => forgetPrint(el));
  seen.observe(el, WATCHED);
  const print = printOf(el);
  prints.set(el, { print, seen });
  return print;
}

/** A group as it is on the page now: marks of designs that are gone go, and the choice is an
 *  option that can be shown. */
export function sync(g) {
  const st = stateOf(g.id);
  let changed = false;
  for (const o of g.options) {
    const m = st.marks[o.k];
    if (!m || (m.label === o.label && (m.print === undefined || m.print === keptPrint(o.el)))) continue;
    delete st.marks[o.k];
    forgetPrint(o.el);
    st.undo = st.undo.filter((s) => s.key !== o.k);
    changed = true;
  }
  let visible = visibleOf(g);
  if (!visible.length) { // (the page took away the ones that were left)
    for (const o of g.options) delete st.marks[o.k];
    st.undo = [];
    visible = g.options;
    changed = true;
  }
  if (!visible.some((o) => o.k === st.choice)) st.choice = visible[0].k;
  if (changed) save();
}

/** Star or remove an option, or take that back. The step can be undone. */
export function mark(g, o, what, on) {
  const st = stateOf(g.id);
  const m = (st.marks[o.k] ??= { label: o.label });
  if (!!m[what] === on) return;
  const op = what === "starred" ? (on ? "star" : "unstar") : on ? "remove" : "restore";
  st.undo.push({ op, key: o.k, on, choice: st.choice });
  if (st.undo.length > UNDO_MAX) st.undo.shift();
  if (what === "removed" && on && st.choice === o.k) {
    // The next one takes its place, or the one before when it was the last.
    const at = g.options.indexOf(o);
    const others = visibleOf(g).filter((x) => x !== o);
    st.choice = (others.find((x) => g.options.indexOf(x) > at) ?? others[others.length - 1]).k;
  }
  m[what] = on;
  save();
}

/** The last step that can be taken back, of an option that is still there. */
export const lastStep = (g) => [...stateOf(g.id).undo].reverse().find((s) => g.options.some((o) => o.k === s.key));

export function undo(g) {
  const step = lastStep(g);
  if (!step) return null;
  const st = stateOf(g.id);
  st.undo.splice(st.undo.lastIndexOf(step), 1);
  const m = st.marks[step.key];
  if (m) m[step.op === "star" || step.op === "unstar" ? "starred" : "removed"] = !step.on;
  // A removal moved the choice on: back to what was shown. (Undoing a restore may hide the one on show.)
  if (step.op === "remove") st.choice = step.choice;
  sync(g);
  save();
  return step;
}

/** A round was asked for: every option but the original and the starred is about to be another. */
export function asked(g) {
  const st = stateOf(g.id);
  for (const o of g.options) {
    const stays = o.k === "0" || isStarred(g, o.k);
    if (stays && !st.marks[o.k]) continue;
    /** @type {Mark} */
    const m = (st.marks[o.k] ??= { label: o.label });
    if (stays) {
      delete m.print;
      forgetPrint(o.el);
    } else m.print = keptPrint(o.el);
  }
  save();
}

/** The note that keeps one was sent: the group is on its way out. */
export function kept(id) {
  stateOf(id).kept = true;
  save();
}

/** Kept groups that have left the page: a later group of the same name starts fresh. */
export function forgetGone(groups) {
  let gone = false;
  for (const [id, st] of states)
    if (st.kept && !groups.some((g) => g.id === id)) gone = states.delete(id);
  if (gone) save();
}
