import { S } from "../state.js";
import { root } from "../mount.js";
import { isReviewers, ownValues, readTokens, resetOwn, reviewersCount, setOwn } from "./host.js";

// ── what the host's scripts may do with the page's variables ────────────────────────────────
// Code Mode's b42.tokens: list the design tokens, try a value for one on the whole page, say what
// was tried, put it back. A value is written as the design system's view writes one (host.js), so
// it stands among that view's changes, where the reviewer puts it back or sends it; nothing is
// sent from here. No rule or selector is taken: the one in effect is meant. A variable is given a
// value of the kind it has, and the kinds are the visual ones below. A variable of any other kind
// (an address, a page's own text, an animation's name) is not listed and cannot be set.
const MAX_WRITTEN = 200;
const MAX_NUMBER = 10000;
/** Variables a script may have set at once. */
const MAX_OWN = 40;
/** A reply's lists, in bytes of JSON: a script's result is 64 KB in all. */
const MAX_BYTES = 48 * 1024;
const NAME = /^--[a-zA-Z0-9_-]{1,60}$/;

const MATH = ["", "calc", "min", "max", "clamp"];
const COLOURS = [...MATH, "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color", "color-mix", "light-dark"];
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const PART = /^-?(\d+\.?\d*|\.\d+)(%|deg|turn|rad)?$/;
const takes = (prop) => (v) => CSS.supports(prop, v);
/** kind → the functions its values may use, whether a value is one, and what to say it takes. */
const KINDS = {
  colour: { fns: COLOURS, is: takes("color"), says: "a CSS color, such as #ff2700 or oklch(0.7 0.2 150)" },
  // (text-indent: any length or percentage, below zero too, and no `auto`.)
  size: { fns: MATH, is: takes("text-indent"), says: "a length with its unit, such as 12px or 0.75rem" },
  number: { fns: [""], is: (v) => NUMBER.test(v), says: "a plain number" },
  time: { fns: MATH, is: takes("transition-delay"), says: "a time, such as 200ms" },
  ease: { fns: ["cubic-bezier", "linear", "steps"], is: takes("transition-timing-function"), says: "an easing, such as ease-out or cubic-bezier(0.2, 0, 0, 1)" },
  shadow: { fns: COLOURS, is: takes("box-shadow"), says: "a box-shadow, such as 0 1px 2px rgb(0 0 0 / 0.2)" },
  font: { fns: [], is: takes("font-family"), says: "font family names without quotes, such as Inter, sans-serif" },
};

const cut = (s, max = 200) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** What a variable takes, from the value the page gives it: [{ kind, bare? }]. */
function kindsOf(t) {
  if (!KINDS[t.kind]) return [];
  // (`--radius: 0` is a number as it is written, and as likely a length.)
  if (t.kind === "number" && t.size === 0) return [{ kind: "number" }, { kind: "size" }];
  return [t.bare ? { kind: t.kind, bare: t.bare } : { kind: t.kind }];
}

/** Whether `v` (its variables put in) is a value of this kind. */
function isOf({ kind, bare }, v) {
  if (!bare) return KINDS[kind].is(v);
  // A colour's numbers alone, written as its uses wrap them.
  const parts = v.split(bare.commas ? /\s*,\s*/ : /\s+/);
  return parts.length === 3 && parts.every((p) => PART.test(p)) && CSS.supports("color", `${bare.fn}(${v})`);
}
const says = ({ kind, bare }) => (bare ? `the three numbers of ${bare.fn}() alone, ${bare.commas ? "with commas" : "with spaces"}` : KINDS[kind].says);

/** The value as it will be written. By its characters and functions first, so that nothing in it
 *  can end the declaration or load anything; by the browser, for the kind, later (setOwn). */
function plainValue(name, raw) {
  const no = (why) => new Error(`${name} ${why}`);
  if (typeof raw !== "string") throw no("needs its value as text, with its unit");
  const v = raw.trim().replace(/ +/g, " ");
  if (!v || raw.length > MAX_WRITTEN) throw no(`needs a value of 1 to ${MAX_WRITTEN} characters`);
  if (!/^[\w#%.,()+*/ -]+$/.test(v) || v.includes("/*")) throw no("takes one plain value: no quotes, semicolons, comments, addresses or !important");
  let open = 0;
  for (const c of v) if ((open += c === "(" ? 1 : c === ")" ? -1 : 0) < 0) break;
  if (open) throw no("has a bracket that is not closed");
  if (/(^|[^\w-])(inherit|initial|unset|revert|revert-layer|revert-rule|infinity|nan)(?![\w-])/i.test(v)) throw no("takes a value of its own, not a CSS-wide keyword");
  return v;
}

const VAR = /\bvar\( ?(--[\w-]{1,60}) ?\)/g;

/** The kinds `t` takes, `v` being one of them; throws where it is not. */
function check(t, v, kept) {
  const no = (why) => new Error(`${t.name} ${why}`);
  const kinds = kept || kindsOf(t);
  if (!kinds.length) throw no("is not a color, size, number, time, easing, shadow or font: it cannot be previewed");
  const plain = v.replace(VAR, "0"); // (variables aside: their names may hold digits)
  const fns = [...plain.matchAll(/([\w-]*)\(/g)].map((m) => m[1].toLowerCase());
  if (fns.includes("var")) throw no("takes a variable as var(--name), without a fallback");
  for (const m of plain.replace(/#[\da-f]+/gi, "").matchAll(/\d*\.?\d+(?:e[+-]?\d+)?/gi))
    if (Number(m[0]) > MAX_NUMBER) throw no(`has a number over ${MAX_NUMBER}`);
  const cs = getComputedStyle(document.documentElement);
  const resolved = v.replace(VAR, (_, name) => {
    const is = cs.getPropertyValue(name).trim();
    if (!is) throw no(`names ${name}, a variable the page's root does not have`);
    return is;
  });
  if (!kinds.some((k) => fns.every((f) => KINDS[k.kind].fns.includes(f)) && isOf(k, resolved))) throw no(`takes ${kinds.map(says).join(", or ")}`);
  return kinds;
}

const bytes = (x) => new TextEncoder().encode(JSON.stringify(x)).length + 1;
/** As many of these as a reply holds. */
function fit(items) {
  const out = [];
  let left = MAX_BYTES;
  for (const x of items) if ((left -= bytes(x)) >= 0) out.push(x);
    else break;
  return out;
}
const told = (o) => ({ ...o, was: cut(o.was), ...(o.shown ? { shown: cut(o.shown) } : {}) });

/** `key`: only the names with this in them. */
function list(key) {
  const { tokens, unread, partial } = readTokens();
  const own = new Set(ownValues().map((o) => o.name));
  const part = key?.toLowerCase();
  const all = tokens.filter((t) => (own.has(t.name) || kindsOf(t).length) && (!part || t.name.toLowerCase().includes(part)));
  // (Where they do not all fit, the ones the page uses most.)
  const some = fit([...all].sort((a, b) => b.uses - a.uses).map((t) => {
    const on = t.where.find((w) => w.on) || (t.local ? t.where[0] : undefined);
    return {
      name: t.name,
      kind: t.kind === "colour" ? "color" : t.kind,
      value: cut(t.value),
      uses: t.uses,
      ...(on ? { scope: on.scope } : {}),
      ...(on && on.value.includes("var(") ? { written: cut(on.value) } : {}),
      ...(t.bare ? { wrap: t.bare.fn } : {}),
      ...(t.local ? { local: true } : {}),
      ...(own.has(t.name) ? { preview: true } : {}),
      ...(isReviewers(t.name) ? { reviewer: true } : {}),
    };
  }));
  return {
    tokens: some.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })),
    total: all.length,
    partial: partial || some.length < all.length,
    unread,
  };
}

/** One thing done with the page's variables by the host, at once; plain JSON comes back, and what
 *  cannot be done throws, with words for the agent.
 *  @param {{ op: string, key?: string, value?: unknown }} command
 *  @returns {any} */
export function tokenCommand(command) {
  const { op, key, value } = command || /** @type {any} */ ({});
  if (!["tokens.list", "tokens.set", "tokens.diff", "tokens.reset"].includes(op)) throw new Error(`Unknown tokens command: ${String(op).slice(0, 40)}`);
  if (!root) throw new Error("The page is not ready");
  if (key !== undefined && (typeof key !== "string" || !key || key.length > 62)) throw new Error("The token's name must be text, such as --brand");
  if (op === "tokens.list") return list(key);
  if (op === "tokens.diff") {
    const all = ownValues().filter((o) => key === undefined || o.name === key);
    const changes = fit(all.map(told));
    return { changes, partial: changes.length < all.length, reviewer: reviewersCount() };
  }
  // The picture being taken is of the page as it is.
  if (S.pending) throw new Error("Wait for the note being sent");
  if (key !== undefined && !NAME.test(key)) throw new Error("The token's name must be a CSS variable's, such as --brand");
  if (op === "tokens.reset") return { reset: resetOwn(key), reviewer: reviewersCount() };
  if (key === undefined) throw new Error("tokens.set needs the token's name");
  const v = plainValue(key, value);
  const own = new Set(ownValues().map((o) => o.name));
  if (!own.has(key) && own.size >= MAX_OWN) throw new Error(`${MAX_OWN} token previews is the limit: reset some first`);
  return told(setOwn(key, v, (t, kept) => check(t, v, kept)));
}
