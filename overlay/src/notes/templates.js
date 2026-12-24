import { S } from "../state.js";
import { draftChanged } from "../draft.js";
import { drawCardSend, PLACEHOLDER } from "./card.js";
import { chip, menuEl, textarea } from "./mount.js";
import { kick } from "../render.js";

// ── templates ───────────────────────────────────────────────────────────────────────────────
// "/" lists kinds of work (variants, knobs, grade, …): at the start of a note, or after its words
// ("a mesh gradient here /knobs"). Picking one puts a chip on the card and takes the "/…" out of
// the words; whatever else is typed steers the template, and may be nothing.
const SLASH = /(^|\s)\/([a-z-]*)$/;
export function setTemplate(name) {
  S.template = name || null;
  S.menu = null;
  if (!chip) return;
  chip.hidden = !S.template;
  chip.textContent = S.template ? `/${S.template}` : "";
  const t = S.templates.find((x) => x.name === S.template);
  textarea.placeholder = t ? `${t.hint}. A note is optional` : PLACEHOLDER;
  drawCardSend();
  drawMenu();
}

export function updateMenu() {
  // (After words, only with the caret at the end and a letter typed: "and/or" and a path are words.)
  const atEnd = textarea.selectionEnd === textarea.value.length;
  const m = !S.template && S.templates.length && atEnd ? SLASH.exec(textarea.value) : null;
  const found = m && (m.index === 0 || m[2]) ? S.templates.filter((t) => t.name !== "keep" && t.name !== "bake" && t.name.startsWith(m[2])) : [];
  S.menu = found.length ? found : null;
  S.menuAt = Math.min(S.menuAt, Math.max(0, found.length - 1));
  drawMenu();
}

export function drawMenu() {
  if (!menuEl) return;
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
  textarea.value = textarea.value.replace(SLASH, "").trimEnd();
  setTemplate(t.name);
  draftChanged();
  textarea.focus({ preventScroll: true });
}
