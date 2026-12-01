// Motion mode, opening and playing: what is open in the dock, and the page's own Animation
// object for it, played, paused and stopped at a frame.

import { adopt, BOOST } from "../page.js";
import { apply, clamp, fromApi, kfIs, M, mq, openScr, ours, parseKf, pathOf, r1, readList, scan, scriptDirty, serialize, splitTop, staged, svOf, toApi, trCss, trDirty } from "./model.js";
import { commit, nameProblem, snapshot } from "./edit.js";
import { draw, flash } from "./draw.js";
import { kick } from "../render.js";
import { statesOf, styleRules } from "./states.js";
import { restage } from "./stage.js";
import { revealing } from "./near.js";
import { openFrames, watch } from "./frames.js";
import { above, drop, isOn, keep, namedStates, parseTrigger, put, selOf, wears, wornBy } from "./trigger.js";
import { forgetRecording } from "./record.js";
import { openCanvas } from "./drawn.js";
import { ask, sourceFor, trace } from "./source.js";

// ── opening one ──────────────────────────────────────────────────────────────────────────
function baseFor(rs, el) {
  for (const u of M.use.values()) if (u.rs === rs) return u.base;
  return readList(el);
}
export function show(open) {
  // What was stopped at a frame to be looked at goes on from there: nothing stays frozen behind.
  if (shown && (!open || open.kind !== "transition" || shown.ro !== M.ro)) unpreview();
  // (A transition's preview is not resumed: it is ours, and goes; see unpreview.)
  const was = M.open && M.open.kind !== "transition" ? animOf() : null;
  if (M.rec && !(open && open.kind === "transition" && open.rs === M.rec.rs)) forgetRecording();
  if (was && was.playState === "paused" && !(open && M.open.kind === open.kind && M.open.rs === open.rs && M.open.name === open.name)) {
    was.playbackRate = 1;
    was.play();
  }
  if (M.ro && M.ro.on) M.ro.on = false;
  M.open = open;
  M.key = null;
  M.lanes = [];
  M.held = null;
  M.loopAt = 0;
  if (!open || open.kind === "css") M.ro = null;
  M.snap = snapshot();
  restage(); // (applies: the rules, and where the stage puts what is open now)
  draw();
}
export function openCss(el, nm) {
  const rs = pathOf(el);
  setSel(el);
  if (!M.kf.has(nm)) {
    const rule = M.scan.rules.get(nm);
    const live = el.getAnimations().find((a) => a.animationName === nm);
    if (!rule && !live) {
      // No keyframes by that name: a row drawn before they were renamed, or a name the page's CSS
      // plays and never declares. Opening it would make empty keyframes and attach them.
      const plays = readList(el).some((e) => e.name === nm);
      scan();
      setSel(el);
      show(null);
      if (plays) flash(`The page has no @keyframes ${nm}`);
      return;
    }
    const fr = rule ? parseKf(rule.cssText).frames || [] : fromApi(live.effect.getKeyframes());
    M.kf.set(nm, { name: nm, frames: fr, orig: serialize(nm, fr), isNew: false });
  }
  if (!useOf(el, nm)) return attach(el, nm);
  show({ kind: "css", rs, name: nm });
}
/** How an element plays an animation it has, as kept to be changed: read from the page the first
 *  time. null when it does not play it. */
export function useOf(el, nm) {
  const rs = pathOf(el), k = `${rs}|${nm}`;
  if (!M.use.has(k)) {
    const base = baseFor(rs, el), index = base.findIndex((e) => e.name === nm);
    if (index < 0) return null;
    const { name: _, ...timing } = base[index];
    M.use.set(k, { rs, name: nm, timing, orig: { ...timing }, plays: { how: "asnow", words: "" }, base, index, isNew: false });
  }
  return M.use.get(k);
}
/** Keyframes the element does not play yet: a new animation, or ones the page declares and nothing plays. */
function attach(el, nm, timing = { duration: 400, delay: 0, easing: "ease-out", count: "1", direction: "normal", fill: "both" }) {
  const rs = pathOf(el), base = baseFor(rs, el);
  const index = base.length + [...M.use.values()].filter((u) => u.rs === rs && u.isNew).length;
  M.use.set(`${rs}|${nm}`, { rs, name: nm, timing, orig: null, plays: { how: "load", words: "" }, base, index, isNew: true });
  setSel(el);
  show({ kind: "css", rs, name: nm });
  commit();
  seek(0);
  play();
}
/** New keyframes for the selected element: a fade up to start from, under a name that says it
 *  is new (not "fade-up-2", which reads as a copy of the page's own), ready to be renamed. */
export function newAnimation() {
  if (!M.sel) return;
  let nm = "new-animation";
  for (let i = 2; nameProblem(nm); i++) nm = `new-animation-${i}`;
  M.kf.set(nm, { name: nm, isNew: true, orig: "", frames: [{ at: 0, ease: "", vals: { opacity: "0", translate: "0 12px" } }, { at: 100, ease: "", vals: { opacity: "1", translate: "0 0" } }] });
  attach(M.sel, nm);
}
/** Every keyframes the selected element could play: the page's, and those made here. */
export const knownNames = () => [...new Set([...M.scan.rules.keys(), ...M.scan.anims.map((a) => a.name), ...M.kf.keys()])]
  .filter((n) => M.kf.has(n) || M.scan.rules.has(n)).sort();
/** Keyframes the page has, played by the selected element too: timed as the first element that
 *  plays them times them, or, when nothing plays them, once over 600ms. */
export function useKf(nm) {
  if (!M.sel) return;
  if (!M.kf.has(nm)) {
    const rule = M.scan.rules.get(nm);
    if (!rule) return;
    const fr = parseKf(rule.cssText).frames || [];
    M.kf.set(nm, { name: nm, frames: fr, orig: serialize(nm, fr), isNew: false });
  }
  const a = M.scan.anims.find((x) => x.name === nm), e = a && readList(a.els[0]).find((x) => x.name === nm);
  const { name: _, ...timing } = e || { duration: 600, delay: 0, easing: "ease-in-out", count: "1", direction: "normal", fill: "none" };
  attach(M.sel, nm, timing);
}
/** A script's animation as changed here, how it plays and its keyframes: written into the
 *  animation itself (there is no rule to write over), and taken out again when it is left unsent.
 *  What is as the page's script made it is not written, unless something else was written there
 *  before: then it is put back as the browser gave it, not as it is shown here (rounded). */
export function applyScript() {
  const a = M.held, sc = openScr();
  if (!sc || !a || !a.effect) return;
  const t = sc.timing, timed = JSON.stringify(t) !== sc.orig, keyed = kfIs(sc.frames) !== sc.origKf;
  try {
    if (timed) a.effect.updateTiming({ duration: +t.duration || 0, delay: +t.delay || 0, easing: t.easing, iterations: t.count === "infinite" ? Infinity : +t.count || 0, direction: t.direction, fill: t.fill });
    else if (sc.timed) a.effect.updateTiming(sc.raw.timing);
    sc.timed = timed;
  } catch {}
  try {
    if (keyed) a.effect.setKeyframes(toApi(sc.frames));
    else if (sc.keyed) a.effect.setKeyframes(sc.raw.frames);
    sc.keyed = keyed;
  } catch {}
}
let readings = 0;
/** A script's animation as it is now: how it plays and its keyframes as they are shown and
 *  changed here, what they were (to say what changed), and both as the browser gives them (`raw`,
 *  to put them back). `id` says which reading an undo step is of. */
export function readScript(a) {
  const t = a.effect.getTiming(), raw = a.effect.getKeyframes(), fr = fromApi(raw);
  // (One that adds to what is under it goes on adding.)
  fr.forEach((f, i) => {
    if (raw[i].composite && raw[i].composite !== "auto") f.composite = raw[i].composite;
  });
  const timing = { duration: +t.duration || 0, delay: t.delay, easing: t.easing, count: t.iterations === Infinity ? "infinite" : String(t.iterations), direction: t.direction, fill: t.fill === "auto" ? "none" : t.fill };
  return { id: ++readings, frames: fr, timing, orig: JSON.stringify(timing), origFrames: JSON.stringify(fr), origKf: kfIs(fr), raw: { timing: t, frames: raw }, timed: false, keyed: false };
}
/** Undo steps of a script's animation that is not open any more change nothing: they go. */
export function forgetSteps(id) {
  const of = `"sc":{"id":${id},`;
  if (![...M.past, ...M.future].some((s) => s.includes(of))) return;
  const rest = (s) => (({ kf, use, tr }) => JSON.stringify([kf, use, tr]))(JSON.parse(s)), now = rest(M.snap);
  for (const list of [M.past, M.future]) {
    list.splice(0, list.length, ...list.map((s) => (s.includes(of) ? JSON.stringify({ ...JSON.parse(s), sc: null }) : s)).filter((s, i, l) => !i || s !== l[i - 1]));
    while (list.length && rest(list[list.length - 1]) === now) list.pop();
  }
}
export function openScript(a) {
  if (openScr() && M.held === a) return draw(); // it is open already: what was changed of it stays
  const el = a.effect.target;
  setSel(el);
  M.ro = readScript(a);
  show({ kind: "script", rs: pathOf(el), name: a.id || "animate()" });
  M.held = a;
  // Where its animate() was called, when the page's side of us saw it (source.js).
  if (!sourceFor(a)) {
    const said = ask(el, `animate:${el.getAnimations().filter((x) => !(x instanceof CSSAnimation) && !(x instanceof CSSTransition)).indexOf(a)}`);
    if (said && typeof said.stack === "string") trace(a, said.stack, () => M.held === a && draw());
  }
}
/** A transition has no keyframes: two values per property and the state that switches them,
 *  found in the page's own rules (states.js). Playing it applies that state's declarations. How
 *  long, how late and how eased is the element's own, and may be changed (M.tr). */
export function openTransition(el) {
  const rs = pathOf(el), cs = getComputedStyle(el);
  setSel(el);
  // (Changed here and not sent: what was changed is what it is, and the page's is kept beside it.)
  const mine = M.tr.get(rs);
  const page = itemsOf(cs);
  const items = mine ? mine.items : page;
  const moves = (p) => items.some((x) => x.prop === "all" || x.prop === p || p.startsWith(`${x.prop}-`));
  unpreview();
  if (M.ro && M.ro.on) {
    // (What is on the page of the one that was open goes before this one is read.)
    M.ro.on = false;
    apply();
  }
  M.ro = { items, orig: mine ? mine.orig : JSON.stringify(page), moves, above: above(el), states: [], trigIs: "", svIs: "", state: null, vals: null, frames: [], laneEase: {}, total: 1, on: false };
  readStates(el, rs);
  setState(firstState(), el);
  show({ kind: "transition", rs, name: "transition" });
  park(1);
  restage(); // (show() staged it before there was a preview: its box is the preview's, at both ends)
  if (M.ro.jumps) flash(M.ro.jumps === "none" ? "No transition runs: from display:none it jumps in (it needs @starting-style). Shown at its end" : "No transition runs: it jumps to its end, shown here");
}
/** How long, how late and how eased each property an element transitions is, as its computed
 *  style says: with a state's rules on, that state's (the way in), else the element's own (the
 *  way back). A property that takes no time is kept when it waits first: `visibility 0s 300ms`
 *  is a step, the one that keeps a fading thing seen until it has faded. */
function itemsOf(cs) {
  const col = (p) => splitTop(cs.getPropertyValue(p));
  const props = col("transition-property"), dur = col("transition-duration"), del = col("transition-delay"), ease = col("transition-timing-function");
  const at = (list, i) => list[i % list.length];
  if (props.length === 1 && props[0] === "none") return [];
  return props.map((p, i) => ({ prop: p, duration: Math.round(parseFloat(at(dur, i)) * 1000) || 0, delay: Math.round(parseFloat(at(del, i)) * 1000) || 0, easing: at(ease, i) }))
    .filter((x) => x.duration > 0 || x.delay > 0);
}
/** The states of the open transition: those the page's rules say, and those the reviewer named (a
 *  named one is in the place of one found that is called the same). */
function readStates(el, rs) {
  const ro = M.ro, rules = styleRules(), named = namedStates(el, rs, ro.moves, rules);
  ro.states = [...statesOf(el, ro.moves, rules).filter((s) => !named.some((n) => n.label === s.label)).map((s) => wearable(el, s)), ...named];
  ro.trigIs = JSON.stringify(M.trig.get(rs) || []);
}
/** A state found as a class or an attribute of the element itself is put on it for real, as a
 *  named one is (trigger.js): then the page's own rules make of it what they do, @starting-style
 *  among them, which a rule of ours written for the element never matches. */
function wearable(el, s) {
  if (s.label.includes(" ") || s.label.endsWith("…") || !/^[.[]/.test(s.label)) return s;
  const t = parseTrigger(s.label);
  if (typeof t === "string" || !wears(t) || isOn(t, el)) return s;
  return { ...s, css: "", wear: { ...t, on: "" } };
}
/** The state looked at first: the one that is, else hover, else the first. */
const firstState = (want = "") => (M.ro.states.find((s) => s.label === want) || M.ro.states.find((s) => s.label === "hover") || M.ro.states[0] || { label: "" }).label;
/** What the reviewer says switches the open transition, typed (`.open`, `[data-state=open]`,
 *  `:hover`), on the element or the parent at `on`: a state of it, looked at at once. */
export function addTrigger(text, on) {
  const o = M.open, el = openEl();
  if (!o || o.kind !== "transition" || !M.ro || !el) return false;
  const t = parseTrigger(text);
  if (typeof t === "string") return flash(t);
  const at = on ? mq(on) : el;
  if (!at || (on && (at === el || !at.contains(el)))) return flash("That parent is not on the page any more");
  const label = keep(o.rs, { ...t, on: on || "", by: "named" });
  if (!label) return flash("Six triggers at most: take one away first");
  readStates(el, o.rs);
  setState(label, el);
  commit();
  if (still()) flash(`${label} changes nothing here: Play shows nothing, but the note will name it`);
  return true;
}
export function removeTrigger(label) {
  const o = M.open, el = openEl(), was = M.ro && M.ro.state ? M.ro.state.label : "";
  if (!o || o.kind !== "transition" || !M.ro || !el || !drop(o.rs, label)) return;
  M.sv.delete(`${o.rs}|${label}`);
  readStates(el, o.rs);
  setState(firstState(was), el);
  commit();
}
/** What a recording found to have started the open transition: the first of these changes that,
 *  tried, changes what ran; else those made to one element together (a class taken off and another
 *  put on). What it is called as a state, or "". */
export function addRecorded(changes, runs, after = "") {
  const o = M.open, el = openEl(), props = [...new Set(runs.map((r) => r.prop))];
  if (!el) return "";
  const read = () => props.map((p) => getComputedStyle(el).getPropertyValue(p)).join("|");
  const does = (t) => {
    const { from, to } = ends(el, { trigger: t, css: "" }, read);
    return from !== to;
  };
  const plain = ({ at: _, ...t }) => t;
  const worn = ["class", "attr"].flatMap((k) => changes.filter((c) => c.kind === k)).map(plain), seen = new Set(), tries = [];
  for (const t of worn) {
    const id = `${t.on}|${t.kind}|${t.name}`;
    if (seen.has(id)) continue; // (a nearer one of it is there)
    seen.add(id);
    tries.push(t);
  }
  let t = tries.slice(0, 8).find(does);
  for (const on of t ? [] : new Set(tries.map((x) => x.on))) {
    const [first, ...and] = tries.filter((x) => x.on === on).slice(0, 6);
    if (and.length && does({ ...first, and })) t = { ...first, and };
    if (t) break;
  }
  if (!t && changes.some((c) => c.kind === "style")) {
    const vals = {}, camel = (p) => (p.startsWith("--") ? p : p.replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
    for (const r of runs) if (r.kf && r.kf.length > 1) vals[r.prop] = [String(r.kf[0][camel(r.prop)]), String(r.kf[r.kf.length - 1][camel(r.prop)])];
    if (Object.keys(vals).length) t = { kind: "style", name: "style", on: "", vals };
  }
  const label = t ? keep(o.rs, { ...t, by: "recorded", ...(after ? { after } : {}) }) : "";
  if (!label) return "";
  readStates(el, o.rs);
  setState(label, el);
  return label;
}
/** The open state's two ends are the same. */
export const still = () => !!M.ro && !!M.ro.vals && !M.ro.jumps && laid().every((x) => M.ro.vals.from[x.prop] === M.ro.vals.to[x.prop]);
/** The state the open transition is looked at in: both ends of each property are read, now and
 *  with the state's declarations applied at once. */
export function setState(label, el = openEl()) {
  const ro = M.ro;
  if (!ro || !ro.states || !el) return;
  const rs = pathOf(el), state = ro.states.find((s) => s.label === label) || null;
  if (ro.on) {
    ro.on = false;
    apply();
  }
  ro.state = state;
  // (A trigger says nothing of its properties: which of all there are change is seen once it is on.)
  const t = state && state.trigger, at = t && wears(t) ? mq(t.on || rs) : null, look = at && ro.items.some((x) => x.prop === "all") ? everything : null;
  const read = () => (look ? look(el) : Object.fromEntries(laid().map((x) => [x.prop, getComputedStyle(el).getPropertyValue(x.prop)])));
  if (at) state.off = isOn(t, at); // (on now: the state is without it)
  if (t) state.sel = selOf(t, rs);
  if (state) ro.vals = ends(el, state, read);
  else {
    const now = read();
    ro.vals = { from: now, to: now };
  }
  if (look) state.props = differs(ro.vals.from, ro.vals.to);
  ro.svIs = JSON.stringify(svOf(rs));
  layout(el);
  park(1);
}
/** What `read` says of `el` now, and in the state. Nothing is left of it, and nothing moves for it. */
function ends(el, state, read) {
  unpreview(); // (what is read is the page's, not ours over it)
  const t = wornBy(state), rs = pathOf(el), at = wears(t) ? mq(t.on || rs) : null, probe = new CSSStyleSheet();
  // (What a trigger changes is not only the element: nothing anywhere may move.)
  // (Held by its properties only: how long, how late and how eased still come from the state's
  // rules, so what is read of it with the state on is the way in.)
  const held = holdCss(el, at);
  const hold = at ? held : `${rs}${BOOST}${BOOST} { transition-property: none !important; }`;
  let from = null, to = null, undo = null;
  const all = new CSSStyleSheet();
  try {
    all.replaceSync(held);
    adopt(all, true);
    lift(false);
    probe.replaceSync(hold);
    adopt(probe, true);
    from = read(); // (with the transition off: where it is, not where it is on its way from)
    if (at) undo = put(t, at);
    else probe.replaceSync(`${rs}${BOOST}${BOOST} { ${state.css}; transition-property: none !important; }`);
    to = read();
    // Back as it was with the transition still off, and only then is it allowed again: taken
    // away in one go, the element would run its transition back from the state it never was in.
  } catch {}
  if (undo) undo();
  try {
    probe.replaceSync(hold);
    getComputedStyle(el).opacity;
    if (at) document.getAnimations(); // (the whole page's styles, worked out while nothing may move)
  } catch {}
  adopt(probe, false);
  getComputedStyle(el).opacity;
  from = from ?? read();
  lift(true);
  getComputedStyle(el).opacity;
  document.getAnimations();
  adopt(all, false);
  return { from, to: to ?? from };
}
/** Every property of the element, as it is. */
function everything(el) {
  const cs = getComputedStyle(el), out = {};
  for (let i = 0; i < cs.length; i++) out[cs[i]] = cs.getPropertyValue(cs[i]);
  return out;
}
// Said twice (a logical name for the same side), worked out from another, or not moved between values.
const ECHO = /^(--|-webkit-|block-size|inline-size|(min|max)-(block|inline)-size|inset-|(margin|padding|border)-(block|inline)|border-(start|end)-|overflow-(block|inline)|perspective-origin|transform-origin|transition|animation|display$|content-visibility)/;
/** The properties that are not the same in both, without those that only follow the colour. */
function differs(from, to) {
  const all = Object.keys(from).filter((p) => from[p] !== to[p] && !ECHO.test(p));
  const ink = all.includes("color");
  return all.filter((p) => !(ink && p !== "color" && /color$/.test(p) && from[p] === from.color && to[p] === to.color)).slice(0, 12);
}
/** The properties the open transition has a lane for: `all` is those its state sets. */
export function laid() {
  const ro = M.ro;
  const set = ro.state ? ro.state.props.filter((p) => !p.startsWith("--")) : [];
  return ro.state ? ro.items.flatMap((x) => (x.prop === "all" ? set.map((p) => ({ ...x, prop: p })) : [x])) : ro.items;
}
/** The open transition's lanes, from how long and how late each property is; and what is played
 *  of it, made again (preview): every edit passes here. */
let later = 0, soon = false;
/** layout() for an edit: while edits come one after another (a drag), what is shown is the
 *  preview read before them, read again once they stop for a moment. */
export function relayout() {
  soon = true;
  try {
    layout();
  } finally {
    soon = false;
  }
}
export function layout(el = openEl()) {
  const ro = M.ro;
  if (!ro || !ro.vals) return;
  const was = ro.anim ? M.pos : 1;
  if (soon && shown && shown.ro === ro) {
    clearTimeout(later);
    later = setTimeout(() => {
      later = 0;
      if (M.ro === ro && M.open && M.open.kind === "transition") {
        layout(openEl());
        draw();
      }
    }, 160);
  } else {
    clearTimeout(later);
    later = 0;
    preview(el);
  }
  const list = laid(), { from, to } = ro.vals, mine = ro.state && M.sv.get(`${el ? pathOf(el) : M.open ? M.open.rs : ""}|${ro.state.label}`);
  const total = Math.max(1, ro.span || 0, ...list.map((x) => x.delay + x.duration));
  const fr = new Map(), laneEase = {};
  const put = (o, p, v) => ((fr.get(o) || fr.set(o, { at: o, ease: "", vals: {} }).get(o)).vals[p] = v);
  // Nothing changes it: no end is made up, only its timing is shown.
  if (ro.state && !still())
    for (const x of list) {
      // (One that takes no time waits, then steps: from the start, to where its wait ends. One the
      // page jumps, as it runs no transition, steps at once.)
      const jump = !!ro.jumps || !x.duration;
      put(r1(clamp((jump ? 0 : x.delay) / total, 0, 1) * 100), x.prop, from[x.prop] ?? "");
      put(r1(clamp((ro.jumps ? 0 : x.delay + x.duration) / total, 0, 1) * 100), x.prop, (mine && mine.vals[x.prop] ? mine.vals[x.prop].to : to[x.prop]) ?? "");
      laneEase[x.prop] = jump ? "steps(1, end)" : x.easing;
    }
  park(was);
  ro.frames = [...fr.values()].sort((a, b) => a.at - b.at);
  ro.laneEase = laneEase;
  ro.total = total;
}
/** After undo or redo: the open transition is what M.tr says now, or the page's again. */
export function syncTransition() {
  const o = M.open, ro = M.ro;
  if (!o || o.kind !== "transition" || !ro) return;
  const mine = M.tr.get(o.rs);
  ro.items = mine ? mine.items : JSON.parse(ro.orig);
  const el = openEl();
  if (!el) return layout();
  if (JSON.stringify(M.trig.get(o.rs) || []) === ro.trigIs) {
    if (!ro.state || JSON.stringify(svOf(o.rs)) === ro.svIs) return layout();
    // (A value of the state may be another: the page's end is read again without the one that was.)
    apply();
    return setState(ro.state.label, el);
  }
  // A trigger came back or went: it is looked at again, or what was looked at before it.
  const was = ro.states.map((s) => s.label);
  readStates(el, o.rs);
  const back = ro.states.find((s) => s.trigger && !was.includes(s.label));
  setState(firstState(back ? back.label : ro.state ? ro.state.label : ""), el);
}
/** The open script's animation as the page has it (or as it was last sent). */
export function resetScript() {
  const sc = openScr();
  if (!sc) return;
  sc.timing = JSON.parse(sc.orig);
  sc.frames = JSON.parse(sc.origFrames);
  applyScript();
}
export function setSel(el) {
  // A script's animation changed here and left unsent is as the page's script made it again.
  const sc = openScr();
  if (sc) {
    if (scriptDirty()) resetScript();
    forgetSteps(sc.id);
  }
  M.sel = el;
  M.selRs = el ? pathOf(el) : "";
}
/** A click on the page: the element, and with it the first thing that moves it. */
export function selectEl(el) {
  if (!el) {
    setSel(null);
    return show(null);
  }
  const names = readList(el);
  const script = M.scan.scripts.find((a) => a.effect.target === el);
  if (names.length) openCss(el, names[0].name);
  else if (script) openScript(script);
  else if (M.scan.transitions.includes(el)) openTransition(el);
  else if (M.suspects.has(el)) openFrames(el);
  else if (M.drawn.has(el)) openCanvas(el);
  else {
    setSel(el);
    show(null);
  }
}
/** Bring the element into view, and send a ring out from it: the way to find something small
 *  (a 12px spinner) after choosing it in the list. */
export function reveal(el) {
  if (!el || !el.isConnected) return;
  const r = el.getBoundingClientRect();
  if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) revealing(), el.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
  M.findUntil = performance.now() + 1400;
  kick();
}

// ── playing ──────────────────────────────────────────────────────────────────────────────
/** The element what is open is on. That is the selection, while it is in the page and its path
 *  is the open one's: then the page is not searched for it. Playing asks this several times a
 *  frame, and a search by a path of nth-of-type steps reads every sibling on the way down. */
export function openEl() {
  const o = M.open;
  if (!o) return null;
  return M.sel && M.sel.isConnected && M.selRs === o.rs ? M.sel : mq(o.rs);
}
/** The page's own Animation object for what is open. One that ended without holding its last
 *  frame is no longer listed by the element, but the object still plays: it is kept. */
export function animOf() {
  const o = M.open, el = openEl();
  if (!el) return null;
  if (o.kind === "transition") return M.ro && M.ro.anim && shown && shown.ro === M.ro ? M.ro.anim : null;
  if (o.kind === "script") return M.held;
  const a = el.getAnimations().find((x) => x.animationName === o.name);
  if (a) return (M.held = a);
  return M.held && M.held.effect && M.held.effect.target === el ? M.held : null;
}
/** Nothing to hold on to (it ended before it was opened): its animations start again, by
 *  switching them off and on in one go. */
function revive() {
  const o = M.open, el = openEl();
  if (el && o.kind === "transition" && M.ro && !M.rec) {
    // (Gone since: played on the page, or let go of. Its state goes off first.)
    if (M.ro.on) {
      M.ro.on = false;
      apply();
    }
    layout(el);
    return animOf();
  }
  if (!el || o.kind !== "css") return null;
  const off = new CSSStyleSheet();
  try {
    off.replaceSync(`${o.rs}${BOOST}${BOOST} { animation: none !important; }`);
    adopt(off, true);
    getComputedStyle(el).animationName;
  } catch {}
  adopt(off, false);
  getComputedStyle(el).animationName;
  return animOf();
}
/** It plays along a scroll, not along time: its place is a part of the scroll (a percentage),
 *  and a time in ms is refused by the browser. */
export const scrolled = (a) => !!a && !!a.timeline && typeof DocumentTimeline !== "undefined" && !(a.timeline instanceof DocumentTimeline);
/** Where in one run (0…1) the keyframes are at `p`: a script may ease the whole of it, which CSS
 *  does not (there each keyframe eases to the next). Looked for on an animation of nothing. */
function inTime(easing, p) {
  if (easing === "linear" || p <= 0 || p >= 1) return p;
  try {
    const fx = new KeyframeEffect(null, null, { duration: 1000, easing, fill: "both" }), a = new Animation(fx, document.timeline);
    a.pause();
    let from = 0, to = 1;
    for (let i = 0; i < 20; i++) {
      const mid = (from + to) / 2;
      a.currentTime = mid * 1000;
      if (fx.getComputedTiming().progress < p) from = mid;
      else to = mid;
    }
    a.cancel();
    return to;
  } catch {
    return p;
  }
}
const backward = (t) => t.direction === "reverse" || t.direction === "alternate-reverse";
const NO_STATE = "Nothing in the page’s CSS says what changes this: add what triggers it, or say in the note what it should do";
/** The animations played together with `a`: a transition's preview is one per element it moves. */
export const group = (a) => (shown && shown.anims.includes(a) ? shown.anims : [a]);
export function play() {
  if (M.open && M.open.kind === "frames") return watch(); // there is nothing to play: it is looked at again
  const a = animOf() || revive();
  if (!a) return M.open && M.open.kind === "transition" && M.ro && !M.ro.state ? flash(NO_STATE) : undefined;
  const again = a.playState === "finished";
  for (const b of group(a)) {
    b.playbackRate = M.rate;
    if (again) b.currentTime = 0;
    b.play();
  }
  kick();
}
/** From its start again (Loop). */
export function replay() {
  const a = animOf();
  if (!a) return;
  for (const b of group(a)) b.currentTime = 0;
  play();
}
export function pause() {
  const a = animOf();
  if (a) for (const b of group(a)) b.pause();
}
export const running = () => {
  if (!M.open) return false;
  const a = animOf();
  return !!a && a.playState === "running";
};
export const toggle = () => (running() ? pause() : play());
/** Show the frame at `p` (0…1 along the keyframes) and stay there. */
export function seek(p) {
  const a = animOf() || revive();
  M.pos = p = clamp(p, 0, 1);
  if (!a) return;
  if (M.open.kind === "script") p = inTime(a.effect.getTiming().easing, p);
  if (scrolled(a)) {
    try {
      a.pause();
      a.currentTime = /** @type {any} */ (CSS).percent(Math.min(backward(a.effect.getComputedTiming()) ? 1 - p : p, 0.99999) * 100);
    } catch {}
    return kick();
  }
  const t = a.effect.getComputedTiming(), dur = +t.duration || 0;
  a.pause();
  // Just short of the end: at the end itself an animation that does not hold its last frame shows nothing.
  a.currentTime = t.delay + Math.min(backward(t) ? 1 - p : p, 0.99999) * dur;
  for (const b of group(a)) if (b !== a) (b.pause(), (b.currentTime = a.currentTime));
  kick();
}
/** A transition on the page itself ("Play on page"): its state switched on or off for real, and
 *  the page runs it, its children and its scripts answering as they do. Not scrubbed: the
 *  preview goes meanwhile, and comes back at the next seek or Play. */
export function flip() {
  if (!M.ro || !M.open || M.open.kind !== "transition") return;
  if (M.rec) return flash("Recording: do it on the page, then Stop");
  if (!M.ro.state) return flash(NO_STATE);
  unpreview();
  M.ro.on = !M.ro.on;
  apply();
  const el = openEl();
  if (!el) return;
  getComputedStyle(el).opacity;
  // (A trigger moves more than the element: all of it at the speed chosen.)
  for (const a of M.worn ? M.worn.at.getAnimations({ subtree: true }) : el.getAnimations()) if (a instanceof CSSTransition) a.playbackRate = M.rate;
  kick();
}
export function position() {
  const o = M.open, el = openEl();
  if (!el) return null;
  const a = animOf();
  if (!a) return null;
  const p = a.effect.getComputedTiming().progress;
  return p === null ? null : p;
}
/** How far through its delay what is open is (0…1), while it waits to start (or is paused in its
 *  wait); null when it does not wait. */
export function waiting() {
  const o = M.open;
  if (!o) return null;
  const a = animOf();
  if (!a || !a.effect || scrolled(a) || (a.playState !== "running" && a.playState !== "paused")) return null;
  const t = a.effect.getComputedTiming(), at = +a.currentTime;
  return t.delay > 0 && at >= 0 && at < t.delay ? at / t.delay : null;
}
/** What was paused to be looked at plays again, and nothing is switched on for it: leaving
 *  motion mode leaves the page moving as it does (with the unsent edits). */
export function letGo() {
  forgetRecording();
  unpreview(); // (ours, not the page's: it goes, it is not played on)
  const a = animOf();
  if (a && a.playState === "paused") {
    a.playbackRate = 1;
    a.play();
  }
  if (!M.ro || !M.ro.on) return;
  // The state goes off, a trigger with it, and what runs back for it is at its end at once: the
  // page is used, or its screenshot taken, as it was.
  const before = new Set(document.getAnimations());
  M.ro.on = false;
  apply();
  for (const x of document.getAnimations()) if (x instanceof CSSTransition && !before.has(x)) x.finish();
}

// ── a transition, played as an animation ─────────────────────────────────────────────────
// A transition has no Animation until it runs, and once it runs it goes to its end and is gone:
// nothing to stop at a frame. So it is run once for real and copied: its state is put on (a
// class or an attribute worn, else the state's rules), everything it starts on the page is
// paused, stopped at a frame every few ms and read, then cancelled, and the state is taken off
// with nothing allowed to run back. What was read becomes one paused animation of ours per
// element it moved, which is scrubbed, played and looped as a CSS animation is. It is the
// browser's own motion, not two ends we interpolate: height to auto, a turn past 180°, a
// `visibility 0s 300ms` guard, display:none and @starting-style are as the page plays them. The
// page hears the transition start once, as it would from one real interaction, and none of the
// scrubbing.

/** The preview shown now: { ro, anims } (the transition it is of, and its animations). */
let shown = /** @type {null | { ro: any, anims: Animation[] }} */ (null);
/** The preview goes from the page: cancelled, never played on (it is not the page's). */
export function unpreview() {
  if (!shown) return;
  const s = shown;
  shown = null;
  s.ro.anim = null;
  // (Held meanwhile: the page would otherwise run a transition from the frame it was stopped at.)
  const hold = new CSSStyleSheet(), at = s.anims[0] && s.anims[0].effect ? /** @type {any} */ (s.anims[0].effect).target : null;
  try {
    hold.replaceSync(holdCss(at));
    adopt(hold, true);
  } catch {}
  for (const a of s.anims) {
    try {
      a.cancel();
    } catch {}
  }
  for (const a of s.anims) if (a.effect && /** @type {any} */ (a.effect).target) getComputedStyle(/** @type {any} */ (a.effect).target).opacity;
  document.getAnimations();
  adopt(hold, false);
}
const STEP = 16, MOST = 180; // a reading every 16ms, and at most this many
const SHOWS = ["display", "visibility", "content-visibility"]; // whether it is there, which a transition may switch
const camel = (p) => (p.startsWith("--") ? p : p === "float" ? "cssFloat" : p.replace(/-([a-z])/g, (_, c) => c.toUpperCase()));
const HOLD = `*${BOOST}, *${BOOST}::before, *${BOOST}::after { transition-property: none !important; }`;
/** HOLD, but not over a transition the page is running now elsewhere (outside `el` and `at`):
 *  `transition-property: none` would cancel it, and it would jump to its end. */
function holdCss(el, at = null) {
  const away = new Set();
  for (const a of document.getAnimations()) {
    const t = a instanceof CSSTransition && a.playState === "running" && !ours.has(a) && a.effect ? /** @type {any} */ (a.effect).target : null;
    if (!t || (el && el.contains(t)) || (at && at.contains(t))) continue;
    try {
      away.add(pathOf(t));
    } catch {}
  }
  if (!away.size) return HOLD;
  const not = `:not(${[...away].join(", ")})`;
  return `*${BOOST}${not}, *${BOOST}${not}::before, *${BOOST}${not}::after { transition-property: none !important; }`;
}
/** The stage's rules off (`on` false) or back: what the page says of the element is read without
 *  them (they show it and hide the rest, its own visibility with it). Only while HOLD is on, so
 *  that nothing on the page runs a transition for what they change. */
function lift(on) {
  if (on ? !M.reading : M.reading || !staged()) return;
  M.reading = !on;
  apply();
}
/** The open state put on the page for real, its own transition timing with it. Gives back what
 *  takes it off again. */
function stateOn(el, state, probe) {
  const t = wornBy(state), rs = pathOf(el), at = t ? mq(t.on || rs) : null;
  if (at) return put(t, at);
  const s = M.sv.get(`${rs}|${state.label}`), mine = M.tr.get(rs);
  const decls = [state.css, ...(s ? Object.entries(s.vals).map(([p, v]) => `${p}: ${v.to}`) : []), ...(trDirty(mine) ? [`transition: ${trCss(mine.items)}`] : [])];
  probe.replaceSync(`${rs}${BOOST}${BOOST} { ${decls.filter(Boolean).join("; ")} }`);
  return null;
}
/** The open transition's preview, made again from the page: see above. Its way in is how long,
 *  how late and how eased the state's rules say (not the element's own, which is its way back):
 *  the lanes are of it, unless the timing was changed here. */
function preview(el) {
  unpreview();
  const ro = M.ro, st = ro && ro.state;
  ro.span = 0;
  if (!el || !st || ro.on || M.rec || !M.on) return;
  apply(); // (the edits are on the page first: what is read is the page with them)
  const hold = new CSSStyleSheet(), probe = new CSSStyleSheet();
  const settle = () => {
    getComputedStyle(el).opacity;
    document.getAnimations(); // (the whole page's styles, worked out now)
  };
  const groups = new Map(); // what it moves: an element, or one of its ::before and ::after
  let undo = null, ts = /** @type {any[]} */ ([]), n = 0, span = 0, enter = null, end = null, held = HOLD;
  ro.jumps = false;
  try {
    // What runs now ends where it is going, so that the state goes on from the element at rest.
    held = holdCss(el, wornBy(st) ? mq(wornBy(st).on || pathOf(el)) : null);
    hold.replaceSync(held);
    adopt(hold, true);
    lift(false);
    settle();
    adopt(hold, false);
    settle();
    const before = new Set(document.getAnimations());
    adopt(probe, true);
    undo = stateOn(el, st, probe);
    settle();
    enter = itemsOf(getComputedStyle(el));
    ts = document.getAnimations().filter((a) => a instanceof CSSTransition && !before.has(a) && a.effect && /** @type {any} */ (a.effect).target);
    for (const a of ts) a.pause();
    // No transition runs for the element itself (from display:none without @starting-style, a
    // transition of nothing that changes): the page jumps to its end, which is shown as it is.
    if (!ts.some((a) => a.effect.target === el && !a.effect.pseudoElement)) {
      const cs = getComputedStyle(el), props = new Set([...SHOWS, ...Object.keys((ro.vals && ro.vals.to) || {})]);
      end = {};
      for (const p of props) end[p] = cs.getPropertyValue(p);
    }
    span = Math.max(0, ...ts.map((a) => {
      const t = a.effect.getComputedTiming();
      return (+t.delay || 0) + (+t.activeDuration || 0);
    }));
    for (const a of ts) {
      const fx = a.effect, id = fx.pseudoElement || "";
      const g = [...groups.values()].find((x) => x.el === fx.target && x.pseudo === id) || { el: fx.target, pseudo: id, props: new Set(SHOWS), moved: new Set(), frames: [] };
      groups.set(g, g);
      g.props.add(a.transitionProperty);
      g.moved.add(a.transitionProperty);
    }
    // (A large group is read less often: every reading works out the whole page's styles again.)
    n = span > 0 ? clamp(Math.ceil(span / STEP), 2, groups.size > 24 ? 12 : MOST) : 0;
    for (let i = 0; n && i <= n; i++) {
      for (const a of ts) a.currentTime = (i / n) * span;
      for (const g of groups.values()) {
        const cs = getComputedStyle(g.el, g.pseudo || null), f = {};
        for (const p of g.props) f[p] = cs.getPropertyValue(p);
        g.frames.push(f);
      }
    }
  } catch {}
  for (const a of ts) {
    try {
      a.cancel();
    } catch {}
  }
  // Back as it was with the transitions held, and only then allowed again (as in ends()).
  try {
    hold.replaceSync(held);
    adopt(hold, true);
    settle();
  } catch {}
  if (undo) undo();
  adopt(probe, false);
  lift(true);
  settle();
  adopt(hold, false);
  settle();
  if (enter && !trDirty(M.tr.get(pathOf(el))) && enter.length) {
    ro.items = enter;
    ro.orig = JSON.stringify(enter);
  }
  const anims = [];
  // The end it jumps to, held over the whole of the way in (or a moment), when it differs from now.
  const rest = end && getComputedStyle(el), wasNone = !!rest && rest.display === "none"; // (live: read before ours goes on)
  if (end && Object.keys(end).some((p) => end[p] !== rest.getPropertyValue(p))) {
    const total = Math.max(span, ...ro.items.map((x) => (+x.delay || 0) + (+x.duration || 0)), 1);
    const k = Object.fromEntries(Object.entries(end).filter(([, v]) => v).map(([p, v]) => [camel(p), v]));
    try {
      const a = el.animate([k, k], { duration: total, fill: "both" });
      a.pause();
      ours.add(a);
      anims.push(a);
      ro.jumps = wasNone ? "none" : "end";
      span = Math.max(span, total);
    } catch {}
  }
  if (!n && !anims.length) return;
  for (const g of n ? groups.values() : []) {
    const rest = getComputedStyle(g.el, g.pseudo || null), hid = rest.display === "none"; // (read now: it is live, and ours goes on next)
    // (Whether it is there only when a frame says otherwise than the page does now.)
    const keep = [...g.props].filter((p) => g.moved.has(p) || g.frames.some((f) => f[p] !== rest.getPropertyValue(p)));
    const kf = g.frames.map((f, i) => {
      const k = { offset: i / n };
      for (const p of keep) if (f[p]) k[camel(p)] = f[p];
      return k;
    });
    try {
      const a = g.el.animate(kf, { duration: span, fill: "both", easing: "linear", ...(g.pseudo ? { pseudoElement: g.pseudo } : {}) });
      a.pause();
      ours.add(a);
      anims.push(a);
    } catch {}
    // Entering from display:none, it starts where its @starting-style says, not as it rests.
    if (g.el === el && !g.pseudo && hid && ro.vals) for (const p of g.moved) if (p in ro.vals.from && g.frames[0][p]) ro.vals.from[p] = g.frames[0][p];
  }
  if (!anims.length) return;
  ro.anims = anims;
  ro.anim = anims.find((a) => a.effect.target === el && !a.effect.pseudoElement) || anims[0];
  ro.span = span;
  shown = { ro, anims };
}
/** The preview stopped at `p` (1: the state on, which is where a modal, a toast or a drawer is
 *  seen; at 0 they are not). */
function park(p) {
  if (!shown) return;
  M.pos = p = clamp(p, 0, 1);
  for (const a of shown.anims) {
    a.pause();
    a.currentTime = p * shown.ro.span;
  }
  kick();
}
