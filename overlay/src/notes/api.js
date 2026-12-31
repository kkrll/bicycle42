import { CARD_HTML, closeCard, openCard } from "./card.js";
import { setTemplate, syncTemplates } from "./templates.js";
import { clearDraft, hasDraft, restore } from "./draft.js";
import { finish, refuse } from "./submit.js";
import { hideSent, showSent } from "./sent.js";
import { frame, INK_HTML, outlines } from "./frame.js";
import { drawShift, key, pointerCancel, pointerDown, pointerMove, pointerUp } from "./input.js";
import { mount, syncUi, textarea } from "./mount.js";

// ── what the rest of the overlay sees ───────────────────────────────────────────────────────
// Notes mode has no setOn: it is on when canvas and motion mode are off (mode.js).
export {
  /** The card's text field: where the note's words are typed, and the caret is kept. */
  textarea,
  INK_HTML as inkHtml, CARD_HTML as cardHtml, mount, syncUi, outlines, frame,
  pointerDown, pointerMove, pointerUp, pointerCancel, key,
  /** Shift pressed or let go: a drawing in progress turns straight, or free. */
  drawShift,
  /** A note in progress: something on the page is selected, framed or drawn for it. */
  hasDraft,
  clearDraft, restore, openCard, closeCard, setTemplate, syncTemplates,
  showSent, hideSent, refuse, finish,
};
