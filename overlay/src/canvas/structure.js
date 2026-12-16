// The inspector still edits one element. A range extends that selection for Group only.
import { C } from "./state.js";
import { treeKids } from "./tree.js";
import { select } from "./select.js";
import { groupSelection, moveInto, wrapSel } from "./copies.js";
import { flash, hush } from "./bar.js";
import { kick } from "../render.js";

export let range = [];
export let moving = false;

export function clearStructure() {
  range = [];
  moving = false;
}

export function cancelStructure() {
  if (!range.length && !moving) return false;
  clearStructure();
  hush();
  kick();
  return true;
}

export function startMove() {
  if (!C.sel) return;
  range = [];
  moving = true;
  flash("Click a destination on the page or in the tree · Esc cancels");
  kick();
}

export function chooseElement(el, extend = false) {
  const anchor = C.sel;
  if (moving && anchor) {
    cancelStructure();
    if (el && el !== anchor) moveInto(anchor, el);
    return;
  }
  if (!extend || !anchor || !el) return select(el);
  // A click on a label inside the next card extends to the whole card.
  const parent = anchor.parentElement;
  while (el && el.parentElement !== parent) el = el.parentElement;
  if (!el || !parent) return flash("Choose another element in the same container");
  const siblings = treeKids(parent);
  const a = siblings.indexOf(anchor), b = siblings.indexOf(el);
  if (a < 0 || b < 0) return;
  if (Math.abs(a - b) >= 40) return flash("Group up to 40 elements at once");
  range = a === b ? [] : siblings.slice(Math.min(a, b), Math.max(a, b) + 1);
  hush();
  kick();
}

export function wrapSelection() {
  if (!range.length) return wrapSel();
  const elements = range;
  clearStructure();
  if (!elements.includes(C.sel) || elements.some((el) => !el.isConnected || el.parentElement !== C.sel.parentElement))
    return flash("The page changed. Select the elements again.");
  groupSelection(elements);
}
