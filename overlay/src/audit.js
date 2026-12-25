import { attached, frameBody, readPass, toPage } from "./frames.js";
import { modeOn } from "./mode.js";
import { component, editSel, inFrame, q, SKIP, vp } from "./page.js";
import { S } from "./state.js";
import { C, num } from "./canvas/state.js";
import { range } from "./canvas/structure.js";

// ── what looks wrong on the page now ────────────────────────────────────────────────────────
// Code Mode's b42.audit: one look over the page, or over what the reviewer selected, at the
// width it has now. It writes nothing on the page. The page's words, its attributes' values and
// its addresses stay out of the answer, as in canvas/command.js: an issue is an element, a box
// and numbers.
// A wrong finding costs more than a missed one (an agent would "fix" it), so each check leaves
// alone what a page does on purpose, and says "heuristic" where only the look of it was judged.
const MAX_SCAN = 4000; // elements
const MAX_MS = 800;
const MAX_ISSUES = 24;
const MAX_KIND = 8; // of one kind, so that one does not crowd out the others
const MAX_BYTES = 12_000; // four widths fit in one script's answer (64 KB)
const MAX_SELECTOR = 300;

const MEDIA = /^(img|svg|video|canvas|iframe|picture|object|embed)$/;
const CONTROL = /^(input|select|textarea)$/;
const WORDS = /[\p{L}\p{N}]/u;

/** The computed properties the checks read. Copied once an element: a live style works each one
 *  out again whenever it is asked, and every text asks for those of all it is in. */
const PROPS = ["display", "visibility", "position", "float", "order", "direction", "colorScheme", "top", "right", "bottom", "left", "clip", "clipPath",
  "overflow", "overflowX", "overflowY", "textOverflow", "webkitLineClamp", "transform", "translate", "rotate", "scale",
  "marginTop", "marginRight", "marginBottom", "marginLeft",
  ...["Top", "Right", "Bottom", "Left"].flatMap((s) => [`border${s}Width`, `border${s}Style`, `border${s}Color`]),
  "color", "webkitTextFillColor", "webkitTextStrokeWidth", "textShadow", "fontSize", "fontWeight",
  "backgroundColor", "backgroundImage", "backgroundClip", "backdropFilter", "opacity", "filter", "mixBlendMode", "maskImage"];
const copied = (el) => {
  const cs = getComputedStyle(el), out = /** @type {Record<string, string>} */ ({});
  for (const p of PROPS) out[p] = cs[p];
  return out;
};

const r1 = (n) => Math.round(n * 10) / 10 || 0;
const box = (r) => ({ x: r1(r.left), y: r1(r.top), w: r1(r.width), h: r1(r.height) });
const identity = (v) => v === "none" || v === "matrix(1, 0, 0, 1, 0, 0)";
const overlaps = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
const holds = (a, b) => b.left >= a.left - 1 && b.right <= a.right + 1 && b.top >= a.top - 1 && b.bottom <= a.bottom + 1;
/** The layer's own elements, and the copies its states view puts in the page. */
const ours = (el) => el.localName.startsWith("b42-") || (el.hasAttribute("data-b42s") && el.getAttribute("data-b42s") !== "default");
const rooted = (el) => el === el.ownerDocument.body || el === el.ownerDocument.documentElement;

/** What the reviewer has selected, the outermost elements only. */
function selected() {
  const mode = S.enabled ? modeOn() : null;
  let els = [];
  if (mode === "canvas") {
    const sel = attached(C.sel) ? C.sel : q(C.selRs);
    if (sel) els = [sel, ...range.filter((el) => el !== sel && attached(el))];
  } else if (mode === "notes" && !S.pending) els = S.sel.filter(attached);
  if (!els.length) throw new Error('No element is selected. Ask the reviewer to select one in Edit, or to start a note on one, or audit the "page".');
  return els.filter((el) => !els.some((o) => o !== el && o.contains(el)));
}

// ── colour ──────────────────────────────────────────────────────────────────────────────────
/** Reads any computed colour as [r, g, b, alpha] in sRGB, or null. */
export function colours() {
  const known = new Map();
  let ctx;
  const read = (text) => {
    const m = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(text);
    if (m) return [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
    // (oklch(), color() and the like: painted on a canvas of its own, never in the document)
    ctx ||= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
    if (!ctx || !CSS.supports("color", text)) return null;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = text;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  return (text) => {
    if (!known.has(text)) known.set(text, read(text));
    return known.get(text);
  };
}
const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
const luminance = (c) => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
const hex = (c) => `#${c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;

/** One audit: what is read once and shared by the checks, and what they found. */
function audit(roots, whole) {
  const until = performance.now() + MAX_MS;
  const styles = new Map(), rects = new Map(), moving = new Map(), painted = new Map();
  const css = (el) => styles.get(el) || styles.set(el, copied(el)).get(el);
  // Everything is compared inside one document, in its own pixels; only the answer is in the page's.
  const rect = (el) => rects.get(el) || rects.set(el, el.getBoundingClientRect()).get(el);
  const colour = colours();
  const unmeasured = { contrast: 0, frames: 0, shadowRoots: 0 };
  const limits = new Set();
  const groups = new Map();
  let inspected = 0;

  /** Keeps a finding. The same one on elements that look the same is one issue with a count. */
  function found(kind, confidence, el, r, weight, key, evidence, others = {}) {
    const id = `${kind}|${key}`;
    const had = groups.get(id);
    if (had) {
      had.count++;
      if (weight <= had.weight) return;
    }
    groups.set(id, { kind, confidence, el, r, weight, evidence, others, count: had ? had.count : 1 });
  }
  const alike = (el) => `${el.localName}.${el.getAttribute("class") || ""}`;

  /** An animation or transition is running on the element, or on something it is in. */
  function moves(el) {
    const doc = el.ownerDocument;
    if (!moving.has(doc)) moving.set(doc, doc.getAnimations().filter((a) => a.playState === "running").map((a) => a.effect?.target).filter(Boolean));
    return moving.get(doc).some((t) => t.contains(el));
  }

  /** The box around an element's own words (not its children's), or null when it has none. */
  function wordsBox(el) {
    let out = /** @type {DOMRect | null} */ (null), n = 0;
    for (let t = el.firstChild; t && n < 50; t = t.nextSibling) {
      if (t.nodeType !== 3 || !WORDS.test(t.data)) continue;
      n++;
      const at = el.ownerDocument.createRange();
      at.selectNodeContents(t);
      const r = at.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const left = Math.min(r.left, out?.left ?? Infinity), top = Math.min(r.top, out?.top ?? Infinity);
      out = new DOMRect(left, top, Math.max(r.right, out?.right ?? -Infinity) - left, Math.max(r.bottom, out?.bottom ?? -Infinity) - top);
    }
    return out;
  }

  // ── sideways scroll ───────────────────────────────────────────────────────────────────────
  const docs = new Map();
  function docInfo(doc) {
    if (docs.has(doc)) return docs.get(doc);
    const scroller = doc.scrollingElement || doc.documentElement;
    const html = css(doc.documentElement).overflowX, body = doc.body ? css(doc.body).overflowX : "visible";
    const d = {
      width: scroller.clientWidth, content: scroller.scrollWidth, sx: doc.defaultView.scrollX,
      hides: /hidden|clip/.test(html === "visible" ? body : html),
      rtl: css(doc.documentElement).direction === "rtl", culprits: [],
    };
    docs.set(doc, d);
    return d;
  }
  /** How far a box reaches past the edge its document scrolls to. */
  const past = (d, r) => (d.rtl ? -(r.left + d.sx) : r.right + d.sx - d.width);
  function widens(el, words) {
    const d = docInfo(el.ownerDocument);
    if (d.hides || d.content <= d.width + 1) return;
    const own = css(el).display === "contents" ? -Infinity : past(d, rect(el));
    const parent = el.parentElement && !rooted(el.parentElement) ? past(d, rect(el.parentElement)) : 0;
    // (What only fills a parent that is too wide itself is not the cause.)
    if (own > 1 && own > parent + 1) d.culprits.push({ el, r: rect(el), by: own, what: "element" });
    else if (words && past(d, words) > Math.max(1, own + 1)) d.culprits.push({ el, r: words, by: past(d, words), what: "text" });
  }
  function sideways() {
    for (const [doc, d] of docs) {
      if (d.hides || d.content <= d.width + 1) continue;
      const evidence = { availableWidth: d.width, contentWidth: d.content };
      if (!d.culprits.length && whole) found("page-overflow", "measured", doc.documentElement, rect(doc.documentElement), d.content - d.width, "root", { ...evidence, cause: "not found" });
      for (const c of d.culprits) found("page-overflow", "measured", c.el, c.r, c.by, `${alike(c.el)}|${c.what}`, { ...evidence, past: r1(c.by), what: c.what });
    }
  }

  // ── cut off, or out of its box ────────────────────────────────────────────────────────────
  /** Follows a box out through what it is laid out in, to the first thing that cuts it off or
   *  whose painted box it leaves. Null when neither, or when it may well be meant. */
  function confined(el, r, tolX, tolY, what) {
    let boxed = false, free = false, pulled = false;
    const outside = (b) => ({ top: b.top - r.top, right: r.right - b.right, bottom: r.bottom - b.bottom, left: b.left - r.left });
    for (let cur = el; cur; ) {
      const cs = css(cur);
      if (rooted(cur)) {
        const d = docInfo(cur.ownerDocument);
        const by = { top: 0, right: r.right - d.width, bottom: 0, left: -r.left };
        if (what === "media" || !d.hides || d.sx || r.right <= 0 || r.left >= d.width || (by.left <= tolX && by.right <= tolX)) return null;
        return { kind: "clipped", by, box: cur.ownerDocument.documentElement };
      }
      const inline = cs.display === "inline" || cs.display === "contents";
      if (!inline) {
        // (content one can scroll to; a "…" is a cut that shows itself; a shape cut out is drawn so)
        if (/auto|scroll/.test(cs.overflowX + cs.overflowY)) return null;
        if (cs.textOverflow !== "clip" || cs.webkitLineClamp !== "none" || cs.clipPath !== "none") return null;
        if (!identity(cs.transform) && !/^matrix\([-\d.e]+, 0, 0, /.test(cs.transform)) return null; // turned: boxes say little
        const b = rect(cur);
        const cutX = cs.overflowX !== "visible", cutY = cs.overflowY !== "visible";
        if ((cutX || cutY) && cur !== el || (cutX || cutY) && what === "text") {
          if (cur.scrollLeft || cur.scrollTop || b.width <= 2 || b.height <= 2) return null;
          const kx = b.width / cur.offsetWidth || 1, ky = b.height / cur.offsetHeight || 1;
          const inner = new DOMRect(b.left + cur.clientLeft * kx, b.top + cur.clientTop * ky, cur.clientWidth * kx, cur.clientHeight * ky);
          // Out of sight altogether is a closed panel or the next slide, not a mistake.
          if ((cutX && (r.right <= inner.left + 1 || r.left >= inner.right - 1)) || (cutY && (r.bottom <= inner.top + 1 || r.top >= inner.bottom - 1))) return null;
          const by = outside(inner);
          if (!cutX) by.left = by.right = 0;
          if (!cutY) by.top = by.bottom = 0;
          if (what !== "media" && !pulled && (by.left > tolX || by.right > tolX || by.top > tolY || by.bottom > tolY)) return { kind: "clipped", by, box: cur };
          if (what === "media") return null; // a crop
        }
        if (!boxed && (cur !== el || what === "text")) {
          const edges = ["Top", "Right", "Bottom", "Left"].every((s) => num(cs[`border${s}Width`]) > 0 && cs[`border${s}Style`] !== "none" && colour(cs[`border${s}Color`])?.[3] > 0.05);
          if (edges || cs.backgroundImage !== "none" || colour(cs.backgroundColor)?.[3] > 0.05) {
            boxed = true;
            const by = outside(b);
            if (!free && (by.left > tolX || by.right > tolX || by.top > tolY || by.bottom > tolY)) return { kind: "box-overflow", by, box: cur };
          }
        }
        if (!identity(cs.transform) || [cs.translate, cs.rotate, cs.scale].some((v) => v && v !== "none")) return null; // moved there by hand
      }
      // Placed, or pulled out with a negative margin: leaving the box is what was asked for.
      if (/absolute|fixed|sticky/.test(cs.position) || (cs.position === "relative" && [cs.top, cs.right, cs.bottom, cs.left].some((v) => num(v) !== 0)) ||
          [cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft].some((v) => num(v) < 0)) free = true;
      // (Pulled far out, it was laid out to run past an edge: a picture made of page parts.)
      if ([cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft].some((v) => num(v) < -32)) pulled = true;
      if (cs.position === "fixed") return null;
      cur = cs.position === "absolute" ? /** @type {any} */ (cur).offsetParent : cur.parentElement;
    }
    return null;
  }
  function boxes(el, words) {
    const cs = css(el);
    const what = words ? "text" : CONTROL.test(el.localName) ? "control" : MEDIA.test(el.localName) ? "media" : null;
    if (!what) return;
    const r = words || rect(el);
    if (r.width <= 2 || r.height <= 2) return;
    // (The box of a line of text is taller than its letters.)
    const hit = confined(el, r, 2, words ? Math.max(2, 0.35 * num(cs.fontSize)) : 2, what);
    if (!hit || moves(el)) return;
    const by = Object.fromEntries(Object.entries(hit.by).filter(([, n]) => n > 1).map(([side, n]) => [side, r1(n)]));
    found(hit.kind, "heuristic", el, r, Math.max(...Object.values(hit.by)), `${alike(el)}|${alike(hit.box)}|${Object.keys(by)}`, { what, by, boxRect: box(toPage(el.ownerDocument, rect(hit.box))) }, { box: hit.box });
  }

  // ── contrast ──────────────────────────────────────────────────────────────────────────────
  /** Everything visible in a document that paints something, for what may lie behind a text. */
  function painters(doc) {
    if (painted.has(doc)) return painted.get(doc);
    const out = [];
    const all = doc.body.getElementsByTagName("*");
    for (let i = 0; i < all.length; i++) {
      // (Too much to look at: then nothing can be said for certain of what is behind a text.)
      if (i >= MAX_SCAN * 3 || performance.now() > until) return painted.set(doc, null).get(doc);
      const el = all[i];
      if (SKIP.test(el.tagName) || ours(el)) continue;
      const cs = css(el);
      if (cs.display === "none" || cs.visibility !== "visible") continue;
      if (MEDIA.test(el.localName) || cs.backgroundImage !== "none" || colour(cs.backgroundColor)?.[3] > 0) out.push(el);
    }
    painted.set(doc, out);
    return out;
  }
  /** A ::before or ::after that paints more than a hairline: it may be the text's background. */
  const pseudo = (el) => ["::before", "::after"].some((name) => {
    const cs = getComputedStyle(el, name);
    if (cs.content === "none" || cs.content === "normal" || cs.display === "none") return false;
    if (num(cs.width) <= 4 || num(cs.height) <= 4) return false;
    return cs.backgroundImage !== "none" || /url\(/.test(cs.content) || colour(cs.backgroundColor)?.[3] > 0;
  });
  function contrast(el, words) {
    if (el.closest(":disabled, [aria-disabled=true], [aria-hidden=true], [inert]")) return;
    const cs = css(el), doc = el.ownerDocument;
    let ink = colour(cs.webkitTextFillColor || cs.color);
    if (ink && ink[3] === 0) return void unmeasured.contrast++;
    const size = num(cs.fontSize), weight = num(cs.fontWeight);
    const need = size >= 24 || (size >= 18.66 && weight >= 700) ? 3 : 4.5;
    // Up to the first solid colour; and to the top, for what changes the colours of all in it.
    const layers = [], chain = [];
    let base = null, sure = !!ink && cs.textShadow === "none" && !num(cs.webkitTextStrokeWidth);
    for (let a = el; a && sure; a = a.parentElement) {
      const s = css(a);
      if (s.opacity !== "1" || s.filter !== "none" || s.mixBlendMode !== "normal" || s.maskImage !== "none") sure = false;
      if (base) continue;
      chain.push(a);
      if (s.backgroundImage !== "none" || s.backgroundClip === "text" || (s.backdropFilter && s.backdropFilter !== "none")) sure = false;
      const c = colour(s.backgroundColor);
      if (!c) sure = false;
      else if (c[3] > 0) {
        // (The root's colour, or the body's when the root has none, is the whole canvas's.)
        // (Scrolled out of a box, a text is still only ever seen on it.)
        if (!rooted(a) && !/auto|scroll/.test(s.overflowX + s.overflowY) && !holds(rect(a), words)) sure = false;
        if (c[3] === 1) base = c;
        else layers.push(c);
      }
    }
    if (sure && !base) {
      if (doc !== document || /dark/.test(css(doc.documentElement).colorScheme)) sure = false;
      else base = [255, 255, 255, 1];
    }
    if (!sure) return void unmeasured.contrast++;
    const ground = layers.reduceRight((under, c) => over(c, under), base);
    ink = over(ink, ground);
    const got = ratio(ink, ground);
    if (got >= need) return;
    // It fails on paper. Is that background really what is behind it?
    const others = painters(doc);
    if (!others || moves(el) || chain.some(pseudo) || others.some((o) => overlaps(rect(o), words) && !o.contains(el) && !el.contains(o))) return void unmeasured.contrast++;
    const colors = { text: hex(ink), background: hex(ground) };
    found("low-contrast", "measured", el, words, need / got, `${colors.text}|${colors.background}|${need}`,
      { ratio: Math.floor(got * 100) / 100, required: need, ...colors, fontSize: r1(size), fontWeight: weight });
  }

  // ── spacing ───────────────────────────────────────────────────────────────────────────────
  const comparable = (a, b) => {
    if (a.localName !== b.localName) return false;
    const x = [...a.classList], y = [...b.classList];
    return (!x.length && !y.length) || x.some((n) => y.includes(n));
  };
  /** One gap among several equal ones that is a little different. A much larger one parts two groups. */
  function uneven(P, axis, items) {
    if (items.length < 4) return;
    const [from, to, size] = axis === "x" ? ["left", "right", "height"] : ["top", "bottom", "width"];
    const sizes = items.map((i) => i.r[size]);
    if (Math.max(...sizes) > Math.min(...sizes) * 1.1 + 1) return;
    const steps = (fn) => items.slice(1).map((b, i) => fn(items[i].r, b.r));
    const even = (list) => Math.max(...list) - Math.min(...list) <= 1.5;
    const gaps = steps((a, b) => b[from] - a[to]);
    // (Even by their gaps, or on a grid's lines whatever their sizes.)
    if (even(gaps) || even(steps((a, b) => b[from] - a[from])) || even(steps((a, b) => b[to] - a[to])) || even(steps((a, b) => b[from] + b[to] - a[from] - a[to]))) return;
    const near = (g) => gaps.filter((h) => Math.abs(g - h) <= 1).length;
    const usual = gaps.reduce((best, g) => (near(g) > near(best) ? g : best), gaps[0]);
    const odd = gaps.map((gap, i) => ({ gap, i })).filter((g) => Math.abs(g.gap - usual) > 1);
    if (usual < 1 || near(usual) < 2 || odd.length > Math.max(1, Math.floor(gaps.length / 4))) return;
    if (odd.some((g) => Math.abs(g.gap - usual) < 3 || g.gap - usual > Math.max(24, usual * 1.5))) return;
    if (items.some((i) => moves(i.el))) return;
    const a = items[odd[0].i], b = items[odd[0].i + 1];
    found("uneven-spacing", "heuristic", b.el, b.r, Math.abs(odd[0].gap - usual), `${alike(P)}|${axis}|${alike(b.el)}`,
      { axis, usualGap: r1(usual), gap: r1(odd[0].gap), items: items.length, uneven: odd.length }, { previous: a.el, container: P });
  }
  function spacing(P) {
    if (P.childElementCount < 4 || P.childElementCount > 300) return;
    for (let t = P.firstChild; t; t = t.nextSibling) if (t.nodeType === 3 && t.data.trim()) return; // words between them
    let run = [];
    const judge = () => {
      const items = run;
      run = [];
      if (items.length < 4) return;
      const rows = [];
      for (const it of items) {
        const row = rows[rows.length - 1];
        const shared = row ? Math.min(row.bottom, it.r.bottom) - Math.max(row.top, it.r.top) : 0;
        if (row && shared > Math.min(row.bottom - row.top, it.r.height) / 2) {
          row.items.push(it);
          row.top = Math.min(row.top, it.r.top);
          row.bottom = Math.max(row.bottom, it.r.bottom);
        } else if (row && it.r.top < row.top) return; // columns, or placed: no rows to compare
        else rows.push({ items: [it], top: it.r.top, bottom: it.r.bottom });
      }
      for (const row of rows) uneven(P, "x", row.items.sort((a, b) => a.r.left - b.r.left));
      if (rows.every((row) => row.items.length === 1)) uneven(P, "y", items);
    };
    for (const el of P.children) {
      if (SKIP.test(el.tagName) || ours(el)) continue;
      const cs = css(el), r = rect(el);
      if (cs.display === "none" || /absolute|fixed/.test(cs.position)) continue;
      // (Prose, and the sections of a page, have a rhythm of their own; an empty element between two may be there for its margin.)
      const plain = r.width > 0 && r.height > 0 && !/^(p|h[1-6]|section)$/.test(el.localName) && cs.visibility === "visible" && cs.float === "none" && !cs.display.startsWith("inline") && cs.position !== "sticky" && cs.order === "0" &&
        identity(cs.transform) && [cs.translate, cs.rotate, cs.scale].every((v) => !v || v === "none");
      if (!plain) {
        judge();
        continue;
      }
      if (run.length && !comparable(run[run.length - 1].el, el)) judge();
      run.push({ el, r });
    }
    judge();
  }

  // ── the walk ──────────────────────────────────────────────────────────────────────────────
  // `cut`: something it is in cuts or scrolls sideways, so it cannot widen the page.
  const cuts = (el) => css(el).overflowX !== "visible" || css(el).position === "fixed";
  const cutAbove = (el) => {
    for (let p = el.parentElement; p && !rooted(p); p = p.parentElement) if (cuts(p)) return true;
    return false;
  };
  const stack = roots.map((el) => ({ el, cut: cutAbove(el) })).reverse();
  for (let scanned = 0; stack.length; ) {
    const { el, cut } = stack.pop();
    if (SKIP.test(el.tagName) || ours(el)) continue;
    if (++scanned > MAX_SCAN) {
      limits.add("elements");
      break;
    }
    if (performance.now() > until) {
      limits.add("time");
      break;
    }
    const cs = css(el);
    if (cs.display !== "contents" && !el.checkVisibility({ opacityProperty: true })) continue; // and all that is in it
    const r = rect(el);
    // Kept for screen readers only: a speck, or cut to nothing.
    if (cs.position === "absolute" && ((r.width <= 2 && r.height <= 2 && cs.overflow !== "visible") || cs.clip !== "auto")) continue;
    const seen = cs.visibility === "visible";
    if (seen) {
      inspected++;
      if (el.shadowRoot) unmeasured.shadowRoots++;
      const words = wordsBox(el);
      if (!rooted(el)) {
        if (!cut && cs.position !== "fixed") widens(el, cuts(el) ? null : words);
        boxes(el, words);
      } else docInfo(el.ownerDocument);
      if (words) contrast(el, words);
    }
    if (el.localName === "iframe") {
      const inner = frameBody(el);
      if (inner) stack.push({ el: inner, cut: false });
      else if (seen) unmeasured.frames++;
      continue;
    }
    if (MEDIA.test(el.localName) && el.localName !== "picture" || CONTROL.test(el.localName)) continue;
    spacing(el);
    const cutIn = cut || (!rooted(el) && cuts(el));
    for (let k = el.lastElementChild; k; k = k.previousElementSibling) stack.push({ el: k, cut: cutIn });
  }
  sideways();
  return { inspected, unmeasured, limits, groups: [...groups.values()] };
}

/** An element's selector; null when it is too long to be whole (half of one names another). */
function selectorOf(el) {
  const s = el === el.ownerDocument.documentElement ? inFrame(el, "html") : editSel(el);
  return s.length <= MAX_SELECTOR ? s : null;
}

const ORDER = ["page-overflow", "clipped", "box-overflow", "low-contrast", "uneven-spacing"];
const bytes = (value) => new TextEncoder().encode(JSON.stringify(value)).length;

/** What looks wrong on the page, or in the selection, at the width it has now. Plain JSON.
 *  @param {{ op: string, key?: string, value?: unknown, group?: unknown }} command
 *  @returns {any} */
export function auditCommand(command) {
  const { op, key = "page", value, group } = command || {};
  if (op !== "audit.run") throw new Error(`Unknown audit command: ${String(op).slice(0, 40)}`);
  if (key !== "page" && key !== "selection") throw new Error('audit.run: the scope is "page" or "selection"');
  if (value !== undefined || group !== undefined) throw new Error("audit.run takes only a scope");
  if (!document.body) throw new Error("The page has nothing on it yet");
  return readPass(() => {
    const whole = key === "page";
    const { inspected, unmeasured, limits, groups } = audit(whole ? [document.body] : selected(), whole);
    const counts = {}, picked = [];
    for (const kind of ORDER) {
      const some = groups.filter((g) => g.kind === kind).sort((a, b) => b.weight - a.weight);
      if (!some.length) continue;
      counts[kind] = some.reduce((n, g) => n + g.count, 0);
      picked.push(some.slice(0, MAX_KIND));
      if (some.length > MAX_KIND) limits.add("issues");
    }
    // The worst of each kind first, so that a cut takes the least of all of them.
    const ranked = [];
    for (let i = 0; i < MAX_KIND; i++) for (const some of picked) if (some[i]) ranked.push(some[i]);
    if (ranked.length > MAX_ISSUES) limits.add("issues");
    const scroller = document.scrollingElement || document.documentElement;
    const out = {
      scope: key,
      viewport: vp(),
      content: { w: scroller.scrollWidth, h: scroller.scrollHeight },
      inspected,
      counts,
      issues: [],
      unmeasured,
      truncated: false,
      limits: [],
    };
    let left = MAX_BYTES - bytes(out) - 60; // (the names of the limits)
    for (const g of ranked.slice(0, MAX_ISSUES)) {
      const name = component(g.el)?.name;
      const issue = {
        kind: g.kind,
        confidence: g.confidence,
        selector: selectorOf(g.el),
        tag: g.el.localName.slice(0, 60),
        ...(name ? { component: name.slice(0, 60) } : {}),
        rect: box(toPage(g.el.ownerDocument, g.r)),
        evidence: { ...g.evidence, ...Object.fromEntries(Object.entries(g.others).map(([k, el]) => [k, selectorOf(el)])) },
        ...(g.count > 1 ? { similar: g.count - 1 } : {}),
      };
      left -= bytes(issue) + 1;
      if (left < 0) {
        limits.add("size");
        break;
      }
      out.issues.push(issue);
    }
    out.limits = [...limits];
    out.truncated = limits.size > 0;
    return out;
  });
}
