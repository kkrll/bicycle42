import { S } from "../state.js";
import { draftChanged } from "../draft.js";
import { drawCardSend, PLACEHOLDER } from "./card.js";
import { card, chip, menuEl, tbtn, textarea, thelp, tpop } from "./mount.js";
import { kick } from "../render.js";

// ── templates ───────────────────────────────────────────────────────────────────────────────
// "/" lists kinds of work (variants, knobs, grade, …): at the start of a note, after its words
// ("a mesh gradient here /knobs"), or from the card's "/" button. Picking one puts a chip on the
// card and takes any trailing "/…" out of the words; whatever else is typed steers the template,
// and may be nothing.
const SLASH = /(^|\s)\/([a-z-]*)$/;
const CMD_LEAVE_MS = 140;
let cmdOpen = false;
let cmdPinned = false;
let cmdTimer = 0;

const visibleTemplates = () => S.templates.filter((t) => t.name !== "keep" && t.name !== "bake");

function setCmdOpen(open) {
  clearTimeout(cmdTimer);
  cmdTimer = 0;
  if (cmdOpen === open) return false;
  cmdOpen = open;
  if (!open) cmdPinned = false;
  if (thelp) thelp.classList.toggle("open", open);
  if (tbtn) tbtn.setAttribute("aria-expanded", String(open));
  return true;
}

/** Closes the card's "/" popover if it is open, reporting whether it was. */
export function closeCmdMenu() {
  return setCmdOpen(false);
}

function markActiveCmd() {
  if (!tpop) return;
  for (const row of tpop.children) {
    row.classList.toggle("on", /** @type {HTMLElement} */ (row).dataset.name === S.template);
  }
}

/** Rebuilds the card's "/" popover whenever the host sends the template list. */
export function syncTemplates() {
  if (!thelp || !tpop) return;
  const list = visibleTemplates();
  thelp.hidden = list.length === 0;
  if (!list.length) {
    closeCmdMenu();
    tpop.replaceChildren();
    return;
  }
  tpop.replaceChildren(
    ...list.map((t) => {
      const row = document.createElement("div");
      row.className = `opt${t.name === S.template ? " on" : ""}`;
      row.setAttribute("role", "menuitem");
      row.dataset.name = t.name;
      const name = document.createElement("span");
      name.className = "opt-name";
      name.textContent = `/${t.name}`;
      const hint = document.createElement("span");
      hint.className = "opt-hint";
      hint.textContent = t.hint;
      row.append(name, hint);
      // mousedown keeps the caret in the textarea; click picks the template.
      row.addEventListener("mousedown", (e) => e.preventDefault());
      row.addEventListener("click", () => pickTemplate(t));
      return row;
    }),
  );
}

/** Wires the card's "/" button: opens on hover (with a brief leave grace for diagonal travel)
 *  and pins open on click; closes on pick, Escape, hovering "?", or clicking elsewhere. */
export function mountCmdMenu() {
  // pointerover/pointerout (not pointerenter/leave): oursOnly() re-dispatches bubbling events inside
  // the shadow root so the page never sees pointer activity on the card.
  thelp.addEventListener("pointerover", () => {
    clearTimeout(cmdTimer);
    cmdTimer = 0;
    if (!S.menu && !thelp.hidden) setCmdOpen(true);
  });
  thelp.addEventListener("pointerout", (e) => {
    if (!cmdOpen || cmdPinned) return;
    if (thelp.contains(/** @type {Node | null} */ (e.relatedTarget))) return;
    clearTimeout(cmdTimer);
    cmdTimer = window.setTimeout(() => setCmdOpen(false), CMD_LEAVE_MS);
  });
  tbtn.addEventListener("click", () => {
    if (thelp.hidden) return;
    if (cmdPinned) setCmdOpen(false);
    else {
      cmdPinned = true;
      setCmdOpen(true);
    }
  });
  tbtn.addEventListener("blur", () => closeCmdMenu());
  card.querySelector(".khelp").addEventListener("pointerover", () => closeCmdMenu());
  card.addEventListener("pointerdown", (e) => {
    if (cmdOpen && !thelp.contains(/** @type {Node | null} */ (e.target))) closeCmdMenu();
  });
  syncTemplates();
}

export function setTemplate(name) {
  S.template = name || null;
  S.menu = null;
  closeCmdMenu();
  chip.hidden = !S.template;
  chip.textContent = S.template ? `/${S.template}` : "";
  const t = S.templates.find((x) => x.name === S.template);
  textarea.placeholder = t ? `${t.hint}. A note is optional` : PLACEHOLDER;
  markActiveCmd();
  drawCardSend();
  drawMenu();
}

export function updateMenu() {
  // (After words, only with the caret at the end and a letter typed: "and/or" and a path are words.)
  const atEnd = textarea.selectionEnd === textarea.value.length;
  const m = !S.template && S.templates.length && atEnd ? SLASH.exec(textarea.value) : null;
  const found = m && (m.index === 0 || m[2]) ? visibleTemplates().filter((t) => t.name.startsWith(m[2])) : [];
  S.menu = found.length ? found : null;
  if (S.menu) closeCmdMenu();
  S.menuAt = Math.min(S.menuAt, Math.max(0, found.length - 1));
  drawMenu();
}

export function drawMenu() {
  menuEl.hidden = !S.menu;
  menuEl.replaceChildren(
    ...(S.menu || []).map((t, i) => {
      const row = document.createElement("div");
      row.className = `opt${i === S.menuAt ? " on" : ""}`;
      const name = document.createElement("span");
      name.className = "opt-name";
      name.textContent = `/${t.name}`;
      const hint = document.createElement("span");
      hint.className = "opt-hint";
      hint.textContent = t.hint;
      row.append(name, hint);
      // mousedown, not click: the textarea must keep the caret.
      row.addEventListener("mousedown", (e) => {
        e.preventDefault();
        pickTemplate(t);
      });
      return row;
    }),
  );
  kick();
}

/** The list closed without a pick: the "/…" that opened it goes, the words before it stay. */
export function dropSlash() {
  textarea.value = textarea.value.replace(SLASH, "").trimEnd();
  updateMenu();
}

export function pickTemplate(t) {
  if (SLASH.test(textarea.value)) textarea.value = textarea.value.replace(SLASH, "").trimEnd();
  setTemplate(t.name);
  draftChanged();
  textarea.focus({ preventScroll: true });
}
