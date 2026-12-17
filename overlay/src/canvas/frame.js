import { attached } from "../frames.js";
import { clearStructure, range } from "./structure.js";
import { S } from "../state.js";
import { pick, pickDeep, q, rectOf, VP } from "../page.js";
import { C } from "./state.js";
import { elOf, stampOf } from "./stamps.js";
import { between, boxBand, buildGeo, layoutHit, select } from "./select.js";
import { startDrag, stepDrag } from "./drag.js";
import { endEdit } from "./text.js";
import { reveal } from "./tree.js";
import { hostView, syncFields } from "./host.js";
import { closePop } from "./bar.js";
import { bandEl, bar, corner, cv, dimEl, ghostEl, hitEl, insEl, labEl } from "./mount.js";
import { modeOn } from "../mode.js";
import { domVersion } from "../mount.js";

// ── canvas: one frame ───────────────────────────────────────────────────────────────────────
const place = (el, x, y, w, h, cls) => {
  const k = `${x}|${y}|${w}|${h}|${cls}`;
  if (el._k === k) return;
  el._k = k;
  el.hidden = false;
  el.style.transform = `translate(${x}px, ${y}px)`;
  if (w !== undefined) {
    el.style.width = `${w}px`;
    el.style.height = `${h}px`;
  }
  if (cls !== undefined) el.className = cls;
};
export const gone = (el) => {
  if (el._k === "") return;
  el._k = "";
  el.hidden = true;
};
const say = (el, text, x, y, cls) => {
  if (el._t !== text) el.textContent = el._t = text;
  place(el, Math.round(x), Math.round(y), undefined, undefined, cls);
};

/** Everything canvas mode does in a frame: the drag's one write, then the reads and the drawing.
 *  Returns the outlines to draw with the others, or null when canvas mode shows nothing. */
export function cvFrame(capturing) {
  if (!bar) return null;
  const show = S.enabled && !capturing && modeOn() !== "motion"; // motion mode has its own dock
  // Notes mode's chip and "?" (bar.js); in edit mode the host's inspector has the footer.
  const chip = show && !C.on;
  if (bar._shown !== chip) {
    bar.hidden = corner.hidden = !(bar._shown = chip);
    if (!chip && C.pop) closePop();
  }
  const on = C.on && show;
  if (!on) {
    if (C.drawn) {
      cv.hidden = true;
      C.drawn = false;
    }
    return null;
  }
  if (!C.drawn) {
    cv.hidden = false;
    C.drawn = true;
  }
  const d = C.drag, now = performance.now();
  if (d && d.mode === "start") startDrag(d);
  const live = !!d && !!d.mode && d.mode !== "none";
  if (live) stepDrag(d);

  // The selection: found again if the page re-rendered it. Its geometry (the siblings, the gaps)
  // is kept relative to its own corner, so scrolling costs nothing; it is measured again when
  // an edit, its size or the window changed, and a few times a second while the DOM changes.
  let r = null;
  if (C.sel && !attached(C.sel)) {
    if (C.edit) endEdit(false);
    const again = stampOf(C.selRs) ? elOf(C.selRs) : q(C.selRs);
    if (again) {
      clearStructure();
      C.sel = again;
      reveal(again);
      syncFields();
    } else select(null);
  }
  if (C.sel) {
    r = rectOf(C.sel);
    const key = `${C.rev}|${r.w}|${r.h}|${VP.w}`;
    if (!d && !C.edit && (key !== C.geoKey || (C.geoDom !== domVersion && now - C.geoAt > 200) || now - C.geoAt > 1000)) {
      C.geoKey = key;
      C.geoDom = domVersion;
      C.geoAt = now;
      C.geo = buildGeo(C.sel, r);
      layoutHit(C.geo, r);
      if (C.zone && C.zone.t === "space") C.zone = C.geo.zones[C.zone.i] || null;
    } else if (live && d.mode === "resize" && C.geo) layoutHit(C.geo, r);
  }
  C.r = r;
  if (C.moved && !d) {
    C.moved = false;
    if (!C.over) {
      // (with the mod key held: what a mod+click would select, a band of the selection or not)
      const h = C.mod ? pickDeep(C.px, C.py)[0] || null : C.zone ? null : pick(C.px, C.py);
      if (h !== C.hover) C.hover = h;
    }
  }

  const z = live ? d.zone : d || C.mod ? null : C.zone;
  const boxes = [];
  if (C.hover && attached(C.hover) && C.hover !== C.sel && !d && !C.edit && !z) boxes.push([rectOf(C.hover), "hover"]);
  const seen = !!r && (r.w > 0 || r.h > 0);
  if (seen) boxes.push([r, "csel"]);
  for (const el of range) if (el !== C.sel && el.isConnected) boxes.push([rectOf(el), "csel"]);
  if (seen && C.geo && !C.edit && !(live && d.mode === "move")) place(hitEl, r.x, r.y);
  else gone(hitEl);

  // The gap under the pointer (or being dragged): a tinted band, its value above it.
  let band = null;
  if (z && z.t === "space") {
    band = live ? (z.box ? boxBand(z) : between(rectOf(z.a), rectOf(z.b), rectOf(z.el))?.rect) : r && { x: r.x + z.rel.x, y: r.y + z.rel.y, w: z.rel.w, h: z.rel.h };
    if (band) {
      const bw = Math.max(band.w, 2), bh = Math.max(band.h, 2);
      place(bandEl, Math.round(band.x - (bw - band.w) / 2), Math.round(band.y - (bh - band.h) / 2), Math.round(bw), Math.round(bh), z.box ? `band ${z.box}` : "band");
    }
  }
  if (!band) gone(bandEl);

  const floor = VP.h;
  if (live && d.mode === "move") {
    const ox = VP.sx - d.sx, oy = VP.sy - d.sy;
    // The ghost follows the pointer but stays inside its parent (and the window).
    const gx = Math.min(Math.max(d.r0.x + d.x - d.x0, Math.max(0, d.pr.x - ox)), Math.max(Math.max(0, d.pr.x - ox), Math.min(VP.w, d.pr.x - ox + d.pr.w) - d.r0.w));
    const gy = Math.min(Math.max(d.r0.y + d.y - d.y0, Math.max(0, d.pr.y - oy)), Math.max(Math.max(0, d.pr.y - oy), Math.min(floor, d.pr.y - oy + d.pr.h) - d.r0.h));
    place(ghostEl, Math.round(gx), Math.round(gy), Math.round(d.r0.w), Math.round(d.r0.h));
    if (d.at) place(insEl, Math.round(d.at.x - ox) - (d.at.w ? 0 : 1.5), Math.round(d.at.y - oy) - (d.at.h ? 0 : 1.5), Math.max(3, d.at.w), Math.max(3, d.at.h), `ins ${d.at.w ? "h" : "v"}`);
    else gone(insEl);
  } else {
    gone(ghostEl);
    gone(insEl);
  }

  // Labels: the live one sits 12px off the pointer; a gap's value sits above its band; the
  // selection's size sits under it, unless that is out of the window.
  if (live && d.label) say(labEl, d.label, Math.min(d.x + 12, VP.w - 180), Math.min(d.y + 12, floor - 24), `lab live${d.snapped ? " snap" : ""}`);
  else if (band && !d) say(labEl, `${z.prop} ${Math.round(z.value)}`, band.x + band.w / 2, Math.max(10, band.y - 12), "lab live mid");
  else gone(labEl);
  if (seen && !d && !C.edit && r.y + r.h + 26 <= floor && r.y + r.h + 14 > 0) say(dimEl, `${Math.round(r.w)} × ${Math.round(r.h)}`, r.x + r.w / 2, r.y + r.h + 14, "lab dim mid");
  else gone(dimEl);

  hostView(); // the host's inspector: what it shows now (host.js)
  return boxes;
}

