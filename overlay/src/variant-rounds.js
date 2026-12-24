import { S } from "./state.js";

// ── the rounds of variants asked for ────────────────────────────────────────────────────────
// A /variants or +N note is answered in steps: the agent saves the first option at once and the
// others after it, and writes the note's id on the wrapper (data-b42-round). So the group that was
// asked for is known the moment it is on the page, whatever its name, and Compare opens on it by
// itself (variants.js), with no word from the agent. No other group has such an id, one left in
// the code by an earlier session neither.
//   waiting  not seen yet
//   open     Compare was opened for it: a reload while the agent works brings it back
//   closed   the reviewer closed it, or was comparing something else: only they open it again
// For the browser session, as the reviewer's marks are (variant-state.js).
const KEY = "b42-variant-rounds";
const MAX = 8;
const STATES = ["waiting", "open", "closed"];

// `from`, of a +N only, is the generation it replaces (or the mark that was on the group, "" for
// none, when that is of no note known here): the group keeps the old mark until the first save of
// the new round, and a /keep sent meanwhile is about the new one.
/** @typedef {{ note: string, group: string, state: "waiting" | "open" | "closed", from?: string }} Round */

/** @type {Round[]} */
let rounds = [];
try {
  const kept = JSON.parse(sessionStorage.getItem(KEY) || "[]");
  if (Array.isArray(kept)) rounds = kept.filter((r) => r && typeof r.note === "string" && typeof r.group === "string" && STATES.includes(r.state)).slice(-MAX);
} catch {}

function save() {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(rounds));
  } catch {}
}

/** A note asking for variants was sent: another round of `group`, or a new group. */
export function asked(note, group = "", from = /** @type {string | undefined} */ (undefined)) {
  rounds = [...rounds, { note, group, state: /** @type {const} */ ("waiting"), ...(from === undefined ? {} : { from }) }].slice(-MAX);
  save();
}

/** The host did not take the note: there is no such round. */
export function forget(note) {
  if (!rounds.some((r) => r.note === note)) return;
  rounds = rounds.filter((r) => r.note !== note);
  save();
}

/** @param {Round} r @param {Round["state"]} state */
export function set(r, state, group = r.group) {
  if (r.state === state && r.group === group) return;
  r.state = state;
  r.group = group;
  save();
}

/** The round whose options this group shows. */
export const roundOf = (g) => (g.round ? rounds.find((r) => r.note === g.round) : undefined);

const statusOf = (r) => S.pins.find((p) => p.id === r.note)?.status;
/** The agent is not done with it: a stopped or failed one is over, as a done one is. */
export const isLive = (r) => !["done", "failed", "stopped", undefined].includes(statusOf(r));

/** The note that makes the options of the one group all these elements are in, or "" when that is
 *  not certain. Read from the page now: a hot reload may have changed the mark since the last draw.
 *  From the group's mark it goes on to the rounds asked for since, which have saved nothing yet. */
export function sourceOf(els) {
  const wrappers = new Set(els.map((el) => el.closest("[data-b42-variants]")));
  const [w] = wrappers;
  if (wrappers.size !== 1 || !w || w.getAttribute("data-b42-kind") === "states") return "";
  const group = w.getAttribute("data-b42-variants");
  let mark = w.getAttribute("data-b42-round") || "";
  let found = rounds.find((r) => r.note === mark);
  // (Walked once: a round is always after the one it is from. A /variants round has no `from`: its
  // group may be one that workedOn() took it for, which is no proof.)
  for (const r of rounds) if (r.group === group && r.from === mark) mark = (found = r).note;
  return found?.note ?? "";
}

/** A /keep or +N of these options was sent: a last save on its way does not open Compare. */
export function superseded(note) {
  const r = rounds.find((x) => x.note === note);
  if (r) set(r, "closed");
}

/** The round the agent is at work on in this group: by its mark, or, from an agent that wrote
 *  none, the one that asked for this group or for one that has not been seen. */
export function workedOn(g) {
  const now = rounds.filter((r) => ["working", "asking"].includes(statusOf(r)));
  return now.find((r) => r.note === g.round) ?? now.find((r) => r.group === g.id) ?? (g.round ? undefined : now.find((r) => !r.group));
}

/** The reviewer opened or closed the comparison of a group. A round that has shown nothing yet
 *  is not what they closed. */
export function reviewed(g, state) {
  for (const r of rounds) if (r.note === g.round || (r.group === g.id && r.state !== "waiting")) set(r, state, g.id);
}
