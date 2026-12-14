// ── Edit's states playground: its toolbar ───────────────────────────────────────────────────
// One compact bar at the top of the stage, in place of the old "States · S or Esc to leave" chip:
// which states are shown (Default always), what text the element is tried with (its own
// always), the backdrop, the layout and the zoom, and a way out. It owns nothing: every change is
// a patch handed to onChange, and update() draws what the caller says is so. Fields and buttons
// are made once and only changed after, so a field being typed in keeps its caret and focus.
//
// The page never sees a press on it: the layer stops the pointer and focus of its own UI at the
// window (input.js). The keyboard in it is the layer's too (typedInOurs): its keys reach here
// only when the layer's own key handler did not take them.

/** @typedef {{ theme: "auto" | "light" | "dark", zoom: number, layout: "auto" | "row" | "column", hidden: string[], presets: string[], custom: Record<string, string> }} StatesConfig */
/** A piece of the element's text that Custom can change: its key, its own words, and what it is. @typedef {{ key: string, orig: string, kind: "text" | "placeholder" | "value" }} ContentSlot */

import { contentLabel, PRESETS } from "./states-content.js";

/** The most of the element's texts the Custom editor shows (the first ones, in the plan's order). */
export const MAX_FIELDS = 8;
/** The menu's names for the presets, where the stage chip's short one would not say enough. */
const presetName = (id) => id === "rtl" ? "Right to left" : contentLabel(id);
const KIND = { text: "", placeholder: "Placeholder", value: "Value" };
/** A text quoted for a label: short, on one line. */
const quote = (/** @type {string} */ t) => {
  const s = String(t || "").replace(/\s+/g, " ").trim();
  return s ? `“${s.length > 40 ? s.slice(0, 39) + "…" : s}”` : "(empty)";
};

const STOPS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 3, 4];

const svg = (/** @type {string} */ d) =>
  `<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  auto: svg('<circle cx="8" cy="8" r="5.25"/><path d="M8 2.75v10.5A5.25 5.25 0 0 0 8 2.75z" fill="currentColor"/>'),
  light: svg('<circle cx="8" cy="8" r="2.75"/><path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1 1M11.4 11.4l1 1M3.6 12.4l1-1M11.4 4.6l1-1"/>'),
  dark: svg('<path d="M13 9.6A5.25 5.25 0 1 1 6.4 3a4.2 4.2 0 0 0 6.6 6.6z"/>'),
  grid: svg('<rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="9" y="2.5" width="4.5" height="4.5" rx="1"/><rect x="2.5" y="9" width="4.5" height="4.5" rx="1"/><rect x="9" y="9" width="4.5" height="4.5" rx="1"/>'),
  row: svg('<rect x="1.75" y="5" width="3.5" height="6" rx="1"/><rect x="6.25" y="5" width="3.5" height="6" rx="1"/><rect x="10.75" y="5" width="3.5" height="6" rx="1"/>'),
  column: svg('<rect x="5" y="1.75" width="6" height="3.5" rx="1"/><rect x="5" y="6.25" width="6" height="3.5" rx="1"/><rect x="5" y="10.75" width="6" height="3.5" rx="1"/>'),
  minus: svg('<path d="M4 8h8"/>'),
  plus: svg('<path d="M4 8h8M8 4v8"/>'),
  close: svg('<path d="M4.5 4.5l7 7M11.5 4.5l-7 7"/>'),
  undo: '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 4.5h4a2.5 2.5 0 0 1 0 5H5"/><path d="M5.5 2.5l-2 2 2 2"/></svg>',
  caret: '<svg viewBox="0 0 10 10" width="10" height="10" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 4l2.5 2.5L7.5 4"/></svg>',
  check: '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.2l2.3 2.3 4.7-5"/></svg>',
};

/** @param {string} tag @param {string} [cls] @param {Record<string, string>} [attrs] */
function el(tag, cls, attrs) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (attrs) for (const k in attrs) n.setAttribute(k, attrs[k]);
  return n;
}
/** @param {string} label @param {string} html @param {string} [cls] */
function button(label, html, cls = "st-btn") {
  const b = /** @type {HTMLButtonElement} */ (el("button", cls, { type: "button", "aria-label": label, title: label }));
  b.innerHTML = html;
  return b;
}
const setText = (/** @type {Element} */ n, /** @type {string} */ t) => {
  if (n.textContent !== t) n.textContent = t;
};
const setAttr = (/** @type {Element} */ n, /** @type {string} */ k, /** @type {string | null} */ v) => {
  if (v === null) n.removeAttribute(k);
  else if (n.getAttribute(k) !== v) n.setAttribute(k, v);
};

/**
 * @param {HTMLElement} parent the stage's .st-labels, in the layer's shadow root
 * @param {(patch: Partial<StatesConfig>) => void} onChange
 * @param {() => void} onClose
 */
export function createStatesToolbar(parent, onChange, onClose) {
  /** @type {StatesConfig} */
  let config = { theme: "auto", zoom: 0, layout: "auto", hidden: [], presets: [], custom: {} };
  /** The element's texts in the editor (the first MAX_FIELDS of the plan). @type {ContentSlot[]} */
  let slots = [];
  /** @type {string[]} */
  let available = [];
  let scale = 1;

  const root = el("div", "st-toolbar");
  const track = el("div", "st-track", { role: "toolbar", "aria-label": "States playground" });
  root.append(track);

  // ── the two menus' buttons ──
  const statesBtn = button("States shown", "", "st-btn st-menu-btn");
  statesBtn.innerHTML = `<span class="st-lbl">States</span><span class="st-count"></span>${ICON.caret}`;
  setAttr(statesBtn, "aria-haspopup", "menu");
  setAttr(statesBtn, "aria-expanded", "false");
  const contentBtn = button("Content previews", "", "st-btn st-menu-btn");
  contentBtn.innerHTML = `<span class="st-lbl">Content</span><span class="st-count"></span>${ICON.caret}`;
  setAttr(contentBtn, "aria-haspopup", "dialog");
  setAttr(contentBtn, "aria-expanded", "false");

  // ── segmented groups: a radio group each ──
  /** @param {string} label @param {{ v: string, label: string, icon: string }[]} opts @param {(v: string) => void} pick */
  function segmented(label, opts, pick) {
    const g = el("div", "st-seg", { role: "radiogroup", "aria-label": label });
    /** @type {Map<string, HTMLButtonElement>} */
    const by = new Map();
    for (const o of opts) {
      const b = button(`${label}: ${o.label}`, o.icon, "st-btn st-icon");
      setAttr(b, "role", "radio");
      b.dataset.v = o.v;
      b.addEventListener("click", () => pick(o.v));
      by.set(o.v, b);
      g.append(b);
    }
    // One stop for Tab, the arrows move between the options (and pick, as radios do).
    g.addEventListener("keydown", (e) => {
      const k = e.key;
      if (k !== "ArrowLeft" && k !== "ArrowRight" && k !== "ArrowUp" && k !== "ArrowDown") return;
      const list = [...by.values()], i = list.indexOf(/** @type {any} */ (e.target));
      if (i < 0) return;
      e.preventDefault();
      e.stopPropagation();
      const n = list[(i + (k === "ArrowLeft" || k === "ArrowUp" ? list.length - 1 : 1)) % list.length];
      n.focus();
      n.click();
    });
    return {
      g,
      /** @param {string} v */
      set(v) {
        for (const [k, b] of by) {
          const on = k === v;
          setAttr(b, "aria-checked", String(on));
          b.tabIndex = on ? 0 : -1;
          b.classList.toggle("on", on);
        }
      },
    };
  }
  const theme = segmented(
    "Backdrop",
    [
      { v: "auto", label: "As the page", icon: ICON.auto },
      { v: "light", label: "Light", icon: ICON.light },
      { v: "dark", label: "Dark", icon: ICON.dark },
    ],
    (v) => v !== config.theme && onChange({ theme: /** @type {any} */ (v) }),
  );
  const layout = segmented(
    "Layout",
    [
      { v: "auto", label: "Auto", icon: ICON.grid },
      { v: "row", label: "States across", icon: ICON.row },
      { v: "column", label: "States down", icon: ICON.column },
    ],
    (v) => v !== config.layout && onChange({ layout: /** @type {any} */ (v) }),
  );

  // ── zoom: out, the value (Fit ⇄ 100%), in ──
  const zoom = el("div", "st-seg st-zoom", { role: "group", "aria-label": "Zoom" });
  const zOut = button("Zoom out", ICON.minus, "st-btn st-icon st-zstep");
  const zVal = button("Zoom", "", "st-btn st-zval");
  const zIn = button("Zoom in", ICON.plus, "st-btn st-icon st-zstep");
  zoom.append(zOut, zVal, zIn);
  zOut.addEventListener("click", () => {
    const s = [...STOPS].reverse().find((x) => x < scale - 0.005);
    if (s) onChange({ zoom: s });
  });
  zIn.addEventListener("click", () => {
    const s = STOPS.find((x) => x > scale + 0.005);
    if (s) onChange({ zoom: s });
  });
  zVal.addEventListener("click", () => onChange({ zoom: config.zoom ? 0 : 1 }));

  const close = button("Leave states", ICON.close, "st-btn st-icon st-close");
  close.addEventListener("click", () => onClose());

  const sep = () => el("span", "st-sep", { "aria-hidden": "true" });
  track.append(statesBtn, contentBtn, sep(), theme.g, layout.g, sep(), zoom, sep(), close);

  // ── the menus ──
  /** @param {string} label */
  function menu(label) {
    const m = el("div", "st-menu", { role: "menu", "aria-label": label });
    m.hidden = true;
    root.append(m);
    return m;
  }
  /** @param {HTMLElement} m @param {string} label @param {(on: boolean) => void} [toggle] */
  function item(m, label, toggle) {
    const b = /** @type {HTMLButtonElement} */ (el("button", "st-item", { type: "button", role: "menuitemcheckbox", tabindex: "-1" }));
    b.innerHTML = `<span class="st-check">${ICON.check}</span><span class="st-name"></span>`;
    setText(/** @type {Element} */ (b.querySelector(".st-name")), label);
    if (toggle) b.addEventListener("click", () => toggle(b.getAttribute("aria-checked") !== "true"));
    else {
      b.setAttribute("aria-disabled", "true");
      b.setAttribute("aria-checked", "true");
    }
    m.append(b);
    return b;
  }
  const stMenu = menu("States shown");
  const stHead = el("div", "st-head");
  const stHint = el("span", "st-hint");
  setText(stHint, "Show");
  const stAll = /** @type {HTMLButtonElement} */ (el("button", "st-link", { type: "button", tabindex: "-1" }));
  setText(stAll, "All");
  stAll.addEventListener("click", () => config.hidden.length && onChange({ hidden: [] }));
  stHead.append(stHint, stAll);
  stMenu.append(stHead);
  item(stMenu, "Default");
  /** @type {Map<string, HTMLButtonElement>} */
  const stItems = new Map();

  // Content is a dialog, not a menu: besides its presets (a menu of checkboxes) it holds the
  // Custom editor's fields, and a menu may hold only items.
  const ctMenu = el("div", "st-menu st-content", { role: "dialog", "aria-label": "Content previews" });
  ctMenu.hidden = true;
  root.append(ctMenu);
  const ctList = el("div", "st-list", { role: "menu", "aria-label": "Content previews" });
  ctMenu.append(ctList);
  item(ctList, "Original");
  /** @type {Map<string, HTMLButtonElement>} */
  const ctItems = new Map();
  for (const id of PRESETS) {
    const b = item(ctList, presetName(id), (on) => {
      const has = config.presets.includes(id);
      if (id === "custom") return toggleCustom(on);
      if (on === has) return;
      send({ presets: on ? [...config.presets, id] : config.presets.filter((x) => x !== id) });
    });
    b.dataset.preset = id;
    ctItems.set(id, b);
  }
  const ctNote = el("div", "st-note");
  ctNote.hidden = true;
  ctMenu.append(ctNote);

  // ── Custom: a field for each of the element's texts, filled with its own words ──
  // A text is edited when its field says something other than its own words ("" too: an empty
  // label is a case worth seeing). Custom shows only once something is edited, and goes again
  // when nothing is: typing turns it on, Reset (or putting every text back) turns it off.
  const edit = el("div", "st-edit", { role: "group", "aria-label": "Custom text" });
  const editHead = el("div", "st-head");
  const editTitle = el("span", "st-hint");
  setText(editTitle, "Custom text");
  const editReset = /** @type {HTMLButtonElement} */ (el("button", "st-link", { type: "button", tabindex: "-1", title: "Put back the element's own words" }));
  setText(editReset, "Reset");
  editHead.append(editTitle, editReset);
  const fieldsBox = el("div", "st-fields");
  const editMore = el("div", "st-note st-more");
  editMore.hidden = true;
  edit.append(editHead, fieldsBox, editMore);
  ctMenu.append(edit);
  editReset.addEventListener("click", () => {
    const had = shadow().activeElement === editReset;
    for (const r of rows.values()) r.inp.value = r.slot.orig;
    commit();
    if (had) rows.values().next().value?.inp.focus();
  });

  /** @typedef {{ slot: ContentSlot, row: HTMLElement, lbl: HTMLElement, kind: HTMLElement, inp: HTMLInputElement, undo: HTMLButtonElement }} Row */
  /** @type {Map<string, Row>} */
  const rows = new Map();
  let uid = 0;
  /** The press that focused a field: its mouseup must not undo the select-all of an unedited one. */
  let pressed = /** @type {HTMLInputElement | null} */ (null);

  /** @param {ContentSlot} slot @returns {Row} */
  function makeRow(slot) {
    const id = `st-f${++uid}`;
    const row = el("div", "st-field");
    const top = el("label", "st-field-lbl", { for: id });
    const lbl = el("span", "st-orig");
    const kind = el("span", "st-kind");
    top.append(lbl, kind);
    const line = el("div", "st-field-line");
    const inp = /** @type {HTMLInputElement} */ (
      el("input", "st-input", { id, type: "text", spellcheck: "false", autocomplete: "off", autocapitalize: "off", enterkeyhint: "done" })
    );
    const undo = /** @type {HTMLButtonElement} */ (el("button", "st-undo", { type: "button", tabindex: "-1" }));
    undo.innerHTML = ICON.undo;
    line.append(inp, undo);
    row.append(top, line);
    /** @type {Row} */
    const r = { slot, row, lbl, kind, inp, undo };
    inp.addEventListener("input", () => commit());
    inp.addEventListener("pointerdown", () => {
      pressed = shadow().activeElement === inp ? null : inp;
    });
    inp.addEventListener("focus", () => {
      // An unedited field is taken whole: typing replaces the element's words, not adds to them.
      if (inp.value === r.slot.orig) inp.select();
    });
    // A press places the caret after focus has run, so the select-all of a clicked field is
    // redone on its mouseup (not when the press dragged a selection of its own).
    inp.addEventListener("mouseup", (e) => {
      if (pressed === inp && inp.value === r.slot.orig && inp.selectionStart === inp.selectionEnd) {
        e.preventDefault();
        inp.select();
      }
      pressed = null;
    });
    inp.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return e.stopPropagation();
      if (e.key === "Escape") return; // the dialog's: it shuts
      e.stopPropagation(); // a field's keys are the field's: no toolbar keys, no "s" to leave
      if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        focusItem(ctMenu, e.key === "ArrowUp" ? -1 : 1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        closeMenu(true);
      } else if (e.key === "Tab") {
        // Tab goes from field to field; before the first, back to Custom; after the last, out
        // (the dialog shuts, as Tab out of its items does).
        const list = slots.map((s) => rows.get(s.key).inp);
        const i = list.indexOf(inp);
        const n = e.shiftKey ? (i > 0 ? list[i - 1] : ctItems.get("custom")) : list[i + 1];
        if (n) {
          e.preventDefault();
          n.focus();
        } else closeMenu(false);
      }
    });
    undo.addEventListener("click", () => {
      inp.value = r.slot.orig;
      commit();
      inp.focus();
    });
    return r;
  }

  /** The edits the fields say, over those of texts not in the editor now (kept, not shown). */
  function fieldEdits() {
    /** @type {Record<string, string>} */
    const next = { ...config.custom };
    for (const r of rows.values()) {
      if (r.inp.value === r.slot.orig) delete next[r.slot.key];
      else next[r.slot.key] = r.inp.value;
    }
    return next;
  }
  const anyEdit = (/** @type {Record<string, string>} */ c) => slots.some((s) => Object.prototype.hasOwnProperty.call(c, s.key));
  /** The fields' words become the config: Custom turns on with the first edit, off with the last. */
  function commit() {
    const next = fieldEdits();
    const same = Object.keys(next).length === Object.keys(config.custom).length && Object.keys(next).every((k) => config.custom[k] === next[k]);
    const has = anyEdit(next), on = config.presets.includes("custom");
    /** @type {Partial<StatesConfig>} */
    const patch = {};
    if (!same) patch.custom = next;
    if (has && !on) patch.presets = [...config.presets, "custom"];
    else if (!has && on) patch.presets = config.presets.filter((x) => x !== "custom");
    if (patch.custom || patch.presets) send(patch);
    else paintContent();
  }
  /** Custom from its checkbox: on with no edit yet, it goes to the first field instead (nothing to show). */
  function toggleCustom(/** @type {boolean} */ on) {
    const has = config.presets.includes("custom");
    if (on && !anyEdit(config.custom)) return rows.values().next().value?.inp.focus();
    if (on !== has) send({ presets: on ? [...config.presets, "custom"] : config.presets.filter((x) => x !== "custom") });
  }
  /** A patch goes to the caller and is taken as so at once: keys typed before its update() lands build on it. */
  function send(/** @type {Partial<StatesConfig>} */ patch) {
    config = { ...config, ...patch };
    paintContent();
    onChange(patch);
  }

  /** The Content dialog from config and slots: which presets are on, the fields' words and marks. */
  function paintContent() {
    for (const [id, b] of ctItems) setAttr(b, "aria-checked", String(config.presets.includes(id)));
    const on = slots.length ? PRESETS.filter((id) => config.presets.includes(id)) : [];
    setText(/** @type {Element} */ (contentBtn.querySelector(".st-count")), on.length ? `+${on.length}` : "");
    const active = shadow().activeElement;
    let edited = 0;
    for (const r of rows.values()) {
      const has = Object.prototype.hasOwnProperty.call(config.custom, r.slot.key);
      const want = has ? config.custom[r.slot.key] : r.slot.orig;
      // Never under the caret: the field being typed in is ahead of any config handed back.
      if (active !== r.inp && r.inp.value !== want) r.inp.value = want;
      const ed = r.inp.value !== r.slot.orig;
      if (ed) edited++;
      r.row.classList.toggle("edited", ed);
      r.undo.hidden = !ed;
    }
    editReset.hidden = !edited;
    if (!edited && active === editReset) rows.values().next().value?.inp.focus();
    edit.classList.toggle("on", config.presets.includes("custom"));
    setAttr(ctItems.get("custom") || editTitle, "aria-description", edited ? `${edited} edited` : null);
  }

  /** @type {{ m: HTMLElement, b: HTMLButtonElement } | null} */
  let open = null;
  const shadow = /** @returns {Document | ShadowRoot} */ () => /** @type {any} */ (root.getRootNode());
  const items = (/** @type {HTMLElement} */ m) =>
    /** @type {HTMLElement[]} */ ([...m.querySelectorAll(".st-item:not([hidden]), .st-link:not([hidden]), .st-input")]).filter(
      (n) => !n.hasAttribute("disabled") && n.getAttribute("aria-disabled") !== "true" && !(n.closest("[hidden]") && n.closest("[hidden]") !== m),
    );
  /** Focus moves by `d` among the menu's items (wrapping), or to its first (d 0). */
  function focusItem(/** @type {HTMLElement} */ m, /** @type {number} */ d) {
    const list = items(m);
    if (!list.length) return;
    const i = list.indexOf(/** @type {any} */ (shadow().activeElement));
    const n = d === 0 || i < 0 ? list[d < 0 ? list.length - 1 : 0] : list[(i + d + list.length) % list.length];
    n.focus();
  }
  function placeMenu() {
    if (!open) return;
    const { m, b } = open;
    const r = root.getBoundingClientRect(), br = b.getBoundingClientRect();
    const vw = document.documentElement.clientWidth;
    const w = m.offsetWidth;
    const left = Math.max(8, Math.min(br.left, vw - 8 - w)) - r.left;
    m.style.left = `${Math.round(left)}px`;
  }
  /** @param {HTMLElement} m @param {HTMLButtonElement} b @param {boolean} [keys] opened from the keyboard */
  function openMenu(m, b, keys) {
    if (open && open.m === m) return closeMenu(true);
    closeMenu(false);
    open = { m, b };
    m.hidden = false;
    setAttr(b, "aria-expanded", "true");
    b.classList.add("open");
    placeMenu();
    if (keys) focusItem(m, 0);
  }
  /** @param {boolean} refocus give focus back to the menu's button */
  function closeMenu(refocus) {
    if (!open) return;
    const { m, b } = open;
    open = null;
    m.hidden = true;
    setAttr(b, "aria-expanded", "false");
    b.classList.remove("open");
    if (refocus) b.focus();
  }
  statesBtn.addEventListener("click", (e) => openMenu(stMenu, statesBtn, e.detail === 0));
  contentBtn.addEventListener("click", (e) => openMenu(ctMenu, contentBtn, e.detail === 0));
  for (const [b, m] of /** @type {[HTMLButtonElement, HTMLElement][]} */ ([[statesBtn, stMenu], [contentBtn, ctMenu]]))
    b.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      e.stopPropagation();
      if (!open || open.m !== m) openMenu(m, b, false);
      focusItem(m, e.key === "ArrowUp" ? -1 : 0);
    });
  for (const m of [stMenu, ctMenu])
    m.addEventListener("keydown", (e) => {
      const k = e.key;
      if (k === "ArrowDown" || k === "ArrowUp") focusItem(m, k === "ArrowUp" ? -1 : 1);
      else if (k === "Home" || k === "End") {
        const list = items(m);
        list[k === "Home" ? 0 : list.length - 1]?.focus();
      } else if (k === "Tab") return closeMenu(false); // on along the page's order, from the button
      else if (k !== "Escape") return;
      else closeMenu(true);
      e.preventDefault();
      e.stopPropagation();
    });

  // The toolbar's own arrows: Left/Right go from button to button (a segmented group is one stop).
  track.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    const stops = /** @type {HTMLButtonElement[]} */ ([...track.querySelectorAll(".st-btn")]).filter((b) => b.tabIndex >= 0 && !b.disabled);
    const i = stops.indexOf(/** @type {any} */ (shadow().activeElement));
    if (i < 0) return;
    e.preventDefault();
    e.stopPropagation();
    stops[(i + (e.key === "ArrowLeft" ? stops.length - 1 : 1)) % stops.length].focus();
  });
  root.addEventListener("keydown", (e) => {
    if (e.isComposing || e.defaultPrevented) return;
    if (e.key === "Escape" || (e.key.toLowerCase() === "s" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape" && open) closeMenu(true);
      else if (!e.repeat) onClose();
    }
  });
  // Focus that leaves the toolbar and its menus (Tab out, a click elsewhere that takes it) shuts a menu.
  root.addEventListener("focusout", (e) => {
    const to = /** @type {Node | null} */ (e.relatedTarget);
    if (open && to && !root.contains(to)) closeMenu(false);
  });
  // A press on the toolbar is its own: the stage's handlers in the layer see none of it. (The page
  // sees none either: input.js.) Not a press in the custom field, whose caret needs the default.
  for (const t of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu", "wheel"])
    root.addEventListener(t, (e) => e.stopPropagation(), { passive: true });
  // A press outside: the layer stops page presses at the window before any listener of ours
  // could see them, so the stage passes them on (closeMenu); a press elsewhere in the layer is here.
  const outside = (/** @type {Event} */ e) => {
    if (open && !e.composedPath().includes(root)) closeMenu(false);
  };
  const sr = shadow();
  sr.addEventListener("pointerdown", outside, true);
  const onResize = () => (open ? placeMenu() : undefined);
  window.addEventListener("resize", onResize, { passive: true });
  const onBlur = () => closeMenu(false);
  window.addEventListener("blur", onBlur);

  parent.append(root);

  return {
    /**
     * @param {StatesConfig} c
     * @param {string[]} avail the element's states, not "default"
     * @param {"light" | "dark"} look the backdrop that is drawn
     * @param {number} s the zoom it is drawn at
     * @param {ContentSlot[] | null} [plan] the element's texts Custom can change, in order; none when it has none
     * @param {string} [hint] a word on the content shown in the dialog (and why it is off, with no plan)
     */
    update(c, avail, look, s, plan, hint) {
      const custom = c.custom && typeof c.custom === "object" ? c.custom : {};
      config = { ...c, hidden: c.hidden || [], presets: c.presets || [], custom };
      available = avail || [];
      scale = s || 1;
      root.classList.toggle("dark", look === "dark");
      theme.set(config.theme);
      layout.set(config.layout);

      // states
      for (const [name, b] of stItems)
        if (!available.includes(name)) {
          b.remove();
          stItems.delete(name);
        }
      available.forEach((name, i) => {
        let b = stItems.get(name);
        if (!b) {
          b = item(stMenu, name, (on) => {
            const was = config.hidden.includes(name);
            if (on === !was) return;
            onChange({ hidden: on ? config.hidden.filter((x) => x !== name) : [...config.hidden, name] });
          });
          stItems.set(name, b);
        }
        // Moving a focused button drops focus. Keep existing items in place on updates.
        const at = stMenu.children[i + 2]; // after the heading and Default
        if (at !== b) stMenu.insertBefore(b, at || null);
      });
      const shown = available.filter((n) => !config.hidden.includes(n)).length;
      for (const [name, b] of stItems) setAttr(b, "aria-checked", String(!config.hidden.includes(name)));
      setText(/** @type {Element} */ (statesBtn.querySelector(".st-count")), `${shown + 1}/${available.length + 1}`);
      stAll.hidden = !config.hidden.some((n) => available.includes(n));
      statesBtn.disabled = !available.length;
      setAttr(statesBtn, "title", available.length ? `States shown: ${shown + 1} of ${available.length + 1}` : "This element has no states but its own");

      // content
      const all = Array.isArray(plan) ? plan.filter((x) => x && typeof x.key === "string") : [];
      slots = all.slice(0, MAX_FIELDS);
      const none = !slots.length;
      contentBtn.disabled = none;
      setAttr(contentBtn, "title", none ? hint || "This element has no text to try" : "Content previews");
      for (const [k, r] of rows)
        if (!slots.some((x) => x.key === k)) {
          r.row.remove();
          rows.delete(k);
        }
      slots.forEach((slot, i) => {
        let r = rows.get(slot.key);
        if (!r) rows.set(slot.key, (r = makeRow(slot)));
        else if (r.slot.orig !== slot.orig && shadow().activeElement !== r.inp && r.inp.value === r.slot.orig) r.inp.value = slot.orig;
        r.slot = slot;
        setText(r.lbl, quote(slot.orig));
        setText(r.kind, KIND[slot.kind] || "");
        setAttr(r.lbl, "title", slot.orig.length > 40 ? slot.orig : null);
        setAttr(r.inp, "aria-label", `${KIND[slot.kind] || "Text"} ${quote(slot.orig)}`);
        setAttr(r.inp, "placeholder", slot.orig ? "Empty" : "Your own text…");
        setAttr(r.undo, "aria-label", `Put back ${quote(slot.orig)}`);
        setAttr(r.undo, "title", `Put back ${quote(slot.orig)}`);
        // Moving a focused field drops its focus: one already in its place stays where it is.
        const at = fieldsBox.children[i];
        if (at !== r.row) fieldsBox.insertBefore(r.row, at || null);
      });
      edit.hidden = none;
      setText(editMore, all.length > slots.length ? `${all.length - slots.length} more not shown` : "");
      editMore.hidden = all.length <= slots.length;
      setText(ctNote, hint || "");
      ctNote.hidden = none || !hint;
      paintContent();
      if (none && open && open.m === ctMenu) closeMenu(false);

      // zoom
      const pct = `${Math.round(scale * 100)}%`;
      setText(zVal, config.zoom ? pct : "Fit");
      zVal.classList.toggle("fit", !config.zoom);
      const zt = config.zoom ? `Zoom ${pct} · click to fit` : `Fit (${pct}) · click for 100%`;
      setAttr(zVal, "title", zt);
      setAttr(zVal, "aria-label", zt);
      zOut.disabled = !STOPS.some((x) => x < scale - 0.005);
      zIn.disabled = !STOPS.some((x) => x > scale + 0.005);

      if (open) placeMenu();
    },
    /** A press on the page shuts an open menu: the stage calls this, the layer having stopped the press. */
    closeMenu: () => closeMenu(false),
    /** Whether a menu is open (Escape shuts it before it leaves the stage). */
    menuOpen: () => !!open,
    destroy() {
      closeMenu(false);
      sr.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("blur", onBlur);
      root.remove();
    },
  };
}
