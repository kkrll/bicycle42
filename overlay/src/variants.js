import { S, send } from "./state.js";
import { icon, ICONS } from "./ui.js";
import { rectOf } from "./page.js";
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
// over each group, and "Keep" starts a /keep note that tells the agent to delete the rest.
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

let restoring = null;

export function originalResult(group, draft) {
  const g = restoring;
  if (!g || g.id !== group) return;
  restoring = null;
  if (draft && g.el.isConnected && V.choice[group] === "0" && !S.card && !Notes.hasDraft()) keepVariant(g, true);
  active();
}

function keepVariant(g, fallback = false) {
  const o = g.options.find((x) => x.k === V.choice[g.id]);
  if (!o || S.pending || restoring) return;
  if (!fallback && !g.states && o.k === "0" && /^[\w-]{1,100}$/.test(g.id) &&
      S.pins.some((p) => p.status === "done" && /^\/variants\b/.test(p.note))) {
    restoring = g;
    // The host may have disconnected before answering.
    setTimeout(() => { if (restoring === g) originalResult(g.id, false); }, 60000);
    send({ type: "keep-original", group: g.id });
    active();
    return;
  }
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
  Notes.textarea.value = `${S.template ? "" : "Keep "}variant ${o.k}${o.label ? ` (${o.label})` : ""} of ${g.id}${S.template ? "" : ", delete the others"}`;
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
  Notes.textarea.value = `For ${g.id}, keep the original (0)${pins.length ? " and " + (pins.length === 1 ? "variant " : "variants ") + pins.join(", ") : ""} unchanged. ` +
    `Replace the other options with ${count} new ${count === 1 ? "variant" : "variants"}, from subtle to bold. ` +
    "Keep the same data-b42-variants wrapper and numbers 0–5. Update data-b42-label for each new option.";
  Notes.openCard();
}

function makeVariantBar() {
  const bar = /** @type {any} */ (document.createElement("div")); // (it carries its group, as _group)
  bar.className = "vbar";
  const button = (text, title, run) => {
    const b = document.createElement("button");
    b.type = "button";
    if (ICONS[text]) {
      b.innerHTML = icon(text);
      b.setAttribute("aria-label", title);
    } else b.textContent = text;
    b.title = title;
    b.addEventListener("click", () => bar._group && run(bar._group));
    return b;
  };
  const name = document.createElement("span");
  name.className = "vname";
  const keep = button("Keep", "Keep this variant and delete the others", keepVariant);
  keep.className = "vkeep";
  // Both arrows lead, so they stay put while the label's width changes from variant to variant.
  bar.append(button("chevron-left", "Previous variant", (g) => chooseVariant(g, -1)), button("chevron-right", "Next variant", (g) => chooseVariant(g, 1)), name, keep);
  bar._pin = button("☆", "Pin this variant for the next round", togglePin);
  bar._more = button("+5", "Create five more variants", moreVariants);
  return bar;
}

/** A bar's words for its group's kind: variants to keep one of, or states to look through. */
function nameBar(bar, states) {
  if (bar._states === states) return;
  bar._states = states;
  if (states) {
    bar._pin.remove();
    bar._more.remove();
  } else bar.append(bar._pin, bar._more);
  const [prev, next, , keep] = bar.children;
  const thing = states ? "state" : "variant";
  for (const [b, title] of [[prev, `Previous ${thing}`], [next, `Next ${thing}`]]) {
    b.title = title;
    b.setAttribute("aria-label", title);
  }
  keep.textContent = states ? "Done" : "Keep";
  keep.title = states ? "Done looking: remove these states and their mock data" : "Keep this variant and delete the others";
}

export function drawVariants(capturing) {
  scanVariants();
  const shown = S.enabled && !capturing ? V.groups.filter((g) => g.el.isConnected) : [];
  const bars = pool(variantsEl, shown.length, makeVariantBar);
  shown.forEach((g, i) => {
    const bar = bars[i];
    bar._group = g;
    nameBar(bar, g.states);
    const at = g.options.findIndex((o) => o.k === V.choice[g.id]);
    const o = g.options[at];
    const r = rectOf(o && o.el.isConnected ? o.el : g.el);
    const pins = g.states ? [] : pinned(g);
    const busy = S.pending || S.card || Notes.hasDraft() || !!restoring;
    const x = Math.round(Math.max(8, r.x));
    const y = Math.round(r.y - 34 < 8 ? r.y + r.h + 6 : r.y - 34);
    const drawn = `${g.id}|${at}|${g.options.length}|${o?.label}|${x}|${y}|${window.innerWidth}|${pins.join(",")}|${busy}|${g.states}|${o?.k}|${restoring?.id}`;
    if (bar._drawn === drawn) return;
    bar._drawn = drawn;
    const keep = bar.querySelector(".vkeep");
    keep.disabled = !!restoring;
    keep.textContent = restoring?.id === g.id ? "Checking…" : g.states ? "Done" : "Keep";
    // /variants numbers the original zero. Match the numbers in Keep and the next-round note.
    const numbered = !g.states && g.options.every((option, i) => option.k === String(i));
    const position = numbered ? (at === 0 ? "Original" : `${at} of ${g.options.length - 1}`) : `${at + 1} of ${g.options.length}`;
    bar.querySelector(".vname").textContent = position + (o?.label && !(numbered && at === 0) ? ` · ${o.label}` : "");
    if (!g.states) {
      const pin = pins.includes(o?.k);
      bar._pin.textContent = pin ? "★" : "☆";
      bar._pin.setAttribute("aria-pressed", String(pin));
      bar._pin.disabled = o?.k === "0" || (!pin && pins.length >= 5);
      bar._pin.title = o?.k === "0" ? "The original is always kept" : `${pin ? "Unpin" : "Pin"} variant ${o?.k} for the next round`;
      const n = Math.max(0, 5 - pins.length);
      bar._more.textContent = `+${n}`;
      bar._more.disabled = !!busy || !n;
      bar._more.title = busy ? "Finish the open note first" : !n ? "Unpin a variant to make room" :
        `Keep the original${pins.length ? " and " + pins.join(", ") : ""} and request ${n} new options`;
    }
    bar.style.transform = `translate(min(${x}px, calc(100vw - 100% - 8px)), ${y}px)`;
  });
}

