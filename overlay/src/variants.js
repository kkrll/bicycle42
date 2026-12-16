import { S } from "./state.js";
import { icon, ICONS } from "./ui.js";
import { rectOf } from "./page.js";
import { submit } from "./notes/submit.js";
import * as Notes from "./notes/api.js";
import { active, pool } from "./render.js";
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
const V = { groups: [], choice: {}, version: -1, theme: "", css: "" };
try {
  V.choice = JSON.parse(sessionStorage.getItem("b42-variants") || "{}") || {};
} catch {}

// The accent drawn on the page (selection outlines) has to show on the page's own background:
// a dark olive on a light page, pale yellow on a dark one. The card and its chips are always dark.
function pageAccent() {
  for (const el of [document.body, document.documentElement]) {
    const m = el && /** @type {any} */ (/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?/.exec(getComputedStyle(el).backgroundColor));
    if (m && (m[4] === undefined || Number(m[4]) > 0.5))
      return 0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3] < 110 ? "#fffaa0" : "#3b4d22";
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
  if (V.version === treeVersion) return; // only when elements came or went: a text that changes is no new group
  V.version = treeVersion;
  V.groups = [...document.querySelectorAll("[data-b42-variants]")].slice(0, 12).map((el) => {
    const id = el.getAttribute("data-b42-variants") || "";
    const options = [...el.children]
      .filter((c) => c.hasAttribute("data-b42-variant"))
      .map((c) => ({ k: c.getAttribute("data-b42-variant"), label: c.getAttribute("data-b42-label") || "", el: c }));
    return { id, el, options, states: el.getAttribute("data-b42-kind") === "states" };
  }).filter((g) => g.id && g.options.length > 1);
  let css = "";
  for (const g of V.groups) {
    if (!g.options.some((o) => o.k === V.choice[g.id])) V.choice[g.id] = g.options[0].k;
    css += `[data-b42-variants="${CSS.escape(g.id)}"] > [data-b42-variant]:not([data-b42-variant="${CSS.escape(V.choice[g.id])}"]) { display: none !important; }\n`;
  }
  if (css !== V.css) {
    V.css = css;
    variantStyle.textContent = css;
  }
}

function chooseVariant(g, step) {
  const i = g.options.findIndex((o) => o.k === V.choice[g.id]);
  V.choice[g.id] = g.options[(i + step + g.options.length) % g.options.length].k;
  try {
    sessionStorage.setItem("b42-variants", JSON.stringify(V.choice));
  } catch {}
  V.version = -1; // rebuild the style rule
  active();
}

function keepVariant(g) {
  const o = g.options.find((x) => x.k === V.choice[g.id]);
  if (!o || S.pending || S.card || Notes.hasDraft()) return;
  S.sel = [g.el];
  S.area = null;
  S.strokes = [];
  if (g.states) {
    Notes.setTemplate(S.templates.some((t) => t.name === "done") ? "done" : null);
    Notes.textarea.value = `${S.template ? "" : "Remove "}the states of ${g.id}${S.template ? "" : " and their mock data"}`;
    Notes.openCard();
    return;
  }
  Notes.setTemplate(S.templates.some((t) => t.name === "keep") ? "keep" : null);
  Notes.textarea.value = `${S.template ? "" : "Keep "}variant ${o.k}${o.k !== "0" && o.label && o.label.length <= 48 ? ` (${o.label})` : ""} of ${g.id}${S.template ? "" : ", delete the others"}`;
  Notes.openCard();
}

// Shortlist only within this wrapper. A new group with the same name starts fresh.
const favourites = new WeakMap();
function pinned(g) {
  return g.options.filter((o) => o.k !== "0" && favourites.get(g.el)?.has(o.k)).map((o) => o.k);
}

function togglePin(g) {
  const key = V.choice[g.id];
  if (key === "0") return;
  const keys = new Set(pinned(g));
  if (keys.has(key)) keys.delete(key);
  else keys.add(key);
  favourites.set(g.el, keys);
  active();
}

function moreVariants(g) {
  if (S.pending || S.card || Notes.hasDraft()) return;
  const pins = pinned(g);
  const count = 5 - pins.length;
  if (count < 1) return;
  S.sel = [g.el];
  Notes.setTemplate(null);
  // Keep the history entry short. The app supplies the detailed instructions.
  const group = /^[\w-]{1,80}$/.test(g.id) ? ` for ${g.id}` : "";
  const kept = pins.filter(k => /^[1-5]$/.test(k)).map(k => "#" + k);
  Notes.textarea.value = `Keep the original${kept.length ? " and " + kept.join(", ") : ""}. Make ${count} new variant${count === 1 ? "" : "s"}${group}.`;
  submit(false, "variant-round");
}

// One panel for every group, fixed to the foot of the viewport and of one width: nothing in it
// follows the variant on show, so the arrows stay under the pointer while its size, place and
// label change. With several groups a head row names the one in hand and steps between them.
let current = null; // the group in hand: its wrapper element
let currentId = "";

function makeVariantBar() {
  const bar = /** @type {any} */ (document.createElement("div")); // (it carries its groups, as _groups and _group)
  bar.className = "vbar";
  bar.setAttribute("role", "group");
  const button = (cls, text, title, run) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    if (ICONS[text]) b.innerHTML = icon(text);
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
  bar._pin = button("vpin", "☆", "Pin this variant for the next round", togglePin);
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
  const keep = bar.querySelector(".vkeep");
  if (states) {
    bar._pin.remove();
    bar._more.remove();
  } else keep.before(bar._pin, bar._more);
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
  // Not while a note's card is open: the card is the one thing to answer then.
  const shown = S.enabled && !capturing && !S.card ? V.groups.filter((g) => g.el.isConnected) : [];
  if (!V.groups.length) { current = null; currentId = ""; }
  const [bar] = pool(variantsEl, shown.length ? 1 : 0, makeVariantBar);
  if (!bar) return;
  let gi = shown.findIndex((g) => g.el === current);
  if (gi < 0) gi = shown.findIndex((g) => g.id === currentId); // the page drew its wrapper anew
  if (gi < 0) {
    // The first one in view, else the first.
    gi = Math.max(0, shown.findIndex((g) => {
      const r = rectOf(g.el);
      return r.y + r.h > 0 && r.y < window.innerHeight && r.x + r.w > 0 && r.x < window.innerWidth;
    }));
  }
  const g = shown[gi];
  current = g.el;
  currentId = g.id;
  bar._groups = shown;
  bar._group = g;
  nameBar(bar, g.states);
  const at = g.options.findIndex((o) => o.k === V.choice[g.id]);
  const o = g.options[at];
  const pins = g.states ? [] : pinned(g);
  const pending = !!S.pending;
  const busy = pending || Notes.hasDraft();
  const drawn = `${g.id}|${gi}|${shown.length}|${at}|${g.options.length}|${o?.k}|${o?.label}|${pins.join(",")}|${pending}|${busy}|${g.states}`;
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
  const n = Math.max(0, 5 - pins.length);
  bar._more.textContent = `+${n}`;
  bar._more.disabled = busy || !n;
  label(bar._more, pending ? "Wait for the note being sent" : busy ? "Finish the open note first" : !n ? "Unpin a variant to make room" :
    `Ask for ${n} new ${n === 1 ? "variant" : "variants"} now, keeping the original${pins.length ? " and " + pins.join(", ") : ""}`);
}
