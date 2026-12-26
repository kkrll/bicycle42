import { S } from "./state.js";
import { icon } from "./ui.js";
import { rectOf } from "./page.js";
import * as Notes from "./notes/api.js";
import { active, pool } from "./render.js";
import { hostEl, knobsEl, knobStyle, treeVersion } from "./mount.js";

// ── knobs ───────────────────────────────────────────────────────────────────────────────────
// The /knobs template asks the agent to make what it built tunable by hand:
//   <section data-b42-knobs="hero-mesh" data-b42-knob-spec="blur: 0..80px; blend: overlay | screen; tint: color; glow: toggle"
//            style="--knob-blur: 24px; --knob-blend: overlay; --knob-tint: #ff2700; --knob-glow: 1">
// The page has no controls of its own. This layer draws one panel of them, and a value set there
// is the element's custom property at once: written in a style rule of the layer's (no attribute
// is written, so a framework re-render can't undo it), `!important`, over the start value in the
// element's style attribute. Code that needs a value in JavaScript (a shader, a canvas) reads the
// property and is told of every change by a "b42:knobs" event on the element. It carries no data:
// the layer's script world is not the page's, and an object made here is not the page's to read.
// "Keep" starts a /bake note that names every value; the agent writes them in and takes the
// scaffolding away. The host's commands (knobCommand) read and set the same values as the panel.
const K = { capturing: false, groups: [], version: -1, css: "", told: new Map(), values: {}, baked: new Set(),
  kept: null }; // { id, sent }: the group a /bake note is open or on its way for
try {
  K.values = JSON.parse(sessionStorage.getItem("b42-knobs") || "{}") || {};
} catch {}
const save = () => {
  try {
    sessionStorage.setItem("b42-knobs", JSON.stringify(K.values));
  } catch {}
};

const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const clean = (v) => +v.toFixed(6);
/** A range's step when its spec gives none: a power of ten that cuts it in 50 to 500 (80 and 360 by 1, 8 by 0.1, 1 by 0.01). */
const stepFor = (span) => 10 ** (Math.floor(Math.log10(span / 5)) - 1);

/** One "name: kind" of a spec, or null for what is not one. */
function parseKnob(part) {
  const at = part.indexOf(":");
  if (at < 1) return null;
  const name = part.slice(0, at).trim().toLowerCase();
  const kind = part.slice(at + 1).trim();
  if (!NAME.test(name) || !kind) return null;
  const words = name.replace(/-/g, " ");
  const k = { name, kind, label: words[0].toUpperCase() + words.slice(1) };
  const r = /^(-?\d*\.?\d+)\s*\.\.\s*(-?\d*\.?\d+)\s*([a-z%]{0,5})(?:\s+step\s+(\d*\.?\d+))?$/i.exec(kind);
  if (r) {
    const min = Number(r[1]), max = Number(r[2]);
    if (!(max > min)) return null;
    return { ...k, type: "range", min, max, unit: r[3], step: Number(r[4]) > 0 ? Number(r[4]) : stepFor(max - min) };
  }
  if (/^colou?r$/i.test(kind)) return { ...k, type: "color" };
  if (/^toggle$/i.test(kind)) return { ...k, type: "toggle" };
  const options = kind.split("|").map((s) => s.trim());
  if (options.length >= 2 && options.length <= 8 && options.every((o) => /^[\w.%-]{1,24}$/.test(o))) return { ...k, type: "choice", options };
  return null;
}

/** Whether each bracket is closed, and no comment opened. CSS.supports() closes what is left open at
 *  the end of a value; in the layer's rule it would take in what comes after. */
function whole(v) {
  let open = 0;
  for (const c of v) if ((open += c === "(" ? 1 : c === ")" ? -1 : 0) < 0) return false;
  return !open && !v.includes("/*");
}

/** A value as the knob's kind allows it (a range's cut to its ends), or undefined. Every value
 *  the layer writes in its style rule has been through here: stored ones are the page's to change. */
function valid(k, v) {
  if (typeof v !== "string") return undefined;
  if (k.type === "range") {
    const n = parseFloat(v);
    return Number.isFinite(n) ? `${clean(clamp(n, k.min, k.max))}${k.unit}` : undefined;
  }
  if (k.type === "toggle") return v === "1" || v === "0" ? v : undefined;
  if (k.type === "choice") return k.options.includes(v) ? v : undefined;
  return v.length <= 80 && !/[;{}<>\\"'[\]]/.test(v) && whole(v) && CSS.supports("color", v) ? v : undefined;
}

const fallback = (k) => (k.type === "range" ? `${k.min}${k.unit}` : k.type === "toggle" ? "0" : k.type === "choice" ? k.options[0] : "#000000");

// The start values: what the code says. From the element's style attribute, which the layer's
// rule does not change; one declared in a stylesheet instead is read with the layer's rule off,
// once per element and spec.
const bases = new WeakMap();
function readBases(groups) {
  const late = [];
  for (const g of groups) {
    g.base = {};
    for (const k of g.knobs) {
      const v = g.el.style.getPropertyValue(`--knob-${k.name}`).trim();
      if (v) g.base[k.name] = valid(k, v) ?? fallback(k);
    }
    if (g.knobs.every((k) => g.base[k.name] !== undefined)) continue;
    const had = bases.get(g.el);
    if (had && had.spec === g.spec) g.base = { ...had.base, ...g.base };
    else late.push(g);
  }
  if (!late.length) return;
  const sheet = knobStyle.sheet;
  if (sheet) sheet.disabled = true;
  for (const g of late) {
    const cs = getComputedStyle(g.el);
    for (const k of g.knobs) g.base[k.name] ??= valid(k, cs.getPropertyValue(`--knob-${k.name}`).trim()) ?? fallback(k);
    bases.set(g.el, { spec: g.spec, base: g.base });
  }
  if (sheet) sheet.disabled = false;
}

/** The value in effect: the reviewer's, or the start. A value is kept with the kind it was set
 *  for, so a knob of the same name with another range starts fresh. */
function valueOf(g, k) {
  const kept = K.values[g.id]?.[k.name];
  const v = Array.isArray(kept) && kept[0] === k.kind ? valid(k, kept[1]) : undefined;
  return v ?? g.base[k.name];
}
const changed = (g) => g.knobs.filter((k) => valueOf(g, k) !== g.base[k.name]);

/** The layer's rule, written again; and each element whose values are not what it was last told is told. */
function apply() {
  let css = "";
  const now = new Map();
  for (const g of K.groups) {
    const decls = changed(g).map((k) => `--knob-${k.name}: ${valueOf(g, k)} !important;`).join(" ");
    now.set(g.id, decls);
    if (decls) css += `[data-b42-knobs="${CSS.escape(g.id)}"] { ${decls} }\n`;
  }
  if (css !== K.css) knobStyle.textContent = K.css = css;
  for (const g of K.groups) {
    if ((K.told.get(g.id) ?? "") === now.get(g.id)) continue;
    g.el.dispatchEvent(new Event("b42:knobs", { bubbles: true }));
  }
  K.told = now;
}

function scanKnobs() {
  if (K.version === treeVersion) return; // only when elements or a spec came or went
  K.version = treeVersion;
  const seen = new Set();
  K.groups = [...document.querySelectorAll("[data-b42-knobs]")].slice(0, 12).map((el) => {
    const id = el.getAttribute("data-b42-knobs") || "";
    const spec = el.getAttribute("data-b42-knob-spec") || "";
    const names = new Set();
    const knobs = spec.split(";").map(parseKnob).filter((k) => k && !names.has(k.name) && names.add(k.name)).slice(0, 12);
    return { id, el, spec, knobs, base: {} };
  }).filter((g) => g.id && g.knobs.length && !seen.has(g.id) && seen.add(g.id));
  // A group that was kept and is gone has been written in: its values are the code's now.
  for (const id of K.baked) {
    if (seen.has(id)) continue;
    K.baked.delete(id);
    delete K.values[id];
    save();
  }
  readBases(K.groups);
  apply();
}

function setValue(g, k, value) {
  const v = valid(k, value);
  if (!g || v === undefined || v === valueOf(g, k)) return;
  const of = (K.values[g.id] ||= {});
  if (v === g.base[k.name]) delete of[k.name];
  else of[k.name] = [k.kind, v];
  save();
  apply();
  active();
}

function resetKnobs(g) {
  delete K.values[g.id];
  save();
  apply();
  active();
}

/** A value in the note's words: "blur 30px", "glow on". */
const said = (k, v) => `${k.name} ${k.type === "toggle" ? (v === "1" ? "on (1)" : "off (0)") : v}`;

function keepKnobs(g) {
  if (S.pending || S.card || Notes.hasDraft()) return;
  S.sel = [g.el];
  Notes.setTemplate(S.templates.some((t) => t.name === "bake") ? "bake" : null);
  const values = g.knobs.map((k) => said(k, valueOf(g, k))).join(", ");
  Notes.textarea.value = `${S.template ? "" : "Write in "}the knobs of ${g.id}: ${values}${S.template ? "" : ", as plain values, and remove the knob scaffolding"}`;
  // (Marked once the note is sent: until then the values are the reviewer's, not the code's.)
  K.kept = { id: g.id, sent: false };
  Notes.openCard();
}

/** After every draw while a /bake note is open or on its way: once it was sent, the group's values
 *  are the code's, and a scan drops them with the group. A note closed with Esc keeps them. */
function followKeep() {
  const k = K.kept;
  if (!k) return;
  if (S.pending) k.sent = true;
  else if (S.card) k.sent = false; // (still being written, or refused and open again)
  else {
    K.kept = null;
    if (k.sent) K.baked.add(k.id);
  }
}

/** A note for another knob, or another range: the reviewer says which. */
function moreKnobs(g) {
  if (S.pending || S.card || Notes.hasDraft()) return;
  S.sel = [g.el];
  Notes.setTemplate(S.templates.some((t) => t.name === "knobs") ? "knobs" : null);
  Notes.textarea.value = S.template ? "" : `Another knob for ${g.id}: `;
  Notes.openCard();
}

// ── commands ────────────────────────────────────────────────────────────────────────────────
/** A knob's value as JSON has it: a range's number, a toggle's true or false, else its text. */
const plain = (k, v) => (k.type === "range" ? parseFloat(v) : k.type === "toggle" ? v === "1" : v);

const entry = (g, k) => ({
  group: g.id,
  key: k.name,
  label: k.label,
  type: k.type,
  value: plain(k, valueOf(g, k)),
  default: plain(k, g.base[k.name]),
  changed: valueOf(g, k) !== g.base[k.name],
  ...(k.type === "range" ? { min: k.min, max: k.max, step: k.step, unit: k.unit } : {}),
  ...(k.type === "choice" ? { choices: [...k.options] } : {}),
});

// What CSS.supports() calls a colour and is none: a keyword that is the property's own (the value
// would be inherited, or gone), and a function put in later, with which any text at all passes.
const NOT_A_COLOR = /^(inherit|initial|unset|revert|revert-layer|revert-rule)$|(^|[^\w-])(var|env|attr|if|inherit|random-item|--[\w-]*)\(/i;

/** A command's value as the property's text. Not cut to fit, as a drag is: a value the knob does
 *  not have throws, and says what it takes. */
function strict(k, value) {
  if (k.type === "range") {
    const m = typeof value === "string" ? /^\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*([a-z%]*)\s*$/i.exec(value) : null;
    const n = typeof value === "number" ? value : m && (!m[2] || m[2].toLowerCase() === k.unit.toLowerCase()) ? Number(m[1]) : NaN;
    if (!(n >= k.min && n <= k.max)) throw new Error(`${k.name} takes a number from ${k.min} to ${k.max}${k.unit ? `, in ${k.unit}` : ""}`);
    return `${n}${k.unit}`;
  }
  if (k.type === "toggle") {
    if (typeof value !== "boolean") throw new Error(`${k.name} takes true or false`);
    return value ? "1" : "0";
  }
  if (k.type === "choice") {
    if (typeof value !== "string" || !k.options.includes(value)) throw new Error(`${k.name} takes one of: ${k.options.join(", ")}`);
    return value;
  }
  const v = typeof value === "string" ? value.trim() : "";
  if (valid(k, v) === undefined || NOT_A_COLOR.test(v)) throw new Error(`${k.name} takes a CSS color, such as #ff2700 or oklch(0.7 0.2 150)`);
  return v;
}

/** One thing done with the page's knobs by the host, at once: what the panel does, but never a
 *  note (Add and Keep are the reviewer's). Without a group it is the one in hand; the key is the
 *  knob's name in the spec. What comes back is plain JSON: groups the groups, list and reset the
 *  group's knobs, set the knob. What cannot be done throws, with words for the agent.
 *  @param {{ op: string, group?: string, key?: string, value?: string | number | boolean }} command
 *  @returns {any} */
export function knobCommand(command) {
  const { op, group, key, value } = command || {};
  if (!["knobs.groups", "knobs.list", "knobs.set", "knobs.reset"].includes(op)) throw new Error(`Unknown knobs command: ${String(op).slice(0, 40)}`);
  if (!hostEl) throw new Error("The page is not ready");
  scanKnobs();
  const here = K.groups.filter((g) => g.el.isConnected);
  const inHand = groupInHand(here);
  if (op === "knobs.groups") return here.map((g) => ({ group: g.id, current: g === inHand, count: g.knobs.length, changed: changed(g).length }));

  const g = group === undefined ? inHand : here.find((x) => x.id === group);
  if (!g) throw new Error(group === undefined ? "There are no knobs on this page" : `No knobs group is called ${String(group).slice(0, 80)}`);
  if (op === "knobs.list") return g.knobs.map((k) => entry(g, k));

  // The picture being taken is of these values, and an open /bake note names them. (The panel is
  // out of the way then too.)
  if (S.pending || K.capturing) throw new Error("Wait for the note being sent");
  if (S.card) throw new Error("Finish the open note first");
  if (op === "knobs.reset") {
    if (K.values[g.id]) resetKnobs(g);
    return g.knobs.map((k) => entry(g, k));
  }
  if (key === undefined) throw new Error("knobs.set needs the knob's key");
  const k = g.knobs.find((x) => x.name === key);
  if (!k) throw new Error(`${g.id} has no knob ${String(key).slice(0, 40)}: it has ${g.knobs.map((x) => x.name).join(", ")}`);
  // (The value in the code can always be put back, a color written as var(--brand) too.)
  setValue(g, k, k.type === "color" && value === g.base[k.name] ? value : strict(k, value));
  return entry(g, k);
}

// ── the panel ───────────────────────────────────────────────────────────────────────────────
// One for every group, at the foot of the viewport on the left; its head drags it anywhere. With
// several groups the head names the one in hand and steps between them. A card holds the knobs;
// under it, pieces of their own, are what is done with them: put back, ask for more, keep.
let current = null; // the group in hand: its element
let currentId = "";
const at = { x: 0, y: 0 }; // where the reviewer dragged the panel to, from its own place

/** The group the reviewer has in hand, else the first one in view, else the first. */
function groupInHand(groups) {
  return groups.find((g) => g.el === current) ??
    groups.find((g) => g.id === currentId) ?? // the page drew its element anew
    groups.find((g) => {
      const r = rectOf(g.el);
      return r.y + r.h > 0 && r.y < window.innerHeight && r.x + r.w > 0 && r.x < window.innerWidth;
    }) ?? groups[0];
}

/** @returns {any} (a row carries its own _draw) */
const make = (tag, cls = "", text = undefined) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

/** How many decimals a range's values are shown with: its step's, one more for a finer value. */
function numberText(k, n) {
  const d = k.step >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(k.step)));
  const fine = n.toFixed(d + 1);
  return fine.endsWith("0") ? n.toFixed(d) : fine;
}

// A range: the name inside the bar on the left, the number on the right, and how far the bar is
// filled saying where the number is in its range. A drag anywhere along it changes it (Shift: a
// tenth of the step), a press without a drag types it, arrows step it (Shift: ten steps).
function slideRow(panel, k) {
  const row = make("div", "knrow knslide");
  row.tabIndex = 0;
  row.setAttribute("role", "slider");
  row.setAttribute("aria-label", k.label);
  row.setAttribute("aria-valuemin", String(k.min));
  row.setAttribute("aria-valuemax", String(k.max));
  const fill = make("i", "knfill"), val = make("span", "knval"), num = make("span"), unit = make("i", "", k.unit);
  val.append(num, unit);
  row.append(fill, make("span", "knlabel", k.label), val);
  const now = () => parseFloat(valueOf(panel._group, k));
  const set = (n) => setValue(panel._group, k, `${clean(clamp(n, k.min, k.max))}${k.unit}`);
  let start = null, input = null;
  const type = () => {
    const field = (input = make("input", "kninput"));
    field.type = "text";
    field.inputMode = "decimal";
    field.spellcheck = false;
    field.value = numberText(k, now());
    field.setAttribute("aria-label", k.label);
    val.hidden = true;
    row.append(field);
    field.focus({ preventScroll: true });
    field.select();
    const end = (commit) => {
      if (input !== field) return;
      input = null;
      const n = parseFloat(field.value.replace(",", "."));
      field.remove();
      val.hidden = false;
      if (commit && Number.isFinite(n)) set(n);
      active();
    };
    field.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== "Escape") return;
      e.preventDefault();
      end(e.key === "Enter");
      row.focus({ preventScroll: true });
    });
    field.addEventListener("blur", () => end(true));
    field.addEventListener("pointerdown", (e) => e.stopPropagation());
  };
  row.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || input) return;
    try {
      row.setPointerCapture(e.pointerId);
    } catch {}
    start = { x: e.clientX, v: now(), width: row.getBoundingClientRect().width || 1, moved: false };
  });
  row.addEventListener("pointermove", (e) => {
    if (!start) return;
    const dx = e.clientX - start.x;
    if (!start.moved && Math.abs(dx) < 3) return;
    start.moved = true;
    row.classList.add("drag");
    const step = e.shiftKey ? k.step / 10 : k.step;
    set(Math.round((start.v + (dx / start.width) * (k.max - k.min)) / step) * step);
  });
  const up = (e) => {
    const s = start;
    start = null;
    row.classList.remove("drag");
    if (s && !s.moved && e.type === "pointerup") type();
  };
  row.addEventListener("pointerup", up);
  row.addEventListener("pointercancel", up);
  row.addEventListener("keydown", (e) => {
    if (input || e.target !== row) return;
    const dir = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (e.key === "Enter") type();
    else if (e.key === "Home") set(k.min);
    else if (e.key === "End") set(k.max);
    else if (dir) set(Math.round((now() + dir * k.step * (e.shiftKey ? 10 : 1)) / k.step) * k.step);
    else return;
    e.preventDefault();
  });
  row._draw = () => {
    const n = now();
    num.textContent = numberText(k, n);
    fill.style.width = `${clamp(((n - k.min) / (k.max - k.min)) * 100, 0, 100)}%`;
    row.setAttribute("aria-valuenow", String(n));
    row.setAttribute("aria-valuetext", `${numberText(k, n)}${k.unit ? " " + k.unit : ""}`);
    row.classList.toggle("own", valueOf(panel._group, k) !== panel._group.base[k.name]);
  };
  return row;
}

// A list of choices: one of them lit. A long list has the name on a line of its own.
function choiceRow(panel, k) {
  const row = make("div", "knrow knchoice");
  if (k.options.length > 3 || k.options.join("").length > 16) row.classList.add("stack");
  const seg = make("span", "knseg");
  seg.setAttribute("role", "radiogroup");
  seg.setAttribute("aria-label", k.label);
  for (const o of k.options) {
    const b = make("button", "", o);
    b.type = "button";
    b.setAttribute("role", "radio");
    b.addEventListener("click", () => setValue(panel._group, k, o));
    seg.append(b);
  }
  row.append(make("span", "knlabel", k.label), seg);
  row._draw = () => {
    const v = valueOf(panel._group, k);
    [...seg.children].forEach((b, i) => b.setAttribute("aria-checked", String(k.options[i] === v)));
  };
  return row;
}

function toggleRow(panel, k) {
  const row = make("div", "knrow kntoggle");
  row.tabIndex = 0;
  row.setAttribute("role", "switch");
  row.setAttribute("aria-label", k.label);
  row.append(make("span", "knlabel", k.label), make("i", "knswitch"));
  const flip = () => setValue(panel._group, k, valueOf(panel._group, k) === "1" ? "0" : "1");
  row.addEventListener("click", flip);
  row.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    flip();
  });
  row._draw = () => row.setAttribute("aria-checked", String(valueOf(panel._group, k) === "1"));
  return row;
}

// A colour as the browser's own picker takes it (#rrggbb): drawn and read back, so any colour the
// page's engine reads has one (an oklch(), a name). A var() the canvas cannot parse is read off
// the element first, where the browser has already put it in.
let px;
function hexOf(color) {
  try {
    px ||= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    px.clearRect(0, 0, 1, 1);
    px.fillStyle = color;
    px.fillRect(0, 0, 1, 1);
    const [r, g, b] = px.getImageData(0, 0, 1, 1).data;
    return "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("");
  } catch {
    return "#000000";
  }
}
/** A value as the element computes it, when it holds a var(): the browser puts it in for a custom
 *  property, and the canvas would keep the colour it drew before. */
const resolved = (g, k, v) => (v.includes("var(") ? getComputedStyle(g.el).getPropertyValue(`--knob-${k.name}`).trim() || v : v);

// A colour: its swatch opens the browser's picker, and its words can be typed (any CSS colour).
function colorRow(panel, k) {
  const row = make("div", "knrow kncolor");
  const text = make("input", "knhex");
  text.type = "text";
  text.spellcheck = false;
  text.setAttribute("aria-label", `${k.label}, as CSS`);
  const swatch = make("label", "knswatch");
  const pick = make("input");
  pick.type = "color";
  pick.setAttribute("aria-label", k.label);
  swatch.append(pick);
  row.append(make("span", "knlabel", k.label), text, swatch);
  pick.addEventListener("input", () => setValue(panel._group, k, pick.value));
  const commit = () => {
    setValue(panel._group, k, text.value.trim());
    text.value = valueOf(panel._group, k);
  };
  text.addEventListener("blur", commit);
  text.addEventListener("keydown", (e) => {
    if (e.key === "Escape") text.value = valueOf(panel._group, k);
    if (e.key !== "Enter" && e.key !== "Escape") return;
    e.preventDefault();
    text.blur();
  });
  row._draw = () => {
    const v = valueOf(panel._group, k);
    swatch.style.background = v;
    if (panel.getRootNode().activeElement !== text) text.value = v;
    const hex = hexOf(resolved(panel._group, k, v));
    if (pick.value !== hex) pick.value = hex;
  };
  return row;
}

const ROWS = { range: slideRow, choice: choiceRow, toggle: toggleRow, color: colorRow };

function makePanel() {
  const panel = make("div", "knpanel"); // (it carries its groups, as _groups and _group)
  panel.setAttribute("role", "group");
  const button = (cls, text, run) => {
    const b = make("button", cls);
    b.type = "button";
    if (text.startsWith("chevron")) b.innerHTML = icon(text);
    else b.textContent = text;
    b.addEventListener("click", () => panel._group && run(panel._group));
    return b;
  };
  const stepGroup = (step) => {
    const all = panel._groups || [];
    const g = all[(all.indexOf(panel._group) + step + all.length) % all.length];
    if (!g) return;
    current = g.el;
    currentId = g.id;
    g.el.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    active();
  };
  const head = make("div", "knhead");
  panel._name = make("span", "knname");
  panel._count = make("span", "kncount");
  panel._prev = button("kngprev", "chevron-up", () => stepGroup(-1));
  panel._next = button("kngnext", "chevron-down", () => stepGroup(1));
  for (const [b, title] of [[panel._prev, "Previous group"], [panel._next, "Next group"]]) {
    b.title = title;
    b.setAttribute("aria-label", title);
  }
  head.append(panel._name, panel._count, panel._prev, panel._next);
  // The head drags the panel, kept inside the viewport.
  let drag = null;
  head.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || /** @type {Element} */ (e.target).closest("button")) return;
    try {
      head.setPointerCapture(e.pointerId);
    } catch {}
    const r = panel.getBoundingClientRect();
    drag = { x: e.clientX - at.x, y: e.clientY - at.y, minX: at.x - r.left + 4, maxX: at.x + window.innerWidth - r.right - 4, minY: at.y - r.top + 4, maxY: at.y + window.innerHeight - r.bottom - 4 };
  });
  head.addEventListener("pointermove", (e) => {
    if (!drag) return;
    at.x = clamp(e.clientX - drag.x, Math.min(drag.minX, drag.maxX), Math.max(drag.minX, drag.maxX));
    at.y = clamp(e.clientY - drag.y, Math.min(drag.minY, drag.maxY), Math.max(drag.minY, drag.maxY));
    panel.style.translate = `${at.x}px ${at.y}px`;
  });
  const drop = () => void (drag = null);
  head.addEventListener("pointerup", drop);
  head.addEventListener("pointercancel", drop);
  panel._rows = make("div", "knrows");
  const foot = make("div", "knfoot");
  panel._reset = button("knreset", "Reset", resetKnobs);
  panel._more = button("knadd", "Add", moreKnobs);
  panel._keep = button("knkeep", "Keep", keepKnobs);
  foot.append(panel._reset, panel._more, panel._keep);
  panel.append(head, panel._rows, foot);
  panel.style.translate = `${at.x}px ${at.y}px`;
  return panel;
}

export function drawKnobs(capturing) {
  K.capturing = capturing;
  followKeep();
  scanKnobs();
  // Not while a note's card is open: the card is the one thing to answer then.
  const shown = S.enabled && !capturing && !S.card ? K.groups.filter((g) => g.el.isConnected) : [];
  if (!K.groups.length) { current = null; currentId = ""; }
  const [panel] = pool(knobsEl, shown.length ? 1 : 0, makePanel);
  if (!panel) return;
  const gi = shown.indexOf(groupInHand(shown));
  const g = shown[gi];
  current = g.el;
  currentId = g.id;
  panel._groups = shown;
  panel._group = g;
  // The rows are made once for a group and its spec: a drag or a field being typed in outlives
  // the frames that follow each change.
  const built = `${g.id}|${g.spec}`;
  if (panel._built !== built) {
    panel._built = built;
    panel._drawn = "";
    panel._rows.replaceChildren(...g.knobs.map((k) => ROWS[k.type](panel, k)));
  }
  const pending = !!S.pending;
  const busy = pending || Notes.hasDraft();
  const own = changed(g).length;
  const drawn = `${gi}|${shown.length}|${g.knobs.map((k) => valueOf(g, k)).join("|")}|${own}|${pending}|${busy}`;
  if (panel._drawn === drawn) return;
  panel._drawn = drawn;
  panel.setAttribute("aria-label", `Knobs of ${g.id}`);
  panel._name.textContent = panel._name.title = g.id;
  const several = shown.length > 1;
  panel._count.textContent = several ? `${gi + 1}/${shown.length}` : "";
  panel._count.hidden = panel._prev.hidden = panel._next.hidden = !several;
  for (const row of panel._rows.children) row._draw();
  const label = (b, title) => void (b.title = title);
  const wait = pending ? "Wait for the note being sent" : "Finish the open note first";
  panel._reset.disabled = !own;
  label(panel._reset, own ? "Put every knob back to the value in the code" : "Every knob is at the value in the code");
  panel._more.disabled = busy;
  label(panel._more, busy ? wait : "Ask for another knob, or another range");
  panel._keep.disabled = busy;
  label(panel._keep, busy ? wait : "Keep these values: write them into the code and remove the knobs");
}
