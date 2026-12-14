// Unit tests for src/canvas/states-layout.js: where the States stage's boxes go.
import { test } from "node:test";
import assert from "node:assert/strict";
import { statesLayout, stateCells, crossContent, TOP, LABEL, MIN_GAP, TIGHT_GAP, MAX, FILL } from "../src/canvas/states-layout.js";

const V = { vw: 1440, vh: 900 };
/** The boxes' rectangles (labels above them) in the view's px. */
const boxes = (r, w, h) => r.positions.map((p) => ({ x: p.x, y: p.y, w: w * r.scale, h: h * r.scale }));
const distinct = (a) => [...new Set(a)].sort((p, q) => p - q);

test("a row of states is fitted and centred below the toolbar", () => {
  const r = statesLayout({ width: 300, height: 60, ...V, states: 4, rows: 1, layout: "row", zoom: 0 });
  assert.equal(r.positions.length, 4);
  assert.equal(distinct(r.positions.map((p) => p.y)).length, 1);
  assert.ok(r.scale > 0.5 && r.scale <= MAX);
  assert.ok(r.width <= FILL * V.vw + 1);
  // centred: equal room left and right, and the grid's top (a label) below the toolbar
  const left = r.positions[0].x, right = V.vw - (r.positions[3].x + 300 * r.scale);
  assert.ok(Math.abs(left - right) <= 2, `${left} vs ${right}`);
  assert.ok(r.positions[0].y - LABEL >= TOP);
  const mid = r.positions[0].y - LABEL + r.height / 2;
  assert.ok(Math.abs(mid - (TOP + (V.vh - TOP) / 2)) <= 2);
});

test("a tall card's states stack, and auto picks as many columns as draw it largest", () => {
  const tall = statesLayout({ width: 200, height: 600, ...V, states: 3, layout: "auto", zoom: 0 });
  assert.equal(tall.rows, 1); // three across is largest for a tall thing in a wide view
  const wide = statesLayout({ width: 1200, height: 100, ...V, states: 3, layout: "auto", zoom: 0 });
  assert.equal(wide.cols, 1);
  const square = statesLayout({ width: 200, height: 200, ...V, states: 6, layout: "auto", zoom: 0 });
  assert.equal(square.cols, 3); // 3 × 2 beats 6 × 1 and 2 × 3 in a 1440 × 900 view
  assert.equal(square.rows, 2);
});

test("manual row and column, for one content", () => {
  const row = statesLayout({ width: 200, height: 200, ...V, states: 5, layout: "row", zoom: 0 });
  assert.equal(distinct(row.positions.map((p) => p.y)).length, 1);
  assert.equal(distinct(row.positions.map((p) => p.x)).length, 5);
  const col = statesLayout({ width: 200, height: 200, ...V, states: 5, layout: "column", zoom: 0 });
  assert.equal(distinct(col.positions.map((p) => p.x)).length, 1);
  assert.equal(distinct(col.positions.map((p) => p.y)).length, 5);
  // each box has its label's room above it: no box's label overlaps the box above
  const b = boxes(col, 200, 200);
  for (let i = 1; i < b.length; i++) assert.ok(b[i].y - LABEL >= b[i - 1].y + b[i - 1].h + MIN_GAP - 1);
});

test("a matrix: row has states across and contents down, by content then state", () => {
  const r = statesLayout({ width: 100, height: 40, ...V, states: 4, rows: 3, layout: "row", zoom: 0 });
  assert.equal(r.positions.length, 12);
  assert.deepEqual([r.cols, r.rows, r.across], [4, 3, "states"]);
  for (let c = 0; c < 3; c++) {
    const line = r.positions.slice(c * 4, c * 4 + 4);
    assert.equal(distinct(line.map((p) => p.y)).length, 1, "a content is one row");
    for (let k = 1; k < 4; k++) assert.ok(line[k].x > line[k - 1].x);
  }
  // a state is one column
  for (let k = 0; k < 4; k++) assert.equal(distinct([0, 1, 2].map((c) => r.positions[c * 4 + k].x)).length, 1);
  // contents are further apart than states
  const gx = r.positions[1].x - (r.positions[0].x + 100 * r.scale);
  const gy = r.positions[4].y - LABEL - (r.positions[0].y + 40 * r.scale);
  assert.ok(gy > gx, `${gy} > ${gx}`);
});

test("a matrix: column has states down and contents across", () => {
  const r = statesLayout({ width: 100, height: 40, ...V, states: 4, rows: 3, layout: "column", zoom: 0 });
  assert.deepEqual([r.cols, r.rows, r.across], [3, 4, "contents"]);
  for (let c = 0; c < 3; c++) {
    const line = r.positions.slice(c * 4, c * 4 + 4);
    assert.equal(distinct(line.map((p) => p.x)).length, 1, "a content is one column");
    for (let k = 1; k < 4; k++) assert.ok(line[k].y > line[k - 1].y);
  }
});

test("a matrix in auto takes the orientation that draws it larger", () => {
  const args = { ...V, states: 5, rows: 2, zoom: 0 };
  for (const [w, h] of [[300, 60], [60, 300], [200, 200], [1000, 30]]) {
    const a = statesLayout({ width: w, height: h, ...args, layout: "auto" });
    const row = statesLayout({ width: w, height: h, ...args, layout: "row" });
    const col = statesLayout({ width: w, height: h, ...args, layout: "column" });
    assert.equal(a.scale, Math.max(row.scale, col.scale), `${w}×${h}`);
    assert.deepEqual(a.positions, (row.scale >= col.scale ? row : col).positions);
  }
  // a very wide strip: states down, so each box is as wide as it can be
  assert.equal(statesLayout({ width: 1000, height: 30, ...args, layout: "auto" }).across, "contents");
});

test("auto ties go to fewer columns, as before", () => {
  const r = statesLayout({ width: 120, height: 40, ...V, states: 4, layout: "auto", zoom: 0 });
  assert.equal(r.scale, MAX);
  assert.deepEqual([r.cols, r.rows], [2, 2]);
});

test("a small element is fitted at most MAX times, a 1-ish fit snaps to 1", () => {
  assert.equal(statesLayout({ width: 10, height: 10, ...V, states: 2, zoom: 0 }).scale, MAX);
  const r = statesLayout({ width: 400, height: 230, vw: 1000, vh: 900, states: 2, layout: "row", zoom: 0 });
  assert.equal(r.scale, 1);
});

test("drawn small, the gaps and labels stay readable and it all still fits", () => {
  const r = statesLayout({ width: 1200, height: 800, vw: 800, vh: 600, states: 6, rows: 3, layout: "auto", zoom: 0 });
  assert.ok(r.scale < 0.2);
  assert.ok(r.width <= FILL * 800 + 1 && r.height <= FILL * (600 - TOP) + 1, `${r.width}×${r.height}`);
  const b = boxes(r, 1200, 800);
  for (const p of r.positions) assert.ok(p.y - LABEL >= TOP - 0.5);
  // nearest neighbours along x in the same row are at least MIN_GAP apart
  const rowsAt = new Map();
  for (const q of b) rowsAt.set(q.y, [...(rowsAt.get(q.y) ?? []), q]);
  for (const line of rowsAt.values()) {
    line.sort((p, q) => p.x - q.x);
    for (let i = 1; i < line.length; i++) assert.ok(line[i].x - (line[i - 1].x + line[i - 1].w) >= MIN_GAP - 1);
  }
});

test("a manual zoom is the scale, and an overflowing grid stays centred", () => {
  const fit = statesLayout({ width: 300, height: 200, ...V, states: 4, rows: 2, layout: "row", zoom: 0 });
  const z = statesLayout({ width: 300, height: 200, ...V, states: 4, rows: 2, layout: "row", zoom: 2 });
  assert.equal(z.scale, 2);
  assert.ok(z.width > V.vw);
  const left = z.positions[0].x, right = V.vw - (z.positions[3].x + 300 * 2);
  assert.ok(Math.abs(left - right) <= 2);
  assert.ok(left < 0);
  // the orientation is the fitted one's
  assert.equal(z.across, fit.across);
  const one = statesLayout({ width: 300, height: 200, ...V, states: 4, layout: "auto", zoom: 1 });
  assert.equal(one.scale, 1);
});

test("bad input does not throw", () => {
  const r = statesLayout({ width: 0, height: NaN, vw: 0, vh: 0, states: 0, rows: -1, layout: /** @type {any} */ ("x"), zoom: NaN });
  assert.equal(r.positions.length, 1);
  assert.ok(r.scale > 0);
});

// ── stateCells ────────────────────────────────────────────────────────────────────────────

const set = () => {};
const STATES = [{ name: "hover", force: "hover" }, { name: "focus-visible", force: "focus focus-visible" }, { name: "disabled", set }];

test("crossed: the original's states, then each preset at default and every state", () => {
  const r = stateCells(STATES, ["short", "rtl"], true);
  assert.deepEqual([r.columns, r.rows], [4, 3]);
  assert.equal(r.cells.length + 1, r.columns * r.rows); // + the original default the caller adds
  assert.deepEqual(r.cells.map((c) => c.name), [
    "hover", "focus-visible", "disabled",
    "short-default", "short-hover", "short-focus-visible", "short-disabled",
    "rtl-default", "rtl-hover", "rtl-focus-visible", "rtl-disabled",
  ]);
  assert.deepEqual(r.cells.map((c) => c.state).slice(3, 7), ["default", "hover", "focus-visible", "disabled"]);
  assert.equal(r.cells[0].preset, undefined);
  assert.equal(r.cells[4].preset, "short");
  assert.equal(r.cells[4].force, "hover");
  assert.equal(r.cells[6].set, set);
  assert.equal(r.cells[3].force, undefined);
  assert.equal(new Set(r.cells.map((c) => c.name)).size, r.cells.length);
  // input is not changed
  assert.deepEqual(Object.keys(STATES[0]), ["name", "force"]);
});

test("not crossed: one default per preset, a single wrapping grid", () => {
  const r = stateCells(STATES, ["short", "long", "custom"], false);
  assert.deepEqual(r.cells.map((c) => c.name), ["hover", "focus-visible", "disabled", "short-default", "long-default", "custom-default"]);
  assert.deepEqual([r.columns, r.rows], [7, 1]);
  assert.deepEqual(r.cells.slice(3).map((c) => c.preset), ["short", "long", "custom"]);
});

test("no presets, no states, and bad entries", () => {
  assert.deepEqual(stateCells([], [], true), { cells: [], columns: 1, rows: 1 });
  assert.deepEqual(stateCells(STATES, [], true).cells.map((c) => c.name), ["hover", "focus-visible", "disabled"]);
  assert.deepEqual([stateCells(STATES, [], true).columns, stateCells(STATES, [], true).rows], [4, 1]);
  const r = stateCells([{ name: "default" }, STATES[0], STATES[0], /** @type {any} */ (null)], ["original", "short", "short", ""], true);
  assert.deepEqual(r.cells.map((c) => c.name), ["hover", "short-default", "short-hover"]);
  assert.deepEqual([r.columns, r.rows], [2, 2]);
  assert.deepEqual(stateCells(/** @type {any} */ (undefined), /** @type {any} */ (undefined), false), { cells: [], columns: 1, rows: 1 });
});

test("a crossed set lays out as a matrix: a preset per row, a state per column", () => {
  const { cells, columns, rows } = stateCells(STATES, ["short", "long"], true);
  const r = statesLayout({ width: 120, height: 40, ...V, states: columns, rows, layout: "row", zoom: 0 });
  assert.equal(r.positions.length, cells.length + 1);
  // short-hover sits under hover, in short's row
  const at = (name) => r.positions[cells.findIndex((c) => c.name === name) + 1];
  assert.equal(at("short-hover").x, at("hover").x);
  assert.equal(at("short-hover").y, at("short-default").y);
  assert.ok(at("long-default").y > at("short-default").y);
});

// ── Geometry: seven rows fit small views ───────────────────────────────────────────────────

test("seven content rows fit a narrow, short view, with readable gaps", () => {
  for (const [vw, vh] of [[390, 640], [360, 480], [800, 420]]) {
    for (const layout of ["row", "column", "auto"]) {
      const r = statesLayout({ width: 140, height: 44, vw, vh, states: 5, rows: 7, layout: /** @type {any} */ (layout), zoom: 0 });
      assert.equal(r.positions.length, 35);
      assert.ok(r.width <= FILL * vw + 1 && r.height <= FILL * (vh - TOP) + 1, `${vw}×${vh} ${layout}: ${r.width}×${r.height}`);
      assert.ok(r.scale > 0.15, `${vw}×${vh} ${layout}: scale ${r.scale}`); // without the tighter gaps, 360×480 row is ~0.08
      for (const p of r.positions) assert.ok(p.y - LABEL >= TOP - 0.5 && p.x >= -0.5);
      // no two boxes (with their labels) overlap, and gaps stay at least TIGHT_GAP
      const b = boxes(r, 140, 44);
      for (let i = 0; i < b.length; i++)
        for (let j = i + 1; j < b.length; j++) {
          const p = b[i], q = b[j];
          const apart = p.x + p.w + TIGHT_GAP - 1 <= q.x || q.x + q.w + TIGHT_GAP - 1 <= p.x
            || p.y + p.h + TIGHT_GAP - 1 <= q.y - LABEL || q.y + q.h + TIGHT_GAP - 1 <= p.y - LABEL;
          assert.ok(apart, `${vw}×${vh} ${layout}: boxes ${i} and ${j} overlap`);
        }
    }
  }
});

test("in a roomy view the gaps are as before, and a manual zoom is still the scale", () => {
  const r = statesLayout({ width: 120, height: 40, ...V, states: 5, rows: 7, layout: "row", zoom: 0 });
  const gx = r.positions[1].x - (r.positions[0].x + 120 * r.scale);
  assert.ok(gx >= MIN_GAP - 1, `${gx}`);
  const z = statesLayout({ width: 120, height: 40, vw: 390, vh: 640, states: 5, rows: 7, layout: "row", zoom: 1.5 });
  assert.equal(z.scale, 1.5);
  assert.equal(z.positions.length, 35);
  const left = z.positions[0].x, right = 390 - (z.positions[4].x + 120 * 1.5);
  assert.ok(Math.abs(left - right) <= 2);
});

// ── crossContent ───────────────────────────────────────────────────────────────────────────

class FEl {
  constructor(tag, attrs = {}, kids = []) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.childNodes = kids.map((k) => (typeof k === "string" ? { nodeType: 3, data: k } : k));
  }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
}
const h = (tag, attrs, ...kids) => new FEl(tag, attrs || {}, kids);

test("single controls cross", () => {
  assert.equal(crossContent(h("button", null, h("svg", null, h("path")), h("span", null, "Save"), h("kbd", null, "⌘S"))), true);
  assert.equal(crossContent(h("a", { href: "/x" }, "Read more")), true);
  assert.equal(crossContent(h("input", { type: "text" })), true);
  assert.equal(crossContent(h("input", {})), true);
  assert.equal(crossContent(h("textarea")), true);
  assert.equal(crossContent(h("select", null, h("option", null, "A"), h("option", null, "B"))), true);
  assert.equal(crossContent(h("div", { role: "button", tabindex: "0" }, "Go")), true);
  assert.equal(crossContent(h("span", { role: "switch" }, h("span"))), true);
  assert.equal(crossContent(h("div", { role: "combobox" }, "Pick")), true);
  assert.equal(crossContent(h("label", null, "Email ", h("input", { type: "email" }))), true);
  assert.equal(crossContent(h("label", null, h("input", { type: "checkbox" }), h("span", null, "Remember me"))), true);
});

test("cards, forms, tables and groups do not cross", () => {
  assert.equal(crossContent(h("form", null, h("input"), h("button", null, "Send"))), false);
  assert.equal(crossContent(h("table", null, h("tr", null, h("td", null, "1")))), false);
  assert.equal(crossContent(h("div", { class: "card" }, h("h3", null, "Title"), h("p", null, "Body"), h("a", { href: "#" }, "More"))), false);
  assert.equal(crossContent(h("a", { href: "/post" }, h("img", { src: "x" }), h("h2", null, "Post"))), false); // a card that is a link
  assert.equal(crossContent(h("div", null, h("button", null, "A"), h("button", null, "B"))), false);
  assert.equal(crossContent(h("a", { href: "#" }, h("button", null, "A"))), false);
  assert.equal(crossContent(h("label", null, "Two", h("input"), h("input"))), false);
  assert.equal(crossContent(h("label", null, "Plain")), false);
  assert.equal(crossContent(h("div", null, "text")), false);
  assert.equal(crossContent(h("a", null, "no href")), false);
  assert.equal(crossContent(h("input", { type: "hidden" })), false);
  assert.equal(crossContent(null), false);
  assert.equal(crossContent(/** @type {any} */ ({ nodeType: 3 })), false);
});
