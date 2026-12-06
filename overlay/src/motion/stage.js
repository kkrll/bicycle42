// Motion mode, the stage ("Only this"): the open element alone, in the middle of the view and
// large enough to look at, and stepping from one thing that moves to the next.
//
// Alone is model.js's rule (everything else hidden). The stage adds, as rules in the same
// stylesheet (never inline styles):
//  - where and how large: a transform on the body, which leaves the page's layout as it is (its
//    line breaks, its media queries; `zoom` would lay it out again). The element is put in the
//    middle with the whole of its motion in view (its box at several frames of what is open), and
//    a small one is enlarged, a larger one than the view made smaller;
//  - what is behind it: the colour, gradient or picture of what it lies on, whose own drawing is
//    hidden with the rest (white words on a dark section would be white on the page's white);
//  - no scrolling, which would take it out of the middle;
//  - what it is in, shown: a parent the page has faded out or taken out with display:none (an
//    invitation that goes once it is taken up, a closed menu) would leave the stage empty, and the
//    dock says that it was;
//  - and when nothing of that shows it (it is display:none itself, of no size, at opacity 0 at
//    every frame of what is open), the stage says so in the middle of the view, and why, rather
//    than show an empty page.
// The stage is on unless the reviewer switched it off (a link's hover colour reads best in place);
// it is down while a trigger is recorded and while review is off, and comes back after (staged).
// A body with a transform is what its `position: fixed` elements are placed in, so the box is
// measured with a transform that moves nothing already on, and only then is the real one written.

import { BOOST } from "../page.js";
import { apply, clamp, M, mq, pathOf, setStagePref, staged } from "./model.js";
import { flash } from "./draw.js";
import { look } from "./near.js";
import { root } from "../mount.js";
import { animOf, reveal, scrolled } from "./open.js";
import { rowNow, rows } from "./edit.js";

/** How much of the view the motion may fill, how long the longer side of a small element is made
 *  (px), and how many times larger at most. */
const FILL = 0.8, WANT = 320, MAX = 4;
const SAMPLES = [0, 0.25, 0.5, 0.75, 0.99999];

/** The box of the element through the whole of what is open, of whatever kind (where it is now
 *  and at several frames; the animation is put back where it was before anything is drawn): only
 *  frames where it has a size count. And whether any of those frames shows it (a size, drawn, and
 *  not at opacity 0). null: no frame gives it a size. */
function bounds(el) {
  const rects = [], one = () => {
    const l = look(el);
    if (l.box) rects.push(l.rect);
    return l.seen;
  };
  let seen = one();
  const o = M.open, a = o ? animOf() : null;
  // (A script's animation that has ended is left alone: seeking it would end it once more, and
  // its script would hear that.)
  if (a && a.effect && a.currentTime !== null && !scrolled(a) && (o.kind !== "script" || a.playState === "running" || a.playState === "paused")) {
    const t = a.effect.getComputedTiming(), was = a.currentTime, dur = +t.duration || 0;
    try {
      for (const p of SAMPLES) {
        a.currentTime = (+t.delay || 0) + p * dur;
        seen = one() || seen;
      }
    } catch {}
    try {
      a.currentTime = was;
    } catch {}
  }
  if (!rects.length) return { box: null, seen: false };
  const x = Math.min(...rects.map((r) => r.left)), y = Math.min(...rects.map((r) => r.top));
  return { box: { x, y, w: Math.max(...rects.map((r) => r.right)) - x, h: Math.max(...rects.map((r) => r.bottom)) - y }, seen };
}
/** What the element lies on: the background of its nearest parent that has one of its own. A
 *  colour as it is; a gradient or a picture as { image, color, size, position, repeat }, to be
 *  drawn over the whole view as it was over that parent. "" when that is the page's own
 *  background (the body's and the root's stay as they are). */
export function behind(el) {
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const cs = getComputedStyle(p), c = cs.backgroundColor, m = /^rgba\(.*,\s*([\d.]+)\)$/.exec(c) || /\/\s*([\d.]+)\s*\)$/.exec(c);
    const solid = (m ? +m[1] : 1) >= 0.9;
    if (cs.backgroundImage && cs.backgroundImage !== "none")
      return { image: cs.backgroundImage, color: solid ? c : "", size: cs.backgroundSize, position: cs.backgroundPosition, repeat: cs.backgroundRepeat };
    if (solid) return c;
  }
  return "";
}
/** The parents the page has faded out or taken out (display:none), as one rule that shows them,
 *  and what was done, in words. One shown here before stays shown while the stage is on: read
 *  again it is no longer hidden, and that is our doing. */
let shown = new Map(), told = "";
function faded(el) {
  const now = new Map();
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    if (shown.has(p)) {
      now.set(p, shown.get(p));
      continue;
    }
    const cs = getComputedStyle(p), none = cs.display === "none", gone = +cs.opacity <= 0.1;
    if (none || gone) now.set(p, { none, gone });
  }
  shown = now;
  const css = [...now].map(([p, h]) => `${pathOf(p)}${BOOST} {${h.gone ? " opacity: 1 !important;" : ""}${h.none ? ` display: ${p.hidden ? "block" : "revert"} !important;` : ""} }\n`).join("");
  const why = [...new Set([...now.values()].flatMap((h) => [h.gone && "a parent at opacity 0", h.none && "a parent with display:none"]).filter(Boolean))];
  return { css, says: why.length ? `The page has this hidden (${why.join(", ")}): shown here` : "" };
}
/** Why nothing shows it, in words: look's reason, with the state of the open transition that
 *  would show it where the page says one ("display:none until .open"). */
function whyNot(el, box) {
  const l = look(el);
  let why = l.why || (box ? "opacity 0 at every frame" : "zero size");
  const st = M.ro && Array.isArray(M.ro.states) ? M.ro.states : [];
  const want = l.gone[0] === el ? /(?:^|[;{\s])display\s*:\s*(?!none)/ : /(?:^|[;{\s])opacity\s*:\s*(?!0[;\s}]|0$)/;
  const s = (l.gone[0] === el || /opacity/.test(why)) && st.find((x) => x && typeof x.css === "string" && want.test(x.css));
  if (s) why += ` until ${s.label}`;
  return why;
}
/** What the stage says over the page: that it is the stage, and (`why`) that the element cannot be
 *  seen. In the layer, never the page: the layer is not in the body the stage moves. */
let marks = null;
function stageMarks() {
  if (marks && marks.chip.getRootNode() === root) return marks;
  const chip = document.createElement("div"), none = document.createElement("div");
  chip.className = "m-stage";
  chip.hidden = true;
  chip.textContent = "Only this";
  none.className = "m-none";
  none.hidden = true;
  none.innerHTML = "<b>The element is not visible</b><span></span>";
  root.append(chip, none);
  return (marks = { chip, none, why: "", look: "" });
}
/** Every frame (draw.js): the marks shown while the stage is up and nothing else covers them. */
export function stageFrame(on) {
  if (!root) return;
  const m = stageMarks(), up = on && staged(), look = up ? M.stageLook : "";
  if (m.chip.hidden !== !up) m.chip.hidden = !up;
  if (m.none.hidden !== !(up && m.why)) m.none.hidden = !(up && m.why);
  if (m.look !== look) (m.look = look), m.chip.classList.toggle("dark", look === "dark"), m.none.classList.toggle("dark", look === "dark");
}
function sayNone(why) {
  if (!root) return;
  const m = stageMarks();
  if (m.why === why) return;
  m.why = why;
  m.none.lastChild.textContent = why;
}
/** The two backdrops the reviewer may choose instead of the page's own: light words drawn on a
 *  dark section are not seen on the page's light background, nor dark ones on a dark page. (A
 *  flat colour: it takes the place of a gradient or a picture too.) */
const BACKDROP = { light: "#fafafa", dark: "#141414" };
let ink = null;
/** Whether a colour (any the page's CSS can say) is a dark one: drawn, and read back. */
export const dark = (c) => light(c) < 128;
/** Whether what the element lies on is dark. A gradient is as dark as its colours are together;
 *  of a picture nothing is known but what is written on it: light words are on a dark one. */
export function darkBehind(bg, el) {
  if (typeof bg === "string") return dark(bg);
  const stops = /url\(/i.test(bg.image) ? null : bg.image.match(/(?:rgba?|hsla?|hwb|oklch|oklab|lab|lch|color)\([^()]*\)|#[0-9a-f]{3,8}\b/gi);
  if (stops && stops.length) return stops.reduce((sum, c) => sum + light(c), 0) / stops.length < 128;
  return !dark(getComputedStyle(el).color);
}
function light(c) {
  try {
    ink = ink || document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    ink.canvas.width = ink.canvas.height = 1;
    ink.fillStyle = "#fff";
    ink.fillRect(0, 0, 1, 1);
    ink.fillStyle = c;
    ink.fillRect(0, 0, 1, 1);
    const [r, g, b] = ink.getImageData(0, 0, 1, 1).data;
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  } catch {
    return 255;
  }
}
/** The page's own background: the body's colour, else the root's, else the white of no colour. */
export function pageBg() {
  for (const el of [document.body, document.documentElement]) {
    const c = getComputedStyle(el).backgroundColor;
    if (c && !/^rgba\(.*,\s*0\)$/.test(c) && c !== "transparent") return c;
  }
  return "#fff";
}
/** The backdrop as declarations, the root's and the body's. A gradient or a picture is the
 *  root's alone, held to the view (the body's would be moved and scaled with it, and the root's
 *  is as tall as the page): the body lets it through. */
function paint(bg) {
  if (!bg) return ["", ""];
  if (typeof bg === "string") return [` background: ${bg} !important;`, ` background: ${bg} !important;`];
  const say = (prop, v) => (v ? ` background-${prop}: ${v} !important;` : "");
  return [` background: ${bg.color || pageBg()} !important;${say("image", bg.image)}${say("size", bg.size)}${say("position", bg.position)}${say("repeat", bg.repeat)} background-attachment: fixed !important;`, " background: transparent !important;"];
}
export const rules = (transform, bg) => {
  const [root, body] = paint(bg);
  return `:root${BOOST} { overflow: hidden !important;${root} }\n` + `body${BOOST} { transform: ${transform} !important; transform-origin: 0 0 !important; transition: none !important;${body} }`;
};

let queued = 0, listening = false;
const again = () => {
  if (queued) return;
  queued = requestAnimationFrame(() => {
    queued = 0;
    restage();
  });
};
function listen(on) {
  if (on === listening) return;
  listening = on;
  const f = on ? "addEventListener" : "removeEventListener";
  window[f]("resize", again);
  document[f]("scroll", again, true);
}

/** The stage as it is to be now: set for the selected element while it is up (staged), taken
 *  away otherwise. Called wherever one of those changed, and when the view was resized. */
export function restage() {
  const el = staged() ? (M.sel && M.sel.isConnected ? M.sel : mq(M.selRs)) : null;
  listen(!!el);
  if (!el || !document.body) {
    M.stageCss = "";
    M.stageBg = "";
    shown = new Map();
    told = "";
    sayNone("");
    return apply();
  }
  const own = behind(el), bg = M.stageBg ? BACKDROP[M.stageBg] : own, show = faded(el);
  // (Read before our rules are on: with them the body's colour is the stage's.)
  if (!M.stageBg) {
    M.stageCss = "";
    apply();
    M.stageLook = (own ? darkBehind(own, el) : dark(pageBg())) ? "dark" : "light";
  } else M.stageLook = M.stageBg;
  if (show.says && told !== M.selRs) flash(show.says);
  told = M.selRs;
  M.stageCss = show.css + rules("translate(0px)", bg);
  apply();
  const { box: r, seen } = bounds(el), b = document.body.getBoundingClientRect();
  const vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  if (r) {
    const w = Math.max(r.w, 1), h = Math.max(r.h, 1);
    let s = Math.min((FILL * vw) / w, (FILL * vh) / h, clamp(WANT / Math.max(w, h), 1, MAX));
    s = Math.abs(s - 1) < 0.05 ? 1 : Math.round(s * 1000) / 1000;
    // A point p of the body (from its corner b) is drawn at b + s·(p − b) + t: t puts the middle
    // of the box in the middle of the view.
    const tx = Math.round(vw / 2 - b.left - s * (r.x + r.w / 2 - b.left)), ty = Math.round(vh / 2 - b.top - s * (r.y + r.h / 2 - b.top));
    M.stageCss = show.css + rules(`translate(${tx}px, ${ty}px) scale(${s})`, bg);
  }
  sayNone(seen ? "" : whyNot(el, r));
  apply();
}

/** The next thing that moves (by 1) or the one before (−1), opened; round at the ends. Each
 *  element of keyframes several play is one stop (the row of their name is not: it opens the
 *  first of them); keyframes nothing plays are none (opening them puts them on an element). */
export function go(by) {
  const list = rows().filter((r) => !r.group && r.kind !== "unused" && (r.sub || r.els.length === 1) && !rowNow(r).off);
  if (!list.length) return;
  const i = list.findIndex((r) => rowNow(r).on), n = list.length;
  list[i < 0 ? (by > 0 ? 0 : n - 1) : (i + (by > 0 ? 1 : -1) + n) % n].open();
  reveal(M.sel);
}

/** "Only this" switched in the dock: kept as chosen, until switched again. */
export function isolate(on) {
  setStagePref(on);
  restage();
}
/** Review was switched on or off (Preview): off, the page is used as it is, whole and where it
 *  was; on again, the stage is back as it was chosen. */
export const unstage = () => restage();
