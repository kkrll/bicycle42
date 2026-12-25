import { isMac, S } from "./state.js";
import { icon, ICONS } from "./ui.js";
import { describe, rectOf } from "./page.js";
import { colours } from "./audit.js";
import { submit } from "./notes/submit.js";
import * as Notes from "./notes/api.js";
import { active, kick, pool } from "./render.js";
import { drawCompare } from "./variant-compare.js";
import * as Saved from "./variant-state.js";
import * as Rounds from "./variant-rounds.js";
import * as Canvas from "./canvas/api.js";
import * as Motion from "./motion/api.js";
import * as Hover from "./hover.js";
import { hostEl, treeVersion, variantsEl, variantStyle } from "./mount.js";

// ── variants ────────────────────────────────────────────────────────────────────────────────
// The /variants template asks the agent to render every option as siblings in one wrapper:
//   <div data-b42-variants="hero-cta">
//     <a data-b42-variant="0" data-b42-label="current">…</a>
//     <a data-b42-variant="1" data-b42-label="softer">…</a> …
// The page has no switching code. This layer hides all but the chosen one with a style rule
// (no attribute is written, so a framework re-render can't undo it), draws a small switcher
// at the foot of the viewport, and "Keep" starts a /keep note that tells the agent to delete the rest.
// A group with data-b42-kind="states" (from /show-states) is one component in each of its states,
// not options to choose from: its bar steps through states, and "Done" starts a /done note that
// takes the scaffolding away. Nothing is kept.
// What the reviewer chose, starred and removed is in variant-state.js. The panel's buttons and the
// host's commands do the same things through variantCommand().
// A new round starts in place. Compare is opened from the panel and follows later saves.
const V = {
  groups: [], version: -1, theme: "", accent: "", css: "",
  compare: "", // the id of the group whose options are all on show, side by side (variant-compare.js)
  capturing: false,
  keeping: null, // { id, el, key, label, sent }: the choice a /keep note is open or on its way for
};

// The accent drawn on the page (selection outlines) has to show on the page's own background:
// a dark olive on a light page, pale yellow on a dark one. The card and its chips are always dark.
const colour = colours(); // (a background as Chromium writes it back: rgb(), but oklch() and color() too)
function pageAccent() {
  for (const el of [document.body, document.documentElement]) {
    const c = el && colour(getComputedStyle(el).backgroundColor);
    if (c && c[3] > 0.5) return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] < 110 ? "#fffaa0" : "#3b4d22";
  }
  return "#3b4d22";
}

/** What a page's dark mode is usually switched by: the root's and the body's class and style.
 *  Strings read, nothing computed, so it can be looked at every frame. */
function themeKey() {
  const h = document.documentElement;
  const b = document.body;
  return `${h.className}|${h.getAttribute("style")}|${h.getAttribute("data-theme")}|${b ? `${b.className}|${b.getAttribute("style")}` : ""}`;
}

function scanVariants() {
  // The accent again when the theme may have flipped, or elements came or went.
  const theme = themeKey();
  if (theme !== V.theme || V.version !== treeVersion) {
    V.theme = theme;
    const accent = pageAccent();
    if (accent !== V.accent) {
      hostEl.style.setProperty("--pa", (V.accent = accent));
      hostEl.style.setProperty("--pat", accent === "#fffaa0" ? "#171717" : "#ffffff"); // words on the accent
    }
  }
  // Only when elements came or went (a text that changes is no new group), or when a label did:
  // a hot reload may write a new round into the elements that are there.
  if (V.version === treeVersion && !V.groups.some((g) => g.options.some((o) => (o.el.getAttribute("data-b42-label") || "") !== o.label))) return;
  V.version = treeVersion;
  V.groups = [...document.querySelectorAll("[data-b42-variants]")].slice(0, 12).map((el) => {
    const id = el.getAttribute("data-b42-variants") || "";
    const options = [...el.children]
      .filter((c) => c.hasAttribute("data-b42-variant"))
      .map((c) => ({ k: c.getAttribute("data-b42-variant") || "", label: c.getAttribute("data-b42-label") || "", el: c }));
    return { id, el, options, round: el.getAttribute("data-b42-round") || "", states: el.getAttribute("data-b42-kind") === "states" };
  }).filter((g) => g.id && g.options.length > 1);
  Saved.forgetGone(V.groups);
  for (const g of V.groups) Saved.sync(g);
  if (V.compare && !comparable(V.groups.find((g) => g.id === V.compare))) V.compare = "";
}

/** The rule that hides the options: all but the chosen one, and in the group being compared only
 *  the removed ones. A capture is always of the one on show. */
function writeRule() {
  let css = "";
  for (const g of V.groups) {
    const wrapper = `[data-b42-variants="${CSS.escape(g.id)}"]`;
    const one = (k) => `[data-b42-variant="${CSS.escape(k)}"]`;
    if (g.id === V.compare && !V.capturing) {
      for (const o of g.options) if (Saved.isRemoved(g, o.k)) css += `${wrapper} > ${one(o.k)} { display: none !important; }\n`;
    } else css += `${wrapper} > [data-b42-variant]:not(${one(Saved.stateOf(g.id).choice)}) { display: none !important; }\n`;
  }
  if (css !== V.css) {
    V.css = css;
    variantStyle.textContent = css;
  }
}

/** Shown now, and drawn on the next frame: with review off too, where active() asks for nothing. */
function changed() {
  writeRule();
  active();
  kick();
}

// ── commands ────────────────────────────────────────────────────────────────────────────────
/** Why a group cannot be compared, or "" when it can. */
function whyNotCompare(g) {
  if (!g) return "There is no such group";
  if (g.states) return "States are looked through, not compared";
  if (Saved.visibleOf(g).length < 2) return "Only one variant is left";
  // (The rule goes by the id: the other copy would show all of its options too, in the page.)
  if (V.groups.filter((x) => x.id === g.id).length > 1) return `Two groups on the page are called ${g.id}`;
  return "";
}
const comparable = (g) => !whyNotCompare(g);
const comparedGroup = () => (V.compare && V.groups.find((g) => g.id === V.compare && g.el.isConnected)) || null;

const entry = (g, o) => ({
  group: g.id,
  key: o.k,
  label: o.label,
  starred: Saved.isStarred(g, o.k),
  removed: Saved.isRemoved(g, o.k),
  original: !g.states && o.k === "0",
  selected: o.k === Saved.stateOf(g.id).choice,
});

/** The reviewer is mid-note or mid-edit, or holds a hover: nothing opens over that by itself. */
const occupied = () => !!(S.card || S.pending || S.drag) || Notes.hasDraft() || Canvas.busy() || Motion.busy() || Hover.holding();

function openCompare(g) {
  V.compare = g.id;
  current = g.el;
  currentId = g.id;
}

/** Show the first new option once. Later saves and reloads respect the reviewer's choice.
 *  Restore Compare only if the reviewer opened it during this round. */
function followRounds() {
  for (const g of V.groups) {
    const r = Rounds.roundOf(g);
    if (!r || r.state === "closed" || V.compare === g.id || !g.el.isConnected || !comparable(g)) continue;
    if (V.compare) Rounds.set(r, "closed", g.id);
    else if (!occupied()) {
      if (r.state === "open") {
        if (Rounds.isLive(r)) openCompare(g);
        continue;
      }
      const first = Saved.visibleOf(g).find((o) => o.k !== "0" && !Saved.isStarred(g, o.k));
      if (!first) continue;
      current = g.el;
      currentId = g.id;
      Saved.stateOf(g.id).choice = first.k;
      Saved.save();
      Rounds.set(r, "closed", g.id);
    }
  }
}

/** One thing done with the page's variants, at once, by the panel, the comparison or the host.
 *  Without a group it is the one in hand; without a key, the option on show. What comes back is
 *  plain JSON: groups and list an array, compare { group, comparing }, the rest the option it was
 *  done to. What cannot be done throws, with words for the reviewer.
 *  `reviewer`: it was pressed, and not asked for by the agent, which may not open a comparison
 *  the reviewer closed while it works on that round ({ comparing: false, closed: true }).
 *  @param {{ op: string, group?: string, key?: string, value?: boolean | string | number }} command
 *  @returns {any} */
export function variantCommand(command, reviewer = false) {
  const { op: request, group, key, value } = command || {};
  // /show-states shares the markup and switcher, but a script asking for a
  // state must never change a design variant with the same number.
  const states = typeof request === "string" && request.startsWith("states.");
  const op = states ? request.slice(7) : request;
  if (states && !["groups", "list", "show", "inspect"].includes(op)) throw new Error("Unknown states command");
  if (value !== undefined && typeof value !== "boolean") throw new Error("value is true or false");
  if (!hostEl) throw new Error("The page is not ready");
  scanVariants();
  const here = V.groups.filter((g) => g.el.isConnected && (!states || g.states));
  const inHand = groupInHand(here);
  if (op === "groups") {
    return here.filter((g, i) => here.findIndex((x) => x.id === g.id) === i).map((g) => ({
      group: g.id,
      kind: g.states ? "states" : "variants",
      current: g.id === inHand?.id,
      selected: Saved.stateOf(g.id).choice,
      comparing: g.id === V.compare,
      count: Saved.visibleOf(g).length,
      removed: g.options.length - Saved.visibleOf(g).length,
    }));
  }
  if (!["list", "show", "star", "unstar", "remove", "restore", "undo", "inspect", "compare"].includes(op)) throw new Error(`Unknown variants command: ${String(op).slice(0, 40)}`);
  const g = group === undefined ? inHand : inHand?.id === group ? inHand : here.find((x) => x.id === group);
  if (!g && states) throw new Error(group === undefined ? "There are no /show-states groups on this page" : "No such /show-states group");
  if (!g) throw new Error(group === undefined ? "There are no variants on this page" : `No variants group is called ${String(group).slice(0, 80)}`);
  if (op === "list") return g.options.map((o) => entry(g, o));

  const pick = (k) => {
    const o = g.options.find((x) => x.k === String(k));
    if (!o) throw new Error(`${g.id} has no variant ${String(k).slice(0, 40)}`);
    return o;
  };
  if (key === undefined && (op === "show" || op === "restore")) throw new Error(`${op} needs the variant's key`);
  const o = op === "undo" || op === "compare" ? null : pick(key ?? Saved.stateOf(g.id).choice);
  if (op === "inspect") {
    const el = o.el, cs = getComputedStyle(el);
    // Hidden options have zero dimensions. Distinguish those from a measured fit.
    const rendered = el.getClientRects().length > 0;
    const overflow = rendered && cs.display !== "inline" ? {
      x: Math.max(0, el.scrollWidth - el.clientWidth),
      y: Math.max(0, el.scrollHeight - el.clientHeight),
      overflowX: cs.overflowX, overflowY: cs.overflowY,
    } : null;
    return { ...entry(g, o), ...describe(el), rendered, overflow };
  }

  if (g.states && op !== "show") throw new Error(op === "compare" ? whyNotCompare(g) : "These are states, not variants to choose from");
  // The picture being taken, and an open note about this group, are of what is on show.
  if (S.pending || V.capturing) throw new Error("Wait for the note being sent");
  const on = value ?? true;
  if (op !== "star" && op !== "unstar" && !(op === "compare" && !on) && S.enabled && S.card && S.sel.some((el) => g.el.contains(el))) throw new Error("Finish the open note first");

  if (op === "compare") {
    if (on) {
      const why = whyNotCompare(g);
      if (why) throw new Error(why);
      const round = reviewer ? undefined : Rounds.workedOn(g);
      if (round && V.compare !== g.id) {
        if (round.state === "closed" || V.compare) return { group: g.id, comparing: false, closed: true };
        if (occupied()) throw new Error("The reviewer is in the middle of something on the page");
        if (round.state !== "open") return { group: g.id, comparing: false, closed: true };
      }
      if (reviewer) {
        const other = comparedGroup();
        if (other && other !== g) Rounds.reviewed(other, "closed");
        Rounds.reviewed(g, "open");
      } else if (round) Rounds.set(round, "open", g.id);
      openCompare(g);
    } else if (V.compare === g.id) {
      V.compare = "";
      Rounds.reviewed(g, "closed");
    }
    changed();
    return { group: g.id, comparing: V.compare === g.id };
  }
  let done = o;
  if (op === "show") {
    if (Saved.isRemoved(g, o.k)) throw new Error(`Variant ${o.k} is removed: restore it first`);
    Saved.stateOf(g.id).choice = o.k;
    Saved.save();
  } else if (op === "star" || op === "unstar") {
    const star = op === "star" && on;
    if (o.k === "0") throw new Error("The original is always kept");
    if (Saved.isRemoved(g, o.k)) throw new Error(`Variant ${o.k} is removed: restore it first`);
    if (star && !Saved.isStarred(g, o.k) && pinned(g).length >= 5) throw new Error("Five are starred already");
    Saved.mark(g, o, "starred", star);
  } else if (op === "remove") {
    if (o.k === "0") throw new Error("The original cannot be removed");
    if (!Saved.isRemoved(g, o.k) && Saved.visibleOf(g).length < 2) throw new Error("The last variant cannot be removed");
    Saved.mark(g, o, "removed", true);
  } else if (op === "restore") {
    Saved.mark(g, o, "removed", false);
  } else {
    const step = Saved.undo(g);
    if (!step) throw new Error("Nothing to undo");
    done = pick(step.key);
  }
  if (V.compare && !comparable(comparedGroup())) V.compare = "";
  changed();
  return entry(g, done);
}

const reviewerCommand = (command) => variantCommand(command, true);

/** A button's command, for its own group. What cannot be done now is a disabled button already. */
function press(g, op, more = {}) {
  try {
    reviewerCommand({ op, group: g.id, ...more });
  } catch {
    active(); // (the page changed under the pointer: the panel is drawn as things are)
  }
}

/** Undo only in the group being compared or shown in the panel. */
export function undoVariant() {
  const g = comparedGroup() || (S.enabled && variantsEl?.querySelector(".vbar") && groupInHand(V.groups));
  if (!g || g.states || S.pending || S.card || V.capturing || !Saved.lastStep(g)) return false;
  press(g, "undo");
  return true;
}

function chooseVariant(g, step) {
  const all = Saved.visibleOf(g);
  const i = all.findIndex((o) => o.k === Saved.stateOf(g.id).choice);
  press(g, "show", { key: all[(i + step + all.length) % all.length].k });
}

/** A button's group as the page has it now: a hot reload may have come since the panel was drawn. */
function fresh(was) {
  scanVariants();
  const here = V.groups.filter((g) => g.el.isConnected);
  return here.find((g) => g.el === was.el) ?? here.find((g) => g.id === was.id);
}

function keepVariant(was) {
  const g = fresh(was);
  if (!g) return active();
  const o = g.options.find((x) => x.k === Saved.stateOf(g.id).choice);
  if (!o || S.pending || S.card || Notes.hasDraft()) return;
  V.compare = ""; // the note's outline and picture are of the one that is kept
  Rounds.reviewed(g, "closed");
  S.sel = [g.el];
  S.area = null;
  S.strokes = [];
  if (g.states) {
    Notes.setTemplate(S.templates.some((t) => t.name === "done") ? "done" : null);
    Notes.textarea.value = `${S.template ? "" : "Remove "}the states of ${g.id}${S.template ? "" : " and their mock data"}`;
    Notes.openCard();
    return;
  }
  V.keeping = { id: g.id, el: g.el, key: o.k, label: o.label, sent: false };
  Notes.setTemplate(S.templates.some((t) => t.name === "keep") ? "keep" : null);
  Notes.textarea.value = `${S.template ? "" : "Keep "}variant ${o.k}${o.k !== "0" && o.label && o.label.length <= 48 ? ` (${o.label})` : ""} of ${g.id}${S.template ? "" : ", delete the others"}`;
  Notes.openCard();
}

/** A /keep card stays open while the agent saves more options. The page may have drawn the group's
 *  wrapper anew: the note is about the one that is there now. */
function followWrapper(k) {
  if (k.el.isConnected || !S.sel.includes(k.el)) return;
  const g = V.groups.find((x) => x.id === k.id && x.el.isConnected);
  if (!g) return;
  S.sel = S.sel.map((el) => (el === k.el ? g.el : el));
  k.el = g.el;
}

/** Just before a /keep note goes: why it cannot, or "" with the option it names on show, for the
 *  picture. (One typed by hand, or moved to another element, names what the reviewer says.) */
export function readyKeep() {
  const k = V.keeping;
  if (!k || !S.sel.includes(k.el)) return "";
  scanVariants();
  followWrapper(k);
  // A framework may reuse the same node for a different group without a tree mutation.
  if (k.el.getAttribute("data-b42-variants") !== k.id || k.el.getAttribute("data-b42-kind") === "states")
    return "This group changed. Press Esc and choose again";
  const g = V.groups.find((x) => x.el === k.el && x.el.isConnected);
  const o = g?.options.find((x) => x.k === k.key);
  if (!g || !o) return `Variant ${k.key} is not on the page now. Try again, or choose another`.slice(0, 80);
  if (o.label !== k.label) return `Variant ${k.key} was replaced meanwhile. Press esc and choose again`.slice(0, 80);
  if (Saved.stateOf(g.id).choice !== k.key) {
    Saved.stateOf(g.id).choice = k.key;
    Saved.save();
  }
  return "";
}

/** The Keep button's words are about one group, and what is selected now is not in it. */
export const keepMoved = () => !!V.keeping && !S.sel.every((el) => V.keeping.el.contains(el));

/** After every draw while a /keep note is open or on its way: once it was sent, what was starred
 *  and removed is forgotten as the group leaves the page. A note closed with Esc keeps it all. */
function followKeep() {
  const k = V.keeping;
  if (!k) return;
  followWrapper(k);
  if (S.pending) k.sent = true;
  else if (S.card) k.sent = false; // (still being written, or refused and open again)
  else {
    V.keeping = null;
    if (k.sent) Saved.kept(k.id);
  }
}

/** The shortlist: starred, not removed, and not the original, which every round keeps. */
function pinned(g) {
  return g.options.filter((o) => o.k !== "0" && Saved.isStarred(g, o.k)).map((o) => o.k);
}

function moreVariants(was) {
  if (S.pending || S.card || Notes.hasDraft()) return;
  const g = fresh(was);
  if (!g) return active();
  const pins = pinned(g);
  const count = 5 - pins.length;
  if (count < 1) return;
  S.sel = [g.el];
  Notes.setTemplate(null);
  // Keep the history entry short. The app supplies the detailed instructions.
  const group = /^[\w-]{1,80}$/.test(g.id) ? ` for ${g.id}` : "";
  // (Keys are the page's words: only numbers go in the note.)
  const numbers = (keys) => keys.filter((k) => /^\d{1,2}$/.test(k)).map((k) => "#" + k).join(", ");
  const kept = numbers(pins);
  const discarded = numbers(g.options.filter((o) => Saved.isRemoved(g, o.k)).map((o) => o.k));
  Notes.textarea.value = `Keep the original${kept ? " and " + kept : ""}. Make ${count} new variant${count === 1 ? "" : "s"}${group}.${discarded ? ` Discarded: ${discarded}.` : ""}`;
  Saved.asked(g); // a removed one stays out of sight until another design is in its place
  submit(false, "variant-round");
}

// One panel for every group, fixed to the foot of the viewport and of one width: nothing in it
// follows the variant on show, so the arrows stay under the pointer while its size, place and
// label change. With several groups a head row names the one in hand and steps between them.
let current = null; // the group in hand: its wrapper element
let currentId = "";

// Icons of this panel only, drawn as ui.js draws the layer's.
const GLYPHS = {
  compare: '<rect x="2.2" y="3" width="4.6" height="10" rx="1"/><rect x="9.2" y="3" width="4.6" height="10" rx="1"/>',
  trash: '<path d="M2.8 4.5h10.4M6.2 4.5V3h3.6v1.5M4.2 4.5l.6 8.5h6.4l.6-8.5M6.8 7v3.6M9.2 7v3.6"/>',
};
const glyph = (name) => icon("x").replace(ICONS.x, GLYPHS[name]);

/** The group in hand among these: the one last stepped to, else the first in view, else the first. */
function groupInHand(groups) {
  return groups.find((g) => g.el === current) ??
    groups.find((g) => g.id === currentId) ?? // the page drew its wrapper anew
    groups.find((g) => {
      const r = rectOf(g.el);
      return r.y + r.h > 0 && r.y < window.innerHeight && r.x + r.w > 0 && r.x < window.innerWidth;
    }) ?? groups[0];
}

function makeVariantBar() {
  const bar = /** @type {any} */ (document.createElement("div")); // (it carries its groups, as _groups and _group)
  bar.className = "vbar";
  bar.setAttribute("role", "group");
  const button = (cls, text, title, run) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    if (GLYPHS[text]) b.innerHTML = glyph(text);
    else if (ICONS[text]) b.innerHTML = icon(text);
    else b.textContent = text;
    b.title = title;
    b.setAttribute("aria-label", title);
    b.addEventListener("click", () => bar._group && run(bar._group));
    return b;
  };
  const span = (cls) => Object.assign(document.createElement("span"), { className: cls });
  const stepGroup = (step) => {
    const all = bar._groups || [];
    const g = all[(all.indexOf(bar._group) + step + all.length) % all.length];
    if (!g) return;
    current = g.el;
    currentId = g.id;
    g.el.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    active();
  };
  bar._head = span("vhead");
  bar._head.append(span("vgname"), span("vgcount"),
    button("vgprev", "chevron-up", "Previous group", () => stepGroup(-1)), button("vgnext", "chevron-down", "Next group", () => stepGroup(1)));
  const main = span("vmain");
  const name = span("vname");
  name.setAttribute("aria-live", "polite");
  bar._compare = button("vcompare", "compare", "Compare the variants side by side", (g) => press(g, "compare"));
  bar._undo = button("vundo", "undo", "Nothing to undo", (g) => press(g, "undo"));
  bar._remove = button("vremove", "trash", "Remove this variant", (g) => press(g, "remove"));
  bar._pin = button("vpin", "☆", "Pin this variant for the next round", (g) => press(g, "star", { value: !Saved.isStarred(g, Saved.stateOf(g.id).choice) }));
  bar._more = button("vmore", "+5", "Ask for five more variants", moreVariants);
  main.append(button("vprev", "chevron-left", "Previous variant", (g) => chooseVariant(g, -1)),
    button("vnext", "chevron-right", "Next variant", (g) => chooseVariant(g, 1)), name,
    button("vkeep", "Keep", "Keep this variant and delete the others", keepVariant));
  bar.append(main);
  return bar;
}

/** A bar's words for its group's kind: variants to keep one of, or states to look through. */
function nameBar(bar, states) {
  if (bar._states === states) return;
  bar._states = states;
  bar.classList.toggle("vstates", states);
  const keep = bar.querySelector(".vkeep");
  const own = [bar._compare, bar._undo, bar._remove, bar._pin, bar._more];
  if (states) for (const b of own) b.remove();
  else keep.before(...own);
  const thing = states ? "state" : "variant";
  for (const [cls, title] of [[".vprev", `Previous ${thing}`], [".vnext", `Next ${thing}`]]) {
    const b = bar.querySelector(cls);
    b.title = title;
    b.setAttribute("aria-label", title);
  }
  keep.textContent = states ? "Done" : "Keep";
}

export function drawVariants(capturing) {
  scanVariants();
  V.capturing = capturing;
  followKeep();
  if (!capturing) followRounds();
  writeRule();
  const side = capturing ? null : comparedGroup();
  const choice = side && Saved.stateOf(side.id).choice;
  drawCompare(side && {
    id: side.id,
    el: side.el,
    options: Saved.visibleOf(side).map((o) => ({ ...o, starred: Saved.isStarred(side, o.k), selected: o.k === choice })),
  }, reviewerCommand);
  // Compare has its own controls, including when review is off.
  const shown = S.enabled && !capturing && !S.card && !side ? V.groups.filter((g) => g.el.isConnected) : [];
  if (!V.groups.length) { current = null; currentId = ""; }
  const [bar] = pool(variantsEl, shown.length ? 1 : 0, makeVariantBar);
  if (!bar) return;
  const gi = shown.indexOf(groupInHand(shown));
  const g = shown[gi];
  current = g.el;
  currentId = g.id;
  bar._groups = shown;
  bar._group = g;
  nameBar(bar, g.states);
  const at = g.options.findIndex((o) => o.k === Saved.stateOf(g.id).choice);
  const o = g.options[at];
  const pins = g.states ? [] : pinned(g);
  const pending = !!S.pending;
  const busy = pending || Notes.hasDraft();
  const step = g.states ? undefined : Saved.lastStep(g);
  const noCompare = whyNotCompare(g);
  const left = Saved.visibleOf(g).length;
  const drawn = `${step?.op}${step?.key}|${noCompare}|${left}|${g.id}|${gi}|${shown.length}|${at}|${g.options.length}|${o?.k}|${o?.label}|${pins.join(",")}|${pending}|${busy}|${g.states}`;
  if (bar._drawn === drawn) return;
  bar._drawn = drawn;
  const thing = g.states ? "state" : "variant";
  bar.setAttribute("aria-label", `${g.states ? "States" : "Variants"} of ${g.id}`);
  if (shown.length > 1) {
    if (!bar._head.isConnected) bar.prepend(bar._head);
    const [gname, gcount] = bar._head.children;
    gname.textContent = gname.title = g.id;
    gcount.textContent = `${gi + 1}/${shown.length}`;
  } else bar._head.remove();
  // /variants numbers the original zero. Match the numbers in Keep and the next-round note.
  const numbered = !g.states && g.options.every((option, i) => option.k === String(i));
  const position = numbered ? (at === 0 ? "Original" : `${at} of ${g.options.length - 1}`) : `${at + 1} of ${g.options.length}`;
  const name = bar.querySelector(".vname");
  name.textContent = name.title = position + (o?.label && !(numbered && at === 0) ? ` · ${o.label}` : "");
  const keep = bar.querySelector(".vkeep");
  keep.disabled = busy;
  keep.setAttribute("aria-label", g.states ? "Done" : "Keep");
  keep.title = busy ? "Wait for the note being sent" : g.states ? "Done looking: remove these states and their mock data" : `Keep this ${thing} and delete the others`;
  if (g.states) return;
  const pin = pins.includes(o?.k);
  const label = (b, title) => {
    b.title = title;
    b.setAttribute("aria-label", title);
  };
  bar._pin.textContent = pin ? "★" : "☆";
  bar._pin.setAttribute("aria-pressed", String(pin));
  bar._pin.disabled = o?.k === "0" || (!pin && pins.length >= 5);
  label(bar._pin, o?.k === "0" ? "The original is always kept" : !pin && pins.length >= 5 ? "Five are pinned already" : `${pin ? "Unpin" : "Pin"} variant ${o?.k} for the next round`);
  const original = o?.k === "0";
  bar._compare.disabled = !!noCompare;
  label(bar._compare, noCompare || "Compare the variants side by side");
  bar._undo.disabled = !step;
  label(bar._undo, step ? `Undo: ${{ star: "pin", unstar: "unpin", remove: "remove", restore: "restore" }[step.op]} variant ${step.key}` : "Nothing to undo");
  bar._remove.disabled = original || left < 2;
  label(bar._remove, original ? "The original cannot be removed" : left < 2 ? "The last variant cannot be removed" : `Remove variant ${o?.k} (undo with ${isMac ? "⌘Z" : "Ctrl+Z"})`);
  const n = Math.max(0, 5 - pins.length);
  bar._more.textContent = `+${n}`;
  bar._more.disabled = busy || !n;
  label(bar._more, pending ? "Wait for the note being sent" : busy ? "Finish the open note first" : !n ? "Unpin a variant to make room" :
    `Ask for ${n} new ${n === 1 ? "variant" : "variants"} now, keeping the original${pins.length ? " and " + pins.join(", ") : ""}`);
}
