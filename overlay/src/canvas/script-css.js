import { SIDES } from "./select.js";
import { supports } from "./css.js";

// ── what a host's script may write ──────────────────────────────────────────────────────────
// b42.canvas.set takes one declaration, and only of the kinds below. The properties are a list:
// none of them can load anything (no images, filters, fonts by name, `content`), take the element
// out of the page's layout (position, z-index, transforms) or animate it. The value is checked by
// its characters and its functions first, so nothing in it can end the declaration, and only then
// by the browser, for the property.
const WRITABLE = new Set([
  "display", "box-sizing", "width", "height", "min-width", "max-width", "min-height", "max-height", "aspect-ratio",
  "padding", "margin", ...SIDES.flatMap((s) => [`padding-${s}`, `margin-${s}`]),
  "gap", "row-gap", "column-gap", "flex-direction", "flex-wrap", "flex-grow", "flex-shrink", "flex-basis", "order",
  "align-items", "align-self", "align-content", "justify-content", "justify-items", "justify-self",
  "grid-template-columns", "grid-template-rows", "overflow", "overflow-x", "overflow-y", "object-fit",
  "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "word-spacing",
  "text-align", "text-transform", "text-decoration-line", "text-overflow", "text-wrap", "white-space",
  "color", "background-color", "opacity", "box-shadow",
  "border-width", "border-style", "border-color", ...SIDES.flatMap((s) => [`border-${s}-width`, `border-${s}-style`, `border-${s}-color`]),
  "border-radius", "border-top-left-radius", "border-top-right-radius", "border-bottom-right-radius", "border-bottom-left-radius",
  "outline-width", "outline-style", "outline-color", "outline-offset",
]);
// (Not `none`: an element is hidden with the reviewer's own Delete, which the tree marks.)
const DISPLAYS = new Set(["block", "inline", "inline-block", "flex", "inline-flex", "grid", "inline-grid", "flow-root"]);
const FUNCTIONS = new Set(["", "calc", "min", "max", "clamp", "minmax", "repeat", "fit-content",
  "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color", "color-mix"]);
const MAX_WRITTEN = 200;
const MAX_NUMBER = 10000;
const MAX_REPEAT = 24;

const short = (s) => (s.length > 40 ? `${s.slice(0, 39)}…` : s);

/** Whether every bracket in a value is closed. CSS.supports() closes what is left open at the end,
 *  and in the rule it would take in what comes after it. */
const whole = (v) => {
  let open = 0;
  for (const c of v) if ((open += c === "(" ? 1 : c === ")" ? -1 : 0) < 0) return false;
  return !open;
};

export function writableProperty(key) {
  if (typeof key !== "string" || !key || key.length > 64) throw new Error("set: the property must be a CSS property's name");
  const prop = key.trim().replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`); // (fontSize is font-size)
  if (!WRITABLE.has(prop)) throw new Error(`set: "${short(key)}" is not a property that can be previewed here. Size, spacing, flex and grid, type, colour, border, outline, box-shadow and opacity can.`);
  return prop;
}

/** The value as it will be written. Throws when it is not one plain value of `prop`, or names a
 *  variable one of the elements does not have: the browser takes any var() until it is used. */
export function writableValue(prop, raw, els) {
  const no = (why) => new Error(`set: ${prop} ${why}`);
  if (typeof raw !== "string") throw no("needs its value as text, with its unit");
  const v = raw.trim().replace(/ +/g, " ");
  if (!v || v.length > MAX_WRITTEN) throw no(`needs a value of 1 to ${MAX_WRITTEN} characters`);
  if (!/^[\w#%.,()+*/ -]+$/.test(v) || v.includes("/*")) throw no("takes one plain value: no quotes, semicolons, comments, addresses or !important");
  if (!whole(v)) throw no("has an unclosed bracket");
  const VAR = /\bvar\( ?(--[\w-]{1,60}) ?\)/g;
  const plain = v.replace(VAR, "0"); // (variables aside: their names may hold digits)
  for (const m of plain.matchAll(/([\w-]*)\(/g))
    if (!FUNCTIONS.has(m[1].toLowerCase())) throw no(m[1].toLowerCase() === "var" ? "takes a variable as var(--name), without a fallback" : `cannot use ${short(m[1])}()`);
  for (const m of plain.replace(/#[\da-f]+/gi, "").matchAll(/\d*\.?\d+(?:e[+-]?\d+)?/gi))
    if (Number(m[0]) > MAX_NUMBER) throw no(`has a number over ${MAX_NUMBER}`);
  for (const m of plain.matchAll(/\brepeat\( ?([^,)]*)/gi))
    if (!/^auto-fi(ll|t) ?$/i.test(m[1]) && !(/^\d+ ?$/.test(m[1]) && Number(m[1]) <= MAX_REPEAT)) throw no(`can repeat ${MAX_REPEAT} tracks at most`);
  if (prop === "display" && !DISPLAYS.has(v.toLowerCase())) throw no(`can be ${[...DISPLAYS].join(", ")}`);
  for (const el of els) {
    const cs = getComputedStyle(el);
    const resolved = v.replace(VAR, (_, name) => {
      const is = cs.getPropertyValue(name).trim();
      if (!is) throw no(`names ${short(name)}, a variable the selection does not have`);
      return is;
    });
    if (!supports(prop, resolved) || /!/.test(resolved)) throw no(`does not take "${short(v)}"`);
  }
  return v;
}
