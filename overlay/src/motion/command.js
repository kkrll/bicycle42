// Motion mode, what a host's scripts may do: Code Mode's b42.motion. It lists what moves on the
// page and previews a duration, a delay or an easing of it, as the dock's own fields do: an
// unsent edit of the reviewer's, one undo step each, sent only when the reviewer sends it.
//
// What a script set is marked on what holds the timing (a use in M.use, a transition in M.tr, the
// open script's animation in M.ro) as `code`: { property: { was, is } }. `was` is what it took
// the place of, a reviewer's own edit perhaps, and is what reset puts back. The mark is part of
// that data, so undo, redo and the draft carry it; a field the reviewer changes after is theirs
// (disown in edit.js) and no reset touches it.
//
// A keyframe animation is changed where it is, open or not. A transition and a script's animation
// are changed only while open (as in the dock), so changing one opens it: not when that would lose
// something of the reviewer's.

import { S } from "../state.js";
import { cssName, M, mq, openScr, pathOf, readList, scan, scriptDirty, trDirty, useDirty, playsDirty, svOf } from "./model.js";
import { animOf, itemsOf, layout, openCss, openScript, openTransition, play, replay, reveal, running, scrolled, seek, still, syncTransition, useOf } from "./open.js";
import { commit, rows, setTiming, snapshot } from "./edit.js";
import { follow } from "./follow.js";
import { draw } from "./draw.js";

const PROPERTIES = ["duration", "delay", "easing"];
const MAX_KEY = 200, MAX_EASING = 200;
const MAX_MS = 600000; // as the dock's fields
const MAX_LISTED = 60;
/** The bytes of a list in an answer: a script may return 64 KB, and more than one answer. */
const MAX_BYTES = 40000;

// ── keys ─────────────────────────────────────────────────────────────────────────────────
// A key names an element (or an Animation object) by a number of ours, not by its path: a page
// that puts something in before it does not make the key another's. The mark in it is of this
// load of the page: a key kept over a reload names nothing.
/** @typedef {{ kind: "css" | "transition" | "script", el: any, name: string, anim?: any }} Ref */
const load = Math.random().toString(36).slice(2, 6).padEnd(4, "0");
/** @type {WeakMap<object, number>} */
const numbers = new WeakMap();
const names = new Map();
let last = 0;
const numberOf = (o) => numbers.get(o) || (numbers.set(o, ++last), last);
/** @param {Ref} r */
function keyOf(r) {
  if (r.kind === "script") return `s-${load}-${numberOf(r.anim)}`;
  if (r.kind === "transition") return `t-${load}-${numberOf(r.el)}`;
  if (!names.has(r.name)) names.set(r.name, names.size + 1);
  return `k-${load}-${numberOf(r.el)}-${names.get(r.name)}`;
}
/** What moves and can be told apart: one of each element's animations, the list's rows.
 *  @returns {Ref[]} */
const refs = () => rows().filter((r) => ["css", "transition", "script"].includes(r.kind) && r.els.length === 1 && r.els[0].isConnected)
  .map((r) => ({ kind: r.kind, el: r.els[0], name: r.kind === "css" ? r.name : r.kind === "script" ? r.anim.id || "animate()" : "transition", ...(r.kind === "script" ? { anim: r.anim } : {}) }));
/** @returns {Ref} */
function refOf(key) {
  if (typeof key !== "string" || !key || key.length > MAX_KEY) throw new Error("motion: the key must be one that motion.list() gives");
  const find = () => refs().find((r) => keyOf(r) === key);
  let r = find();
  if (!r) {
    scan(); // (it may have come since the page was last looked at)
    r = find();
  }
  if (!r) throw new Error("motion: nothing on the page has that key now. Call motion.list() again.");
  return r;
}

// ── reading ──────────────────────────────────────────────────────────────────────────────
/** @param {Ref} r */
function isOpen(r) {
  const o = M.open;
  if (!o || o.kind !== r.kind) return false;
  return r.kind === "script" ? M.held === r.anim : o.rs === pathOf(r.el) && (r.kind === "transition" || o.name === r.name);
}
/** What holds the timing as changed here, if anything does.
 *  @param {Ref} r */
function holder(r) {
  if (r.kind === "script") return isOpen(r) ? openScr() : null;
  return (r.kind === "css" ? M.use.get(`${pathOf(r.el)}|${r.name}`) : M.tr.get(pathOf(r.el))) || null;
}
/** One field of what holds a timing: a value, or a list of them (a transition's, one a property). */
const read = (h, what) => (h.items ? h.items.map((x) => x[what]) : h.timing[what]);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** A field as one value, as the dock says a transition's: the longest, the earliest, the first's. */
const one = (what, v) => (!Array.isArray(v) ? v : what === "duration" ? Math.max(...v) : what === "delay" ? Math.min(...v) : v[0]);
/** The timing now, as changed here or as the page has it: something `read` reads. Nothing is kept.
 *  @param {Ref} r */
function timingOf(r) {
  const h = holder(r);
  if (h) return h;
  if (r.kind === "transition") return { items: isOpen(r) ? M.ro.items : itemsOf(getComputedStyle(r.el)) };
  if (r.kind === "css") return { timing: readList(r.el).find((e) => e.name === r.name) || { duration: 0, delay: 0, easing: "ease" } };
  const t = r.anim.effect.getTiming();
  return { timing: { duration: +t.duration || 0, delay: +t.delay || 0, easing: t.easing } };
}
/** @param {Ref} r */
const playing = (r) => (r.kind === "script" ? r.anim : isOpen(r) ? animOf() : r.kind === "css" ? r.el.getAnimations().find((a) => a.animationName === r.name) : null) || null;

/** The page's own names, shortened: no control characters, and no addresses. */
const said = (s, max) => {
  const t = String(s).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069]/g, " ").trim();
  return /:\/\/|\bdata:/i.test(t) ? "(hidden)" : t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const shown = (what, v) => (what === "easing" ? said(one(what, v), MAX_EASING) : Math.round(+one(what, v) || 0));
function element(el) {
  const classes = (el.getAttribute("class") || "").split(/\s+/).filter(Boolean);
  return { tag: said(el.localName, 40), ...(el.id ? { id: said(el.id, 60) } : {}), classes: classes.slice(0, 4).map((c) => said(c, 40)) };
}
/** @param {Ref} r */
function moves(r, t) {
  const out = new Set();
  if (r.kind === "transition") for (const x of t.items) out.add(x.prop);
  else if (r.kind === "script") {
    for (const k of r.anim.effect.getKeyframes ? r.anim.effect.getKeyframes() : [])
      for (const p in k) if (!["offset", "computedOffset", "easing", "composite"].includes(p)) out.add(cssName(p));
  } else if (M.kf.has(r.name)) for (const f of M.kf.get(r.name).frames) for (const p in f.vals) out.add(p);
  else {
    const rule = M.scan.rules.get(r.name);
    for (const k of rule ? rule.cssRules : []) for (const p of k.style) out.add(p);
  }
  return [...out].slice(0, 8).map((p) => said(p, 40));
}
/** @param {Ref} r */
const named = (r) => ({ key: keyOf(r), kind: r.kind === "css" ? "keyframes" : r.kind, name: said(r.name, 64), element: element(r.el) });
/** @param {Ref} r */
function entry(r) {
  const t = timingOf(r), a = playing(r), h = holder(r), scroll = scrolled(a);
  const varies = PROPERTIES.filter((p) => t.items && t.items.some((x) => x[p] !== t.items[0][p]));
  return {
    ...named(r),
    selected: r.el === M.sel,
    open: isOpen(r),
    /** Unsent edits are on show, the reviewer's or a script's. */
    edited: r.kind === "css" ? useDirty(h) || playsDirty(h) : r.kind === "transition" ? trDirty(h) || svOf(pathOf(r.el)).length > 0 : !!h && scriptDirty(),
    playState: a ? a.playState : "idle",
    moves: moves(r, t),
    duration: shown("duration", read(t, "duration")),
    delay: shown("delay", read(t, "delay")),
    easing: shown("easing", read(t, "easing")),
    ...(varies.length ? { varies } : {}),
    ...(scroll ? { scroll } : {}),
  };
}
/** As many of `list` as an answer has room for, each made by `make`. */
function fit(list, make) {
  const out = [], size = new TextEncoder();
  let bytes = 0;
  for (const x of list) {
    if (out.length === MAX_LISTED) break;
    const v = make(x);
    bytes += size.encode(JSON.stringify(v)).length + 1;
    if (bytes > MAX_BYTES) break;
    out.push(v);
  }
  return out;
}
function listed() {
  scan();
  const all = refs();
  // (What the reviewer has selected first: a page with more than there is room for still says it.)
  const list = [...all.filter((r) => r.el === M.sel), ...all.filter((r) => r.el !== M.sel)];
  const animations = fit(list, entry);
  return { total: all.length, truncated: animations.length < all.length || M.scan.partial, perFrame: new Set([...M.suspects, ...M.drawn]).size, animations };
}

// ── what scripts have set ────────────────────────────────────────────────────────────────
/** The fields of `h` a script set that still say what it set. */
const mine = (h) => (h && h.code ? PROPERTIES.filter((p) => h.code[p] && same(h.code[p].is, read(h, p))) : []);
/** Everything a script changed and that is not sent: what holds it, and what it is of (null: its
 *  element is not on the page now). */
function previews() {
  /** @type {{ h: any, ref: Ref | null }[]} */
  const out = [];
  const add = (h, kind, el, name, anim) => mine(h).length && out.push({ h, ref: el && el.isConnected ? { kind, el, name, anim } : null });
  for (const u of M.use.values()) add(u, "css", mq(u.rs), u.name);
  for (const t of M.tr.values()) add(t, "transition", mq(t.rs), "transition");
  const sc = openScr();
  if (sc && M.held && M.held.effect) add(sc, "script", M.held.effect.target, M.held.id || "animate()", M.held);
  return out;
}
/** The page's own value of a field, or null when the page has none (an animation made here). */
function page(h, what) {
  if (!h.orig) return null;
  const orig = typeof h.orig === "string" ? JSON.parse(h.orig) : h.orig;
  return shown(what, Array.isArray(orig) ? orig.map((x) => x[what]) : orig[what]);
}
function diff() {
  const all = previews(), here = all.filter((x) => x.ref);
  const list = fit(here, ({ h, ref }) => ({
    ...named(/** @type {Ref} */ (ref)),
    changes: mine(h).map((p) => ({ property: p, page: page(h, p), from: shown(p, h.code[p].was), to: shown(p, h.code[p].is) })),
  }));
  return { total: all.length, truncated: list.length < here.length, gone: all.length - here.length, previews: list };
}

// ── changing ─────────────────────────────────────────────────────────────────────────────
/** Not while something is in the reviewer's hands: a drag, typing, a recording, a note on its way. */
function assertIdle() {
  if (S.pending || M.unsent) throw new Error("motion: wait for the note being sent");
  if (M.rec) throw new Error("motion: the reviewer is recording what starts a transition. Try again when they are done.");
  // (Typed and not done yet is on the page and not an undo step.) Left out: `base`, which changes
  // when a sent note is done, and the script's animation when the step is not of this reading of it.
  const is = (/** @type {string} */ text) => {
    const { kf, use, tr, sv, trig, sc } = JSON.parse(text || "{}");
    return { rest: JSON.stringify([kf, (use || []).map(([k, { base: _, ...u }]) => [k, u]), tr, sv, trig]), sc: sc || null };
  };
  const now = is(snapshot()), then = is(M.snap);
  const typed = now.rest !== then.rest || (now.sc && then.sc && now.sc.id === then.sc.id && !same(now.sc, then.sc));
  if (M.drag || typed || (M.view === "css" && M.cssWhy)) throw new Error("motion: the reviewer is editing now. Try again in a moment.");
}
/** Opens it in the dock, unless something of the reviewer's would go with what is open now.
 *  @param {Ref} r */
function open(r) {
  if (isOpen(r)) return false;
  if (scriptDirty()) throw new Error("motion: the open animation is a script's, and its unsent changes would be lost by opening another. Reset yours, or ask the reviewer to send or discard them.");
  if (M.open && M.note.trim()) throw new Error("motion: the reviewer is writing a note about the open animation. Ask them to send it or open the other one.");
  if (r.kind === "css") openCss(r.el, r.name);
  else if (r.kind === "transition") openTransition(r.el);
  else openScript(r.anim);
  if (!isOpen(r)) throw new Error("motion: it could not be opened. Call motion.list() again.");
  return true;
}
const noScroll = (r) => {
  if (scrolled(playing(r))) throw new Error("motion: it runs along a scroll, not along time, and cannot be timed or played here");
};
/** The value as it is kept: whole milliseconds, or one easing as the browser writes it. */
function valueFor(what, v) {
  if (what !== "easing") {
    const min = what === "delay" ? -MAX_MS : 0;
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > MAX_MS) throw new Error(`motion.set: ${what} takes milliseconds, a number from ${min} to ${MAX_MS}`);
    return Math.round(v) || 0; // (no -0)
  }
  const no = () => new Error(`motion.set: easing takes one CSS easing of up to ${MAX_EASING} characters: a keyword such as ease-out, cubic-bezier(), steps() or linear(), with plain numbers`);
  if (typeof v !== "string" || !v.trim() || v.length > MAX_EASING) throw no();
  const probe = document.createElement("i").style;
  probe.animationTimingFunction = v;
  const is = probe.animationTimingFunction; // ("" when it is not one; a bracket left open is closed)
  // One, and nothing the browser would work out later (var(), calc(), inherit).
  if (is.length > MAX_EASING || !/^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|(cubic-bezier|steps|linear)\([\w\s.,%+-]+\))$/.test(is)) throw no();
  if ((is.match(/[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/gi) || []).some((n) => Math.abs(Number(n)) > 1000)) throw no();
  return is;
}
function set(key, what, raw) {
  if (!PROPERTIES.includes(what)) throw new Error(`motion.set: the property is one of ${PROPERTIES.join(", ")}`);
  const value = valueFor(what, raw), r = refOf(key);
  assertIdle();
  noScroll(r);
  if (r.kind !== "css") open(r);
  const before = read(timingOf(r), what), from = shown(what, before);
  const answer = (changed) => ({ changed, property: what, from, to: shown(what, read(timingOf(r), what)), animation: entry(r) });
  if (what === "delay" ? one(what, before) === value : [before].flat().every((x) => x === value)) return answer(false);
  let h = holder(r);
  const prev = mine(h).includes(what) ? h.code[what] : null, was = prev ? prev.was : before;
  if (isOpen(r)) {
    if (!setTiming(what, String(value), false)) throw new Error(`motion.set: ${what} cannot be ${said(value, 60)} here`);
    // (A transition back at the page's timing is not kept; it is when that took a reviewer's edit away.)
    h = r.kind === "transition" ? M.tr.get(pathOf(r.el)) || { rs: pathOf(r.el), items: M.ro.items, orig: M.ro.orig } : holder(r);
  } else {
    h = useOf(r.el, r.name);
    if (!h) throw new Error("motion: the element does not play it any more. Call motion.list() again.");
    h.timing[what] = value;
  }
  const { [what]: _, ...code } = h.code || {}, is = read(h, what);
  if (!same(was, is)) code[what] = { was, is };
  mark(h, code);
  commit();
  if (r.kind === "transition") layout(); // (now, not once edits stop: Play may be next)
  return answer(true);
}
/** `code` is what scripts have set of `h`. A transition with nothing changed is not kept. */
function mark(h, code) {
  if (Object.keys(code).length) h.code = code;
  else delete h.code;
  if (!h.items) return;
  if (h.code || trDirty(h)) M.tr.set(h.rs, h);
  else M.tr.delete(h.rs);
}
function reset(key) {
  const only = key === undefined ? null : refOf(key);
  assertIdle();
  const all = previews().filter((x) => !only || (x.ref && keyOf(x.ref) === key));
  const done = all.map(({ h, ref }) => {
    const props = mine(h);
    for (const p of props) {
      const { was } = h.code[p];
      if (h.items) h.items.forEach((x, i) => (x[p] = was[i]));
      else h.timing[p] = was;
    }
    mark(h, {});
    return { ref, props };
  });
  if (done.length) {
    const stopped = !!M.open && M.open.kind !== "transition" && (animOf() || {}).playState === "paused";
    if (done.some((x) => x.ref && x.ref.kind === "transition" && isOpen(x.ref))) syncTransition();
    commit();
    if (stopped) seek(M.pos);
  }
  const here = done.filter((x) => x.ref), list = fit(here, ({ ref, props }) => ({ key: keyOf(/** @type {Ref} */ (ref)), properties: props }));
  return { changed: done.length > 0, total: done.length, truncated: list.length < here.length, gone: done.length - here.length, reset: list };
}
function playNow(key) {
  let r;
  if (key !== undefined) r = refOf(key);
  else {
    r = refs().find(isOpen);
    if (!r) throw new Error("motion.play: nothing that can be played is open. Pass a key from motion.list().");
  }
  assertIdle();
  noScroll(r);
  if (open(r)) reveal(r.el);
  if (r.kind === "transition" && (!M.ro.state || still())) {
    draw();
    throw new Error("motion.play: nothing on the page says what starts this transition, or it changes nothing. Ask the reviewer to add its trigger in Motion.");
  }
  M.loopAt = 0;
  if (animOf()) replay();
  else play();
  draw();
  return { playing: running(), animation: entry(r) };
}

/** One thing asked or done of what moves on the page, answered at once in plain JSON. `group` is
 *  the property that motion.set changes. What cannot be done throws, with words for the agent.
 *  @param {{ op: string, key?: string, group?: string, value?: unknown }} command
 *  @returns {any} */
export function motionCommand(command) {
  const { op, key, group, value } = command || {};
  if (!["motion.list", "motion.set", "motion.diff", "motion.reset", "motion.play"].includes(op)) throw new Error(`Unknown motion command: ${String(op).slice(0, 40)}`);
  if (op !== "motion.set" && (group !== undefined || value !== undefined)) throw new Error(`${op} takes no property or value`);
  if (key !== undefined && (op === "motion.list" || op === "motion.diff")) throw new Error(`${op} takes no key`);
  if (!M.on || !S.enabled) throw new Error("Motion is not open. Ask the reviewer to switch to Motion.");
  if (follow()) draw(); // (the page moved an edited element since the last frame)
  if (op === "motion.list") return listed();
  if (op === "motion.diff") return diff();
  if (op === "motion.set") return set(key, group, value);
  return op === "motion.reset" ? reset(key) : playNow(key);
}
