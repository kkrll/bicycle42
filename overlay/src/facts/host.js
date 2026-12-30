// ── "This page on this phone": the facts the host's pane shows ──────────────────────────────────
// A pane of the host's beside a phone's page, in a mode with no dock (Preview, Annotate): what the
// page is at the size it is shown at, each fact tied to its element (FactsView in
// ../../protocol-facts.ts). The layer draws no pane of its own for it; it works the facts out and
// does what the host's pane asks (FactsAct): mark every listed element on the page, or one kind
// of them, outline one more strongly, bring it into view, make it a note's selection. Only the
// facts pane asks (Preview, Annotate): beside Edit's and Motion's docks nothing is worked out.
//
// Nothing is worked out unless the pane asks: between its "view" and its "stop" (or the pane no
// longer hosted, or a new document) the page is looked at after it loads, when the window
// resizes, after it changed, and when something of it stopped animating (what an entry animation
// has not brought in yet is not there to tap: a look while it runs is of a page half arrived, and
// the animation's end is no change to the tree), at least SPACING ms apart and in idle time,
// MAX_ELS elements at most. A look that finds what the last one found sends nothing, and the
// next one waits twice as long, up to SLOW, until a look finds something new or the reviewer does
// something; a change of words alone waits SLOW from the start (onMutations says why). A scroll
// changes no fact: nothing is looked at and nothing sent. Review on or off: the outlines are the
// layer's (render.js asks `boxes`), the rest is reading the page.
// An outline of an element that scrolls with the document is drawn in the layer that does too
// (b42-marks): the compositor moves it with the page, in the same frame, and a scroll asks for no
// frame of the layer's. One in a scroller of its own, or fixed or sticky, is placed in the window
// in the frame after anything scrolls, as the other outlines are.
// A change the layer makes itself counts too when it is to the page's elements (canvas mode's
// edits: adopted rules no observer sees, so they say so, onRestyle).

import { S } from "../state.js";
import { line, onRestyle } from "../page.js";
import { hosted, onAct, onHosted, sendView } from "../panel.js";
import { kick } from "../render.js";
import { docHost, hostEl } from "../mount.js";
import { modeOn } from "../mode.js";
import { openCard } from "../notes/card.js";

/** The page is looked at again no sooner than this after the last look (ms). */
const SPACING = 400;
/** And no sooner than this while the looks find nothing new (each such look doubles the spacing,
 *  up to here), or after a change of words alone. */
const SLOW = 3200;
/** For this long after the reviewer did something, what changes is taken as its outcome. */
const ACTED_MS = 1000;
/** Elements looked at in one scan; a page with more says the scan was partial. */
const MAX_ELS = 4000;
/** A finger's size, CSS px (Apple's 44 pt). */
const TAP = 44;
/** Text a phone zooms into when its field takes focus (iOS: under 16 px). */
const ZOOM_PX = 16;
const MAX = { wide: 8, taps: 12, small: 8 };
const FLASH_MS = 1400;

/** Interactive elements: what a finger taps. */
const TAPPABLE = "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=menuitem],[role=menuitemcheckbox],[role=menuitemradio],[role=option],[role=combobox],[role=slider],[role=spinbutton]";
/** The tags TAPPABLE names by tag (its `[role=…]` names any tag): an element of another tag
 *  matches it only by its role, so the match itself is asked of the few that can match it — the
 *  rest of a page's four thousand elements are divs, spans and sections, and never do.
 *  (`localName`: the lower case name, in an HTML page and an XML one alike.) */
const TAP_TAGS = new Set(["a", "button", "input", "select", "textarea", "summary"]);
/** Fields whose text size decides whether iOS zooms. */
const TEXT_TYPES = new Set(["", "text", "email", "search", "tel", "url", "password", "number", "date", "datetime-local", "month", "time", "week"]);

const F = {
  want: false, // the host's pane is shown
  view: null, // the last view made
  timer: 0, idle: 0, last: -Infinity, // the next look, and when the last one was
  due: 0, gap: SPACING, // when the next look's timer fires; the spacing now (SPACING to SLOW)
  acted: -Infinity, // when the reviewer last did something
  obs: null, // the MutationObserver while wanted
  marks: false, // every listed element is marked on the page (the host's pane asks: "marks")
  kinds: new Map(), // the id of each listed element → its kind ("wide" | "taps" | "small")
  hover: null, hoverKind: "", // the element outlined for the pane's row under the pointer
  kind: "", // the kind whose elements are marked while the pointer is on its count ("kind")
  anchored: new Map(), // a listed element → it scrolls with the document (looked at once a look)
  loose: false, // an outline drawn last was placed in the window, not in the document's layer
  flash: null, flashKind: "", flashUntil: 0, flashTimer: 0, // the element shown ("show"), and until when
  ids: new WeakMap(), els: new Map(), n: 0, // element ↔ the number the host names it by
  ending: new WeakSet(), // the ends of scripts' animations already waited for (watchScripted)
};

function idOf(el) {
  let id = F.ids.get(el);
  if (!id) {
    F.ids.set(el, (id = ++F.n));
    F.els.set(id, new WeakRef(el));
    if (F.els.size > 5000) for (const [k, r] of F.els) if (!r.deref()?.isConnected) F.els.delete(k);
  }
  return id;
}
const elOfId = (id) => {
  const el = F.els.get(Number(id))?.deref();
  return el && el.isConnected ? el : null;
};

// ── what an element is called ───────────────────────────────────────────────────────────────
/** Its own words when they are few (a field's label, placeholder or value stand in), else tag.class. */
function labelOf(el) {
  const tag = el.tagName.toLowerCase();
  let text = el.getAttribute("aria-label") || "";
  if (!text && (tag === "input" || tag === "textarea")) text = el.getAttribute("placeholder") || (el.type === "submit" || el.type === "button" ? el.value : "") || "";
  if (!text && tag === "select") text = el.selectedOptions?.[0]?.text || "";
  if (!text && tag !== "input" && tag !== "textarea" && tag !== "select") text = el.textContent || "";
  if (!text) text = el.getAttribute("title") || el.querySelector?.("img[alt]")?.getAttribute("alt") || "";
  text = line(text);
  if (text && text.length <= 32) return text;
  const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/)[0] : "";
  const name = cls ? `${tag}.${cls}` : el.id ? `${tag}#${el.id}` : tag;
  return text && name === tag ? `${text.slice(0, 31)}…` : name;
}

const item = (el, detail) => ({ id: idOf(el), label: labelOf(el), detail });
const list = (all, max) => ({ items: all.slice(0, max), total: all.length });

// ── the look ────────────────────────────────────────────────────────────────────────────────
/** Shown at all: has a box, and is not hidden by visibility, opacity or content-visibility. */
const shown = (el, r) => r.width > 0 && r.height > 0 && (!el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true }));

/** A link inside a sentence: shown inline, with other words around it in its block. A finger
 *  can not be given 44 px there without breaking the text (WCAG 2.5.8 leaves it out too).
 *  `lengths` is one look's: how long each block's text is, read once however many links the
 *  block has (a hundred links in a paragraph each read all of it: the look took a hundred times
 *  as long as the text is). */
function inSentence(el, cs, lengths) {
  if (cs.display !== "inline") return false;
  let block = el.parentElement;
  while (block && getComputedStyle(block).display === "inline") block = block.parentElement;
  if (!block) return false;
  let all = lengths.get(block);
  if (all === undefined) lengths.set(block, (all = line(block.textContent).length));
  return all > line(el.textContent).length + 8;
}

/** What sticks out, what is too small to tap, what zooms: one walk of the document. */
function scan() {
  F.idle = 0;
  F.last = performance.now();
  if (!F.want || !document.body) return;
  const de = document.documentElement;
  const vw = de.clientWidth, sx = window.scrollX;
  /** @type {[Element, number][]} */
  const wide = [];
  const taps = [], small = [];
  let seen = 0, partial = false;
  /** @type {Map<Element, number>} */
  const lengths = new Map();
  // Depth first, with what the boxes above say: an element clipped by a box that fits (its
  // overflow is not visible) widens nothing; one whose parent already sticks out is that
  // parent's overflow, not a new one.
  /** @type {[Element, boolean, boolean][]} */
  const stack = [[document.body, false, false]];
  while (stack.length) {
    const [el, clipped, parentOut] = /** @type {[Element, boolean, boolean]} */ (stack.pop());
    if (el === hostEl) continue;
    if (++seen > MAX_ELS) {
      partial = true;
      break;
    }
    // The style before the box: an element that is not there has no box to read, and its
    // subtree is not looked at either (nothing in it is shown), so a hidden part of the page is
    // one element of this walk and no box read.
    const cs = getComputedStyle(el);
    if (cs.display === "none") continue;
    const r = el.getBoundingClientRect();
    const fixed = cs.position === "fixed";
    const out = !clipped && !fixed && r.width > 0 && r.right + sx > vw + 1;
    if (out && !parentOut) wide.push([el, Math.round(r.right + sx - vw)]);
    if ((TAP_TAGS.has(el.localName) || el.hasAttribute("role")) && el.matches(TAPPABLE) && shown(el, r)) {
      if ((r.width < TAP - 0.5 || r.height < TAP - 0.5) && !((el.tagName === "A" || el.getAttribute("role") === "link") && inSentence(el, cs, lengths)))
        taps.push(item(el, `${Math.round(r.width)} × ${Math.round(r.height)}`));
      const tag = el.tagName;
      if ((tag === "TEXTAREA" || tag === "SELECT" || (tag === "INPUT" && TEXT_TYPES.has((el.getAttribute("type") || "").toLowerCase()))) && parseFloat(cs.fontSize) < ZOOM_PX - 0.01)
        small.push(item(el, `${Math.round(parseFloat(cs.fontSize) * 10) / 10} px`));
    }
    // An element that stops what is inside it from widening the page.
    const clips = clipped || fixed || (cs.overflowX !== "visible" && !out);
    if (el.namespaceURI !== "http://www.w3.org/1999/xhtml") continue; // (an svg's inside is its drawing)
    const kids = el.children;
    for (let i = kids.length - 1; i >= 0; i--) stack.push([kids[i], clips, out]);
  }
  wide.sort((a, b) => b[1] - a[1]);
  const lists = {
    wide: list(wide.map(([el, px]) => item(el, `+${px} px`)), MAX.wide),
    taps: list(taps, MAX.taps),
    small: list(small, MAX.small),
  };
  F.kinds = new Map();
  for (const k of /** @type {const} */ (["wide", "taps", "small"])) for (const it of lists[k].items) if (!F.kinds.has(it.id)) F.kinds.set(it.id, k);
  /** @type {Record<string, any>} */
  const view = {
    viewport: { w: vw, h: window.innerHeight },
    doc: { w: Math.max(de.scrollWidth, document.body.scrollWidth), h: Math.max(de.scrollHeight, document.body.scrollHeight) },
    meta: !!document.querySelector('meta[name="viewport" i]'),
    partial,
    marks: F.marks,
    ...lists,
  };
  // What the look found the same as the last one is the last one's object: only a field that is
  // another object goes to the host (putView in ../panel.js), so a look that found nothing new
  // sends nothing, and one that found a button more sends the list it is in. Each field's
  // content is compared once, here.
  const was = /** @type {Record<string, any> | null} */ (F.view);
  let same = !!was;
  if (was)
    for (const k in view) {
      if (view[k] === was[k]) continue;
      if (typeof view[k] === "object" && JSON.stringify(view[k]) === JSON.stringify(was[k])) view[k] = was[k];
      else same = false;
    }
  // Nothing new: the page changes without its facts changing (a clock, a carousel, a spinner a
  // script turns), and the next look can wait twice as long. Something new: close again.
  F.gap = same ? Math.min(SLOW, F.gap * 2) : SPACING;
  F.view = same ? was : view;
  F.anchored = new Map();
  sendView("facts", F.view);
  if (F.marks) kick(); // (the marks are where the elements are now)
  watchScripted();
}

// ── what was still moving ───────────────────────────────────────────────────────────────────
// A CSS animation or a transition of the page's says when it ends (or is dropped), wherever on
// the page it is: the page is looked at again then. One that never ends says nothing, so a
// spinner asks for no look; the layer's own are in its shadow trees, and their ends stay there.
const ENDS = ["animationend", "animationcancel", "transitionend", "transitioncancel"];
const onEnd = () => later();
/** An animation a script started (element.animate) ends with no event on the page: each one
 *  there when the page is looked at is waited for by its promise, once. One started later, with
 *  no change to the page, is seen at the next look. */
function watchScripted() {
  for (const a of document.getAnimations()) {
    if ("animationName" in a || "transitionProperty" in a || a.playState === "finished" || a.playState === "idle") continue;
    const end = a.finished;
    if (F.ending.has(end)) continue;
    F.ending.add(end);
    end.then(onEnd, onEnd); // (cancelled: what it moved is back where it was)
  }
}

/** Look again: the spacing after the last look at the earliest (SLOW after it when `lazy`),
 *  when the page is idle. A look already waited for is brought forward, never put off. */
function later(lazy = false) {
  if (!F.want || F.idle) return;
  const due = F.last + (lazy ? SLOW : F.gap);
  if (F.timer) {
    if (due >= F.due) return;
    clearTimeout(F.timer);
  }
  F.due = due;
  F.timer = setTimeout(() => {
    F.timer = 0;
    F.idle = window.requestIdleCallback ? requestIdleCallback(scan, { timeout: 1000 }) : setTimeout(scan, 0);
  }, Math.max(50, due - performance.now()));
}
const soon = () => later();

/** The reviewer did something: asked the pane for something, or pressed, typed or turned the
 *  wheel on the page. What changes next is likely its outcome, so the looks are close again, and
 *  one that is waited for comes as soon as a close one would. */
function acted() {
  if (!F.want) return;
  F.acted = performance.now();
  F.gap = SPACING;
  if (F.timer) later();
}
const INPUTS = ["pointerdown", "keydown", "wheel"];

function stopLooking() {
  clearTimeout(F.timer);
  if (F.idle) (window.cancelIdleCallback || clearTimeout)(F.idle);
  F.timer = F.idle = 0;
}

// A change of the layer's own (its element, the attributes it sets on the page's root) is no
// change of the page's.
const ours = (r) => r.target === hostEl || (r.type === "childList" && [...r.addedNodes, ...r.removedNodes].every((n) => n === hostEl || n === docHost)) || (r.type === "attributes" && /^data-b42/.test(r.attributeName || ""));
// Which changes can wait. None can be left out: a fact is where an element is and how large, and
// any change can move one (a counter that goes from 9 to 10 is a character wider, and the button
// beside it a character narrower). But a change of words alone, a text node written to or text
// nodes put in and taken out (what `el.textContent = …` does), changes no fact except by that:
// no element comes or goes, no style, no attribute. It is the change a page makes all day without
// its layout moving (a clock, a counter, a price), so it waits the long spacing: the facts are at
// most SLOW behind such words, and a ticking page is looked at once in SLOW, not 2.5 times a
// second. Not so the words of a tap target or a field (they are its name in the list), of a style
// sheet (they are the page's styles: a dev server swaps a sheet's text), or any just after the
// reviewer did something (ACTED_MS: the outcome of a click is wanted now).
const NAMED = `${TAPPABLE},style`;
const words = (r) => {
  if (r.type === "characterData") return !r.target.parentElement?.closest(NAMED);
  if (r.type !== "childList") return false;
  for (const n of r.addedNodes) if (n.nodeType === 1) return false;
  for (const n of r.removedNodes) if (n.nodeType === 1) return false;
  return !(r.target.nodeType === 1 && /** @type {Element} */ (r.target).closest(NAMED));
};
const showing = () => !!(F.hover || F.flash || F.marks || F.kind);
function onMutations(records) {
  let page = false, lazy = true;
  for (const r of records) {
    if (ours(r)) continue;
    page = true;
    if (!words(r)) {
      lazy = false;
      break;
    }
  }
  if (!page) return;
  // The outlines are where the elements are in the next frame, whenever the next look is.
  if (showing()) kick();
  later(lazy && performance.now() - F.acted > ACTED_MS);
}
const onRestyled = () => F.want && later();
// A scroll changes no fact and sends nothing. An outline in the document's layer goes with the
// page on the compositor and needs no frame; one placed in the window (its element in a scroller
// of its own, or fixed or sticky) has to be placed again, whatever scrolled.
const onScroll = () => F.loose && kick();

function start() {
  if (F.want) return later();
  F.want = true;
  F.gap = SPACING;
  F.obs = new MutationObserver(onMutations);
  F.obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true });
  window.addEventListener("resize", soon, { passive: true });
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  for (const t of ENDS) window.addEventListener(t, onEnd, { capture: true, passive: true });
  for (const t of INPUTS) window.addEventListener(t, acted, { capture: true, passive: true });
  if (document.readyState !== "complete") window.addEventListener("load", soon, { once: true });
  // The first look at once (the pane is waiting for it), the next ones spaced.
  F.last = -Infinity;
  stopLooking();
  scan();
}

function stop() {
  const was = F.want;
  F.want = false;
  F.view = null;
  stopLooking();
  F.obs?.disconnect();
  F.obs = null;
  window.removeEventListener("resize", soon);
  window.removeEventListener("scroll", onScroll, { capture: true });
  for (const t of ENDS) window.removeEventListener(t, onEnd, { capture: true });
  for (const t of INPUTS) window.removeEventListener(t, acted, { capture: true });
  window.removeEventListener("load", soon);
  F.kinds = new Map();
  F.anchored = new Map();
  F.kind = "";
  outline(null);
  docHost.remove(); // (the layer that scrolls with the document: empty now, and none of the page's)
  if (was) sendView("facts", null);
}

// ── where an outline is drawn ───────────────────────────────────────────────────────────────
const fixedPos = (cs) => cs.position === "fixed" || cs.position === "sticky";
/** The element moves with the document's scroll and nothing else: neither it nor a box it is in
 *  is fixed or sticky or scrolls (or clips) on its own. Its outline can then be drawn in the layer
 *  that scrolls with the document. (The body counts as a scroller only when the root's overflow
 *  is not visible: else the body's overflow is the window's.) */
function anchored(el) {
  let a = F.anchored.get(el);
  if (a !== undefined) return a;
  a = !fixedPos(getComputedStyle(el));
  const de = document.documentElement;
  const rootClips = getComputedStyle(de).overflow !== "visible";
  for (let n = el.parentElement; a && n && n !== de; n = n.parentElement) {
    const cs = getComputedStyle(n);
    if (fixedPos(cs) || ((n !== document.body || rootClips) && (cs.overflowX !== "visible" || cs.overflowY !== "visible"))) a = false;
  }
  if (F.anchored.size > 200) F.anchored.clear();
  F.anchored.set(el, a);
  return a;
}

// ── the outline ────────────────────────────────────────────────────────────────────────────
function outline(el, kind = "") {
  if (el === F.hover) return;
  F.hover = el;
  F.hoverKind = kind;
  kick();
}

/** The layer's outlines for the pane (render.js): with marks on, a quiet one on each listed
 *  element in its kind's tone (`fx mk k-taps`); while the pointer is on a kind's count, that
 *  kind's, marks on or off (`fx mk lit k-taps`); the row under the pointer and the one just shown,
 *  strong (`fx k-taps`, `fx flash k-taps`). None in a note's screenshot. Each is [rect in the
 *  window, class, whether it scrolls with the document (`anchored`)]. */
export function boxes(capturing) {
  const marking = F.marks && F.want && F.view;
  F.loose = false;
  if (capturing || (!F.hover && !F.flash && !marking && !F.kind)) return null;
  const out = [];
  const flashing = F.flash && F.flash.isConnected && performance.now() < F.flashUntil ? F.flash : null;
  if (!flashing) F.flash = null;
  const put = (el, cls) => {
    if (!el || !el.isConnected) return;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return;
    const a = anchored(el);
    if (!a) F.loose = true;
    out.push([{ x: r.left, y: r.top, w: r.width, h: r.height }, cls, a]);
  };
  if (marking || F.kind)
    for (const [id, k] of F.kinds) {
      const lit = k === F.kind;
      if (!lit && !marking) continue;
      const el = elOfId(id);
      if (el && el !== F.hover && el !== flashing) put(el, lit ? `fx mk lit k-${k}` : `fx mk k-${k}`);
    }
  const kindOf = (el) => {
    const k = el === F.hover ? F.hoverKind : F.flashKind;
    return k ? ` k-${k}` : "";
  };
  if (flashing) put(flashing, `fx flash${kindOf(flashing)}`);
  if (F.hover && F.hover !== flashing) put(F.hover, `fx${kindOf(F.hover)}`);
  return out;
}

function show(el, kind = "") {
  el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  F.flash = el;
  F.flashKind = kind;
  F.flashUntil = performance.now() + FLASH_MS;
  clearTimeout(F.flashTimer);
  F.flashTimer = setTimeout(kick, FLASH_MS + 20); // the flash's end: drawn without it
  kick();
}

/** As a click on it in notes mode: the element is the note's selection and the card opens. */
function note(el) {
  if (!S.enabled || modeOn() !== "notes" || S.pending || S.drag) return;
  el.scrollIntoView({ block: "center", inline: "nearest" });
  outline(null);
  S.sel = [el];
  S.area = null;
  openCard();
}

/** Marks on or off: drawn (or taken away) at once, and the view says which. */
function setMarks(on) {
  if (on === F.marks) return;
  F.marks = on;
  kick();
  if (F.want && F.view) sendView("facts", (F.view = { ...F.view, marks: on }));
}

// ── what the host's pane asks ───────────────────────────────────────────────────────────────
function act(a) {
  acted();
  switch (a.type) {
    case "view":
      if (typeof a.marks === "boolean") setMarks(a.marks);
      return start();
    case "marks":
      return setMarks(!!a.on);
    case "stop":
      return stop();
    case "refresh":
      if (!F.want) return;
      stopLooking();
      return scan();
    case "kind": {
      const k = a.kind === "wide" || a.kind === "taps" || a.kind === "small" ? a.kind : "";
      if (k === F.kind) return;
      F.kind = k;
      return kick();
    }
    case "hover":
      return a.id === null || a.id === undefined ? outline(null) : outline(elOfId(a.id), F.kinds.get(Number(a.id)) || "");
    case "show": {
      const el = elOfId(a.id);
      return el && show(el, F.kinds.get(Number(a.id)) || "");
    }
    case "note": {
      const el = elOfId(a.id);
      return el && note(el);
    }
  }
}
onAct("facts", act);
onRestyle(onRestyled);

// A document starts with its pane not hosted; once it is, the host is told nothing is being
// worked out (a view of null), and a host whose pane is up asks again ("view"). Given back, the
// pane stops.
onHosted("facts", () => {
  if (!hosted("facts")) return stop();
  if (!F.want) sendView("facts", null);
});
