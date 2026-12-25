import { attached } from "../frames.js";
import { S } from "../state.js";
import { bboxOf, describe, docToViewRect, round, toView, union, vp } from "../page.js";
import { openCard, setHint } from "./card.js";
import { setTemplate } from "./templates.js";
import { setImages } from "./pictures.js";
import { hasDraft } from "./draft.js";
import { textarea } from "./mount.js";
import { dispatch } from "../sent.js";
import { setBrush } from "../mode.js";
import * as Rounds from "../variant-rounds.js";
import { keepMoved, readyKeep } from "../variants.js";

// ── submit ──────────────────────────────────────────────────────────────────────────────────
export function submit(background, template = S.template) {
  const text = textarea.value.trim();
  // (A drawing or a pasted picture says it without words: prompt.js names such a note.)
  if (!text && !template && !S.strokes.length && !S.images.length) return;
  if (!hasDraft()) return setHint("Its element is not on the page: click one");
  const stale = template === "keep" ? readyKeep() : "";
  if (stale) return setHint(stale);
  // Worked out as the note goes, and not when its card opened: a card closed again stops nothing.
  const source = (template === "keep" && !keepMoved()) || template === "variant-round" ? Rounds.sourceOf(S.sel.filter(attached)) : "";
  const targets = S.sel.filter(attached).map(describe);
  const area = S.area ? round(docToViewRect(S.area)) : null;
  const strokes = S.strokes.map((s) => s.map(toView).map(([x, y]) => [Math.round(x), Math.round(y)]));
  const bounds = union([...targets.map((t) => t.rect), area, ...strokes.map(bboxOf)]);
  const note = {
    id: `n_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    text,
    url: location.href,
    title: document.title,
    viewport: vp(),
    targets,
    area,
    strokes,
    bounds: bounds && round(bounds),
    time: Date.now(),
    ...(background ? { lane: /** @type {const} */ ("bg") } : {}),
    ...(S.images.length ? { images: S.images } : {}),
    ...(template ? { template } : {}),
    ...(source ? { supersedesVariant: source } : {}),
  };
  if (template === "variants") Rounds.asked(note.id);
  else if (template === "variant-round") {
    const mark = (name) => S.sel[0]?.getAttribute(name) || "";
    Rounds.asked(note.id, mark("data-b42-variants"), source || mark("data-b42-round"));
  }
  if (source) Rounds.superseded(source);
  setBrush(false);
  dispatch(note);
}

/** The host did not take the note: its card opens again with the words in it, and says why. */
export function refuse(say) {
  openCard();
  setHint(say);
}

/** A note was taken (this mode's or another's): the words, pictures, template and marks of the
 *  note go. (S.sel, the sent note's outlines whatever made it, goes in finishCapture.) */
export function finish() {
  S.area = null;
  S.strokes = [];
  textarea.value = "";
  setImages([]);
  setTemplate(null);
}
