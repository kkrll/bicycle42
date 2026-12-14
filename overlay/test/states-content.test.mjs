// Unit tests for src/canvas/states-content.js: the states stage's text stress presets (what a copy
// says). No browser: a small fake DOM with only what the module reads and writes (nodeType,
// tagName, childNodes, attributes, Text.data, a field's value, cloneNode), and, for the CSS cases,
// an ownerDocument whose getComputedStyle returns each element's `css`. Run: bun run test
import { test } from "node:test";
import assert from "node:assert/strict";
import { applyContent, contentLabel, contentPlan, PRESETS, slotText, UNBREAKABLE } from "../src/canvas/states-content.js";

class FText {
  constructor(data) { this.nodeType = 3; this.nodeName = "#text"; this.data = data; }
  cloneNode() { return new FText(this.data); }
}
class FEl {
  constructor(tag, attrs = {}, kids = []) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    const { css, ...rest } = attrs;
    this.css = css || null; // the computed style the fake window gives
    this.attrs = new Map(Object.entries(rest));
    this.childNodes = kids.map((k) => (typeof k === "string" ? new FText(k) : k));
    if (this.tagName === "INPUT" || this.tagName === "TEXTAREA") this.value = rest.value ?? "";
  }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  hasAttribute(n) { return this.attrs.has(n); }
  setAttribute(n, v) { this.attrs.set(n, String(v)); }
  removeAttribute(n) { this.attrs.delete(n); }
  cloneNode(deep) {
    const c = new FEl(this.tagName, Object.fromEntries(this.attrs), deep ? this.childNodes.map((k) => k.cloneNode(true)) : []);
    if ("value" in this) c.value = this.value; // as the DOM copies a field's value
    return c; // no ownerDocument, no css: a copy is not laid out
  }
}
const h = (tag, attrs, ...kids) => new FEl(tag, attrs || {}, kids);
/** Lay `root` out in a fake window: getComputedStyle gives each element's css (visible by default). */
const laidOut = (root) => {
  root.ownerDocument = { defaultView: { getComputedStyle: (el) => ({ display: "block", visibility: "visible", position: "static", ...(el.css || {}) }) } };
  return root;
};
/** Every node's kind, in order: the shape a preset must keep. */
const shape = (n) => (n.nodeType === 3 ? "#" : `${n.tagName}(${n.childNodes.map(shape).join(",")})`);
const snapshot = (n) => JSON.stringify(n, (k, v) => (k === "ownerDocument" ? undefined : v instanceof Map ? [...v] : v));
const origs = (el) => contentPlan(el).map((s) => s.orig);
const at = (root, path) => path.reduce((n, i) => n.childNodes[i], root);
/** Apply a preset to a fresh copy and read back each slot's words (text data, value or placeholder). */
const run = (src, preset, custom) => {
  const plan = contentPlan(src);
  const copy = src.cloneNode(true);
  const changed = applyContent(copy, plan, preset, custom);
  const read = (s) => { const n = s.path.length ? at(copy, s.path) : copy; return s.kind === "text" ? n.data : s.kind === "value" ? n.value : n.getAttribute("placeholder"); };
  return { plan, copy, changed, out: plan.map(read) };
};
const ARABIC = /^[؀-ۿ]+$/;

const iconButton = () => h("button", { class: "btn" },
  h("svg", { "aria-hidden": "true" }, h("title", null, "Floppy disk icon")), " ",
  h("span", null, "Save changes"),
  h("kbd", null, "Ctrl S"));
const card = () => h("article", null,
  h("h3", null, "  Weekend ride  "),
  h("p", null, "Join 12 riders for a 40 km loop along the river"),
  h("small", null, "Dec 14, 2024"),
  h("button", null, h("i", { class: "material-icons" }, "arrow_forward"), " Sign up"));

test("presets and labels: six presets, a short English label each, Original for anything else", () => {
  assert.deepEqual([...PRESETS], ["short", "long", "double", "blank", "rtl", "custom"]);
  assert.deepEqual(PRESETS.map(contentLabel), ["Short", "Long", "Double", "Blank", "RTL", "Custom"]);
  assert.equal(contentLabel("original"), "Original");
  assert.equal(contentLabel(undefined), "Original");
  assert.equal(contentLabel("toString"), "Original");
});

test("plan: every eligible slot, in document order, with kind, path, raw and key", () => {
  const plan = contentPlan(card());
  assert.deepEqual(plan.map((s) => s.orig), ["Weekend ride", "Join 12 riders for a 40 km loop along the river", "Sign up"]);
  assert.deepEqual(plan.map((s) => s.kind), ["text", "text", "text"]);
  assert.deepEqual(plan.map((s) => s.path), [[0, 0], [1, 0], [3, 1]]);
  assert.equal(plan[0].raw, "  Weekend ride  ");
  for (const s of plan) assert.equal(typeof s.key, "string");
  assert.ok(Array.isArray(plan));
});

test("plan: the icon's title, the shortcut and the svg are not slots", () => {
  assert.deepEqual(origs(iconButton()), ["Save changes"]);
});

test("plan: nothing to change gives an empty array", () => {
  assert.deepEqual(contentPlan(h("div")), []);
  assert.deepEqual(contentPlan(h("img", { alt: "A bike" })), []);
  assert.deepEqual(contentPlan(h("button", null, h("svg", null, h("title", null, "Close")))), []);
  assert.deepEqual(contentPlan(h("div", null, "   \n ")), []);
  assert.deepEqual(contentPlan(null), []);
  assert.deepEqual(contentPlan(new FText("Hello")), []);
});

test("keys: stable for the same element and its copies, distinct by path, kind and words", () => {
  const a = contentPlan(card()).map((s) => s.key);
  assert.deepEqual(contentPlan(card()).map((s) => s.key), a);
  assert.deepEqual(contentPlan(card().cloneNode(true)).map((s) => s.key), a);
  const twins = contentPlan(h("div", null, h("b", null, "Same"), h("b", null, "Same")));
  assert.notEqual(twins[0].key, twins[1].key);
  // Other words at the same place: another key, so a custom entry for the old words does not apply.
  assert.notEqual(contentPlan(h("p", null, "Hello"))[0].key, contentPlan(h("p", null, "Howdy"))[0].key);
  // Value and placeholder at the same place: other keys.
  assert.notEqual(contentPlan(h("input", { value: "Find" }))[0].key, contentPlan(h("input", { placeholder: "Find" }))[0].key);
  assert.equal(new Set(a).size, a.length);
});

test("plan skips markup-hidden and screen-reader text", () => {
  const el = h("div", null,
    h("script", null, "var aVeryLongScriptLine = 1;"),
    h("style", null, ".rule { color: red }"),
    h("template", null, "A template never shown"),
    h("noscript", null, "Turn on scripts"),
    h("span", { hidden: "" }, "Hidden by the attribute"),
    h("span", { "aria-hidden": "true" }, "Hidden from AT"),
    h("span", { inert: "" }, "Inert text"),
    h("span", { style: "display: none" }, "Display none"),
    h("span", { style: "content-visibility:hidden" }, "Content hidden"),
    h("span", { class: "foo sr-only" }, "Only for screen readers"),
    h("span", { class: "visually-hidden" }, "Also for screen readers"),
    h("span", { translate: "no" }, "Bicycle Brand"),
    h("span", { class: "notranslate" }, "Another Brand"),
    h("select", null, h("option", null, "An option")),
    h("code", null, "npm install"), h("pre", null, "preformatted words"), h("time", null, "last Tuesday"),
    h("details", null, h("summary", null, "More info"), h("p", null, "Closed body")),
    h("details", { open: "" }, h("summary", null, "Open one"), h("p", null, "Open body")),
    h("span", null, "Shown"));
  assert.deepEqual(origs(el), ["More info", "Open one", "Open body", "Shown"]);
});

test("plan skips icons and ligatures, but not a button that only has 'icon' in its class", () => {
  const el = h("div", null,
    h("i", { class: "material-icons" }, "home"),
    h("span", { class: "material-symbols-outlined" }, "settings"),
    h("span", { class: "fa fa-user" }, "user"),
    h("span", null, "arrow_forward"),
    h("button", { class: "btn icon-button" }, "Save"));
  assert.deepEqual(origs(el), ["Save"]);
});

test("plan skips numbers, prices, dates, units, addresses, emoji and under-two-letter text", () => {
  const not = ["42", "$12.99", "€ 1.200,00", "USD 30", "-15%", "2024-12-14", "14/12/2024", "Dec 14, 2024", "Monday 14", "10:30 am",
    "12 kg", "3.5 GB", "120 km/h", "ada@example.com", "https://bicycle42.com/x", "www.example.com", "🎉🚀", "→", "A", "⌘S", "x2", "—"];
  for (const t of not) assert.deepEqual(origs(h("span", null, t)), [], t);
  for (const t of ["OK", "Go", "3 items", "Monday", "May I help?", "🎉 Party"]) assert.deepEqual(origs(h("span", null, t)), [t], t);
});

test("plan reads the page's CSS on a laid-out element: display, visibility, sr-only clipping, icon fonts", () => {
  const el = laidOut(h("div", null,
    h("span", { css: { display: "none" } }, "Hidden by a class"),
    h("span", { css: { visibility: "hidden" } }, "Invisible", h("b", { css: { visibility: "visible" } }, "Visible child")),
    h("span", { css: { position: "absolute", clip: "rect(0px, 0px, 0px, 0px)", width: "1px", height: "1px" } }, "Clipped away"),
    h("span", { css: { position: "absolute", clipPath: "inset(50%)" } }, "Clipped by path"),
    h("span", { css: { position: "absolute", width: "1px", height: "1px" } }, "One pixel"),
    h("span", { css: { contentVisibility: "hidden" } }, "Skipped content"),
    h("span", { css: { fontFamily: "\"Material Symbols Outlined\"" } }, "Ligature"),
    h("input", { css: { visibility: "hidden" }, value: "Hidden field" }),
    h("span", { css: { position: "absolute" } }, "Positioned but shown"),
    h("span", null, "Plain")));
  assert.deepEqual(origs(el), ["Visible child", "Positioned but shown", "Plain"]);
});

test("fields: a value when there is one, else the placeholder; button inputs by value; not passwords, numbers or hidden", () => {
  const kinds = (el) => contentPlan(el).map((s) => [s.kind, s.orig]);
  assert.deepEqual(kinds(h("input", { value: "Ada Lovelace", placeholder: "Your name" })), [["value", "Ada Lovelace"]]);
  assert.deepEqual(kinds(h("input", { placeholder: "Search the shop" })), [["placeholder", "Search the shop"]]);
  assert.deepEqual(kinds(h("input", { type: "search", placeholder: "Find" })), [["placeholder", "Find"]]);
  assert.deepEqual(kinds(h("textarea", { value: "Some notes" }, "Some notes")), [["value", "Some notes"]]);
  assert.deepEqual(kinds(h("textarea", { placeholder: "Write here" })), [["placeholder", "Write here"]]);
  assert.deepEqual(kinds(h("input", { type: "submit", value: "Send it" })), [["value", "Send it"]]);
  assert.deepEqual(kinds(h("input", { type: "submit", placeholder: "Not shown" })), []);
  for (const type of ["password", "number", "date", "checkbox", "hidden", "range", "color"])
    assert.deepEqual(kinds(h("input", { type, value: "secret words", placeholder: "some words" })), [], type);
  assert.deepEqual(kinds(h("input", { value: "ada@example.com" })), [], "an address is data");
  // The live value, not the attribute: what the user typed on the page.
  const live = h("input", { value: "Old words" });
  live.value = "Typed words";
  assert.deepEqual(kinds(live), [["value", "Typed words"]]);
  // A label and its field: both.
  assert.deepEqual(kinds(h("label", null, "Email", h("input", { placeholder: "Your address" }))), [["text", "Email"], ["placeholder", "Your address"]]);
});

test("short: the first word or two, with the numbers that go with them", () => {
  const short = (t) => run(h("p", null, t), "short").out[0];
  assert.equal(short("Save"), "Save");
  assert.equal(short("Save changes"), "Save");
  assert.equal(short("Save all changes"), "Save");
  assert.equal(short("Save all your changes now"), "Save all");
  assert.equal(short("3 items selected"), "3 items");
  assert.equal(short("Page 3 of 10"), "Page 3");
  assert.equal(short("$5 off everything today"), "$5 off");
});

test("long: some 1.4 times as long, numbers kept, the unbreakable word in the largest slot only", () => {
  const { out, plan } = run(card(), "long");
  for (let i = 0; i < plan.length; i++) {
    const words = out[i].trim();
    assert.ok(words.startsWith(plan[i].orig), words);
    const body = words.replace(` ${UNBREAKABLE}`, "");
    assert.ok(body.length >= plan[i].orig.length * 1.4, `${body} is not 1.4×`);
    assert.ok(body.length > plan[i].orig.length);
  }
  assert.deepEqual(out.map((w) => w.includes(UNBREAKABLE)), [false, true, false]);
  assert.match(out[1], /12 riders for a 40 km/);
  assert.ok(!/[\s-]/.test(UNBREAKABLE));
  // A one-slot element: that slot is the largest.
  assert.ok(run(h("button", null, "Go"), "long").out[0].endsWith(UNBREAKABLE));
});

test("double: each slot's words twice, the space around them kept", () => {
  const { out } = run(card(), "double");
  assert.deepEqual(out, ["  Weekend ride Weekend ride  ", "Join 12 riders for a 40 km loop along the river Join 12 riders for a 40 km loop along the river", " Sign up Sign up"]);
});

test("blank: every slot empty, spaces too, the nodes kept", () => {
  const src = h("div", null, h("b", null, "  Title  "), h("input", { value: "Typed" }), h("input", { placeholder: "Hint text" }));
  const { out, copy } = run(src, "blank");
  assert.deepEqual(out, ["", "", ""]);
  assert.equal(shape(copy), shape(src));
  assert.equal(copy.childNodes[0].childNodes.length, 1, "the empty text node stays");
  assert.equal(copy.childNodes[2].hasAttribute("placeholder"), true);
});

test("rtl: an Arabic word for each word, numbers and data in place, dir and lang on the copy", () => {
  const { out, copy, plan } = run(card(), "rtl");
  for (let i = 0; i < plan.length; i++) {
    const before = plan[i].orig.split(" "), after = out[i].trim().split(" ");
    assert.equal(after.length, before.length, out[i]);
    before.forEach((w, j) => (/\d/.test(w) || w === "km" ? assert.equal(after[j], w) : assert.match(after[j], ARABIC, after[j])));
  }
  assert.ok(out[0].startsWith("  ") && out[0].endsWith("  "), "the space around it kept");
  assert.equal(copy.getAttribute("dir"), "rtl");
  assert.equal(copy.getAttribute("lang"), "ar");
  // Punctuation round a word stays: "Wait, (really)?" → "X, (Y)?"
  assert.match(run(h("p", null, "Wait, (really)?"), "rtl").out[0], /^[؀-ۿ]+, \([؀-ۿ]+\)\?$/);
});

test("rtl with nothing to change sets no direction", () => {
  const copy = h("div", null, "42").cloneNode(true);
  assert.equal(applyContent(copy, contentPlan(copy), "rtl"), false);
  assert.equal(copy.getAttribute("dir"), null);
});

test("custom: per slot by key; a missing key keeps the slot's words, \"\" empties it, unknown keys do nothing", () => {
  const src = card();
  const plan = contentPlan(src);
  const custom = { [plan[0].key]: "Mine", [plan[2].key]: "", "text@9:Nope": "Ignored" };
  const { out } = run(src, "custom", custom);
  assert.deepEqual(out, ["  Mine  ", plan[1].raw, ""]);
  // No custom words at all: every slot as it was.
  assert.deepEqual(run(src, "custom").out, plan.map((s) => s.raw));
  assert.deepEqual(run(src, "custom", null).out, plan.map((s) => s.raw));
});

test("custom typed again on the same copy: each slot follows, and back to its own words when its key goes", () => {
  const src = h("form", null, h("label", null, "Name"), h("input", { placeholder: "Your name" }), h("input", { type: "submit", value: "Send" }));
  const plan = contentPlan(src);
  const copy = src.cloneNode(true);
  const [label, ph, submit] = plan;
  applyContent(copy, plan, "custom", { [label.key]: "Full legal name", [ph.key]: "e.g. Ada", [submit.key]: "Go" });
  assert.equal(copy.childNodes[0].childNodes[0].data, "Full legal name");
  assert.equal(copy.childNodes[1].getAttribute("placeholder"), "e.g. Ada");
  assert.equal(copy.childNodes[2].value, "Go");
  applyContent(copy, plan, "custom", { [ph.key]: "" });
  assert.equal(copy.childNodes[0].childNodes[0].data, "Name");
  assert.equal(copy.childNodes[1].getAttribute("placeholder"), "");
  assert.equal(copy.childNodes[2].value, "Send");
});

test("fields take the words as their value or placeholder; a root field is its own slot", () => {
  const field = h("input", { placeholder: "Search" });
  const plan = contentPlan(field);
  assert.deepEqual(plan[0].path, []);
  const copy = field.cloneNode(true);
  applyContent(copy, plan, "double");
  assert.equal(copy.getAttribute("placeholder"), "Search Search");
  assert.equal(copy.value, "");
  assert.equal(field.getAttribute("placeholder"), "Search");
  const area = h("div", null, h("textarea", { value: "Hi there" })).cloneNode(true);
  applyContent(area, contentPlan(area), "short");
  assert.equal(area.childNodes[0].value, "Hi");
});

test("every preset changes the copy only, in place: same shape, same nodes, the source untouched", () => {
  const src = laidOut(card());
  const before = snapshot(src);
  const plan = contentPlan(src);
  for (const p of PRESETS) {
    const copy = src.cloneNode(true);
    const nodes = plan.map((s) => at(copy, s.path));
    assert.equal(applyContent(copy, plan, p, { [plan[0].key]: "Mine" }), true, p);
    assert.equal(shape(copy), shape(src), p);
    plan.forEach((s, i) => assert.equal(at(copy, s.path), nodes[i], `${p}: the same node`));
    assert.equal(copy.childNodes[2].childNodes[0].data, "Dec 14, 2024", `${p}: the date kept`);
    assert.equal(copy.childNodes[3].childNodes[0].childNodes[0].data, "arrow_forward", `${p}: the icon kept`);
  }
  assert.equal(snapshot(src), before);
});

test("original (or anything not a preset) puts every slot's own words back, exactly", () => {
  const src = card();
  const plan = contentPlan(src);
  const copy = src.cloneNode(true);
  applyContent(copy, plan, "long");
  assert.equal(applyContent(copy, plan, "original"), true);
  assert.equal(snapshot(copy), snapshot(src));
  applyContent(copy, plan, "blank");
  applyContent(copy, plan, "nope");
  assert.equal(snapshot(copy), snapshot(src));
});

test("a plan that does not fit the copy: what does not match is left alone, nothing throws", () => {
  const plan = contentPlan(card());
  const other = h("div", null, h("b", null, h("i", null, "Deep")));
  const before = snapshot(other);
  assert.equal(applyContent(other, plan, "long"), false);
  assert.equal(snapshot(other), before);
  assert.equal(applyContent(null, plan, "long"), false);
  assert.equal(applyContent(card(), [], "long"), false);
  assert.equal(applyContent(card(), null, "long"), false);
});

test("slotText: the words alone, for a preview or a menu", () => {
  const s = contentPlan(h("p", null, "Save all your changes now"))[0];
  assert.equal(slotText(s, "short"), "Save all");
  assert.equal(slotText(s, "double"), "Save all your changes now Save all your changes now");
  assert.equal(slotText(s, "blank"), "");
  assert.ok(slotText(s, "long", { largest: true }).endsWith(UNBREAKABLE));
  assert.ok(!slotText(s, "long").includes(UNBREAKABLE));
  assert.equal(slotText(s, "custom", { custom: { [s.key]: "Hi" } }), "Hi");
  assert.equal(slotText(s, "custom", { custom: {} }), null);
  assert.equal(slotText(s, "original"), null);
});
