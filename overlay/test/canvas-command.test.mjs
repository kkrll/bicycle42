// b42.canvas (src/canvas/command.js): what a host's script may read of the reviewer's selection,
// and the styles it may preview on it (script-css.js, script-edits.js).
// Asked as the host asks, through window.__b42.variantCommand, of a selection made with the pointer.
// CHROMIUM=/path/to/chrome overrides the browser. Run: node --test test/canvas-command.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { serve } from "../scripts/serve.mjs";

const CANDIDATES = [
  process.env.CHROMIUM,
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean);
const executablePath = CANDIDATES.find((p) => existsSync(p));

let server, browser, base;

before(async () => {
  assert.ok(executablePath, `no Chromium found; set CHROMIUM (tried ${CANDIDATES.join(", ")})`);
  server = await serve(0);
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath, headless: true });
});

after(async () => {
  await browser?.close();
  server?.close();
});

/** The canvas test page with `html` as all there is on it, in `mode`. */
async function open(html, mode = "canvas") {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  page.setDefaultTimeout(5000);
  await page.goto(`${base}/?delay=150&page=canvas`, { timeout: 30000 });
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/canvas.html"));
  await f.waitForFunction(() => document.documentElement.hasAttribute("data-b42-review"));
  await f.evaluate(([html, mode]) => {
    document.body.style.cssText = "margin:0;padding:0";
    const box = document.createElement("div");
    box.id = "test";
    box.innerHTML = html;
    document.body.replaceChildren(box);
    window.__b42.receive({ type: "mode", mode });
  }, [html, mode]);
  await frames(f);
  return { page, f };
}
const frames = (f) => f.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
async function click(page, f, sel, options) {
  const b = await f.locator(sel).boundingBox();
  if (options?.shift) await page.keyboard.down("Shift");
  await page.mouse.click(b.x + 4, b.y + (options?.dy ?? 4));
  if (options?.shift) await page.keyboard.up("Shift");
  await frames(f);
}
/** What the command gives, as the host gets it (JSON), or { error }. */
const ask = async (f, op, key, value) => JSON.parse(await f.evaluate(([op, key, value]) => {
  try {
    return JSON.stringify(window.__b42.variantCommand({ op: `canvas.${op}`, ...(key === null ? {} : { key }), ...(value === null ? {} : { value }) }));
  } catch (err) {
    return JSON.stringify({ error: err.message });
  }
}, [op, key ?? null, value ?? null]));

const ROW = `<div id="row" style="display:flex;gap:16px;padding:10px;width:400px">
  <div id="a" class="card one" style="width:100px;height:50px;padding:4px 8px;border:2px solid red">A</div>
  <div id="b" class="card" style="width:100px;height:50px">B</div>
  <div id="c" class="card" style="width:60px;height:50px">C</div></div>`;

test("nothing selected: selection is null, the others say what to do; Preview has no selection", async () => {
  const { page, f } = await open(ROW);
  assert.equal(await ask(f, "selection"), null);
  assert.match((await ask(f, "measure")).error, /Nothing is selected/);
  assert.match((await ask(f, "styles")).error, /Nothing is selected/);
  await click(page, f, "#a");
  assert.equal((await ask(f, "selection")).count, 1);
  await f.evaluate(() => window.__b42.receive({ type: "state", enabled: false, draft: null, pins: [], templates: [] }));
  assert.equal(await ask(f, "selection"), null);
  await page.close();
});

test("the element selected in Edit: who it is, its box, its place among its neighbours", async () => {
  const { page, f } = await open(ROW);
  await click(page, f, "#a");
  const before = await f.evaluate(() => document.documentElement.outerHTML);

  const s = await ask(f, "selection");
  assert.equal(s.mode, "canvas");
  assert.equal(s.previewing, false);
  const [el] = s.elements;
  assert.deepEqual([el.selector, el.tag, el.id, el.classes, el.visible, el.inFrame], ["#a", "div", "a", ["card", "one"], true, false]);
  assert.deepEqual(el.rect, { x: 10, y: 10, w: 100, h: 50 });

  const m = (await ask(f, "measure")).elements[0];
  assert.deepEqual(m.rect, el.rect);
  assert.deepEqual(m.layout, { w: 100, h: 50 });
  assert.deepEqual(m.padding, { top: 4, right: 8, bottom: 4, left: 8 });
  assert.deepEqual(m.border, { top: 2, right: 2, bottom: 2, left: 2 });
  assert.equal(m.inViewport, true);
  assert.equal(m.previous, null);
  assert.equal(m.next.selector, "#b");
  assert.deepEqual(m.next.gap, { x: 16, y: -50 });
  assert.equal(m.parent.selector, "#row");
  assert.deepEqual([m.parent.display, m.parent.columnGap], ["flex", 16]);
  assert.deepEqual([m.parent.distance.left, m.parent.distance.right], [10, 290]);
  assert.equal(m.clippedBy, null);

  await ask(f, "styles");
  assert.equal(await f.evaluate(() => document.documentElement.outerHTML), before, "nothing is written");
  await page.close();
});

test("overflow: what sticks out of the element, and what cuts the element off", async () => {
  const { page, f } = await open(`<div id="clip" style="position:relative;overflow:hidden;width:200px;height:100px;border:5px solid">
    <div id="wide" style="width:250px;height:40px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis"><i style="display:block;width:400px;height:20px"></i></div>
    <div style="overflow:hidden;width:50px;height:20px"><div id="abs" style="position:absolute;left:120px;top:60px;width:60px;height:30px"></div></div></div>`);
  await click(page, f, "#wide", { dy: 36 }); // (under the wide thing in it)
  const m = (await ask(f, "measure")).elements[0];
  assert.deepEqual([m.selector, m.overflow.x, m.overflow.overflowX, m.overflow.textOverflow], ["#wide", 150, "hidden", "ellipsis"]);
  assert.equal(m.clippedBy.selector, "#clip");
  assert.deepEqual(m.clippedBy.by, { top: 0, right: 60, bottom: 0, left: 0 }); // (190 px inside the borders)
  // An absolute one is not cut by the box it is written in, only by the one it is placed in.
  await click(page, f, "#abs");
  const a = (await ask(f, "measure")).elements[0];
  assert.deepEqual([a.selector, a.clippedBy], ["#abs", null]);
  await page.close();
});

// Caught 2026-12-23: the overlay's own cursor was given as the page's.
test("styles: the common ones, one by name, and nothing that carries words or addresses", async () => {
  const { page, f } = await open(`<div id="s" title="private words" style="--secret:hunter2;width:200px;height:80px;font-size:18px;color:rgb(1,2,3);
    background-image:url('https://example.com/a)b.png?token=abc'),linear-gradient(red,blue);filter:url(/x.svg#private) blur(1px)">hidden words</div>`);
  await click(page, f, "#s");
  const all = (await ask(f, "styles")).elements[0].styles;
  assert.deepEqual([all["font-size"], all.color, all.display], ["18px", "rgb(1, 2, 3)", "block"]);
  assert.match(all["background-image"], /^url\(…\), linear-gradient\(/);
  assert.deepEqual((await ask(f, "styles", "font-size")).elements[0].styles, { "font-size": "18px" });
  assert.deepEqual((await ask(f, "styles", "fontSize")).elements[0].styles, { "font-size": "18px" });
  assert.equal((await ask(f, "styles", "filter")).elements[0].styles.filter, "url(…) blur(1px)");
  for (const key of ["content", "--secret", "src", "list-style-image", "cursor", "nope", "constructor", "__proto__", "color;x", "#s", "", "x".repeat(300)])
    assert.match((await ask(f, "styles", key)).error, /^styles: /, key.slice(0, 20));
  for (const op of ["selection", "measure", "styles"])
    assert.doesNotMatch(JSON.stringify(await ask(f, op)), /words|hunter2|example\.com|token|x\.svg/, op);
  assert.match((await ask(f, "measure", "body")).error, /takes no property/);
  assert.match((await ask(f, "query")).error, /Unknown/);
  await page.close();
});

test("a note in progress: its elements against each other; an area has a box and no element", async () => {
  const { page, f } = await open(ROW, "notes");
  await click(page, f, "#a");
  assert.equal((await ask(f, "selection")).mode, "notes");
  await click(page, f, "#b", { shift: true });
  const m = await ask(f, "measure");
  assert.deepEqual(m.elements.map((e) => e.selector), ["#a", "#b"]);
  assert.deepEqual(m.between, [{ from: 0, to: 1, gap: { x: 16, y: -50 }, aligned: ["top", "center-y", "bottom"], sameWidth: true, sameHeight: true }]);
  await page.close();

  const area = await open(ROW, "notes");
  const at = await area.f.locator("#test").boundingBox();
  await area.page.mouse.move(at.x + 500, at.y + 300);
  await area.page.mouse.down();
  await area.page.mouse.move(at.x + 700, at.y + 400, { steps: 4 });
  await area.page.mouse.up();
  await frames(area.f);
  const s = await ask(area.f, "selection");
  assert.deepEqual([s.count, s.elements, s.area], [0, [], { x: 500, y: 300, w: 200, h: 100 }]);
  assert.match((await ask(area.f, "measure")).error, /area or a drawing/);
  await area.page.close();
});

test("an element in a same-origin frame is measured in the page's coordinates", async () => {
  const { page, f } = await open(`<iframe id="fr" style="border:0;margin:30px;width:300px;height:200px" srcdoc="<body style='margin:0'><p id='in' style='margin:20px;width:100px;height:40px;padding:5px'></p></body>"></iframe>`);
  await page.waitForFunction(() => document.getElementById("page").contentDocument.getElementById("fr").contentDocument?.getElementById("in"));
  const b = await f.locator("#fr").boundingBox();
  await page.mouse.click(b.x + 40, b.y + 40);
  await frames(f);
  const s = await ask(f, "selection");
  assert.deepEqual([s.elements[0].selector, s.elements[0].inFrame], ["#fr >>> #in", true]);
  const m = (await ask(f, "measure")).elements[0];
  assert.deepEqual(m.rect, { x: 50, y: 50, w: 110, h: 50 });
  assert.deepEqual(m.layout, { w: 110, h: 50 });
  await page.close();
});

test("an edit on show is said to be one, and the answers are bounded", async () => {
  const { page, f } = await open(`<div id="long" class="${Array.from({ length: 60 }, (_, i) => `c${i}${"x".repeat(90)}`).join(" ")}"
    style="height:60px;font-family:${Array.from({ length: 40 }, (_, i) => `Family${i}`).join(",")}"></div>`);
  await click(page, f, "#long");
  const s = await ask(f, "selection");
  assert.equal(s.elements[0].classes.length, 20);
  assert.ok(s.elements[0].classes.every((c) => c.length <= 80));
  assert.equal((await ask(f, "styles", "font-family")).elements[0].styles["font-family"].length, 200);
  await page.close();

  const many = await open(Array.from({ length: 30 }, (_, i) => `<p id="p${i}" style="margin:0;height:12px;width:300px"></p>`).join(""));
  await click(many.page, many.f, "#p0");
  await click(many.page, many.f, "#p24", { shift: true });
  const m = await ask(many.f, "measure");
  assert.deepEqual([m.count, m.truncated, m.elements.length, m.between.length], [25, true, 20, 19]);
  assert.ok(JSON.stringify(m).length < 64 * 1024);
  await many.page.keyboard.press("Escape");
  await click(many.page, many.f, "#p3");
  await many.page.keyboard.press("Delete");
  await frames(many.f);
  await click(many.page, many.f, "#p5");
  assert.equal((await ask(many.f, "selection")).previewing, true);
  await many.page.close();
});

// ── set, diff, reset ────────────────────────────────────────────────────────────────────────
const style = (f, sel, prop) => f.evaluate(([s, p]) => getComputedStyle(document.querySelector(s)).getPropertyValue(p), [sel, prop]);
const act = (page, a) => page.evaluate((x) => window.__harness.act("canvas", x), a);
const view = (page) => page.evaluate(() => window.__harness.panel.filter((m) => m.panel === "canvas" && m.view).at(-1).view);
const notes = (page) => page.evaluate(() => window.__harness.notes.length);
/** The same page with its inline styles in a stylesheet: a preview, being one too, does not beat
 *  an inline style (nor does the reviewer's own edit). */
const styled = (html) => {
  let css = "";
  const out = html.replace(/id="(\w+)"([^>]*?) style="([^"]*)"/g, (_, id, rest, text) => ((css += `#${id} { ${text} }\n`), `id="${id}"${rest}`));
  return `<style>${css}</style>${out}`;
};
/** The host draws the inspector: its acts are the reviewer's hands. */
async function openHosted(html) {
  const { page, f } = await open(styled(html));
  await page.evaluate(() => window.__harness.hostDocks(["canvas"]));
  await page.waitForFunction(() => window.__harness.panel.some((m) => m.panel === "canvas" && m.view));
  return { page, f };
}
/** What the reviewer types in Element styles, up to its undo step. */
async function type(page, f, css) {
  await act(page, { type: "text", field: "css", text: css, id: (await view(page)).sel.id });
  await act(page, { type: "commit" });
  await frames(f);
}

test("set: the selection only, as an unsent edit in the inspector; undo and redo are the reviewer's", async () => {
  const { page, f } = await openHosted(ROW);
  assert.match((await ask(f, "set", "color", "red")).error, /Nothing is selected in Edit/);
  assert.match((await ask(f, "diff")).error, /Nothing is selected in Edit/);
  await click(page, f, "#b");
  const inline = await f.evaluate(() => document.getElementById("test").innerHTML);
  assert.deepEqual(await ask(f, "set", "paddingTop", " 12px "), {
    mode: "canvas", count: 1, previewing: true, unsent: 1, elsewhere: 0, property: "padding-top", value: "12px", changed: true,
    elements: [{ selector: "#b", tag: "div", from: "16px", to: "12px" }],
  });
  assert.equal((await ask(f, "set", "color", "rgb(1 2 3 / 50%)")).unsent, 1, "one element, one edit");
  assert.equal(await style(f, "#a", "color"), await style(f, "#c", "color"), "the ones beside it are as they were");
  assert.equal(await f.evaluate(() => document.getElementById("test").innerHTML), inline, "nothing is written on the page's elements");
  await frames(f);
  const v = await view(page);
  assert.equal(v.css.text, "padding-top: 12px;\ncolor: rgb(1 2 3 / 50%);");
  assert.deepEqual([v.css.error, v.batch.edits, v.batch.undo], ["", 1, true]);
  assert.deepEqual((await ask(f, "diff")).elements, [{ selector: "#b", tag: "div", changes: [
    { property: "padding-top", value: "12px", from: "16px", to: "12px" },
    { property: "color", value: "rgb(1 2 3 / 50%)", from: "rgb(28, 28, 30)", to: "rgba(1, 2, 3, 0.5)" },
  ] }]);
  // the same again is no step
  assert.equal((await ask(f, "set", "color", "rgb(1 2 3 / 50%)")).changed, false);
  await act(page, { type: "undo" });
  assert.equal(await style(f, "#b", "color"), "rgb(28, 28, 30)");
  assert.deepEqual((await ask(f, "diff")).elements[0].changes.map((c) => c.property), ["padding-top"]);
  await act(page, { type: "redo" });
  assert.equal((await ask(f, "diff")).elements[0].changes.length, 2);
  assert.equal(await notes(page), 0, "nothing is sent");
  await page.close();
});

test("reset takes out what scripts set and leaves the reviewer's edits; it is an undo step too", async () => {
  const { page, f } = await openHosted(ROW);
  await click(page, f, "#b");
  const theirs = "/* mine */ padding: 4px; color: blue";
  await type(page, f, theirs);
  await ask(f, "set", "padding", "20px");
  await ask(f, "set", "padding", "24px");
  const { elements: [el] } = await ask(f, "set", "width", "150px");
  assert.deepEqual([el.from, el.to], ["100px", "150px"]);
  const d = (await ask(f, "diff")).elements[0].changes;
  assert.deepEqual(d.map((c) => [c.property, c.from, c.to]), [["padding", "4px", "24px"], ["width", "100px", "150px"]], "from: with the reviewer's edit on");
  await frames(f);
  assert.equal((await view(page)).css.text, `${theirs};\npadding: 24px;\nwidth: 150px;`, "added after what they wrote, once");

  const r = await ask(f, "reset");
  assert.deepEqual([r.changed, r.unsent, r.elements], [true, 1, [{ selector: "#b", tag: "div", removed: ["padding", "width"] }]]);
  await frames(f);
  assert.equal((await view(page)).css.text, `${theirs};`);
  assert.equal(await style(f, "#b", "padding-top"), "4px");
  const again = await ask(f, "reset");
  assert.deepEqual([again.changed, again.elements[0].removed], [false, []]);
  await act(page, { type: "undo" });
  assert.deepEqual([await style(f, "#b", "padding-top"), await style(f, "#b", "width")], ["24px", "150px"]);
  await page.close();
});

test("a declaration the reviewer changed after a script set it is theirs: reset leaves it", async () => {
  const { page, f } = await openHosted(ROW);
  await click(page, f, "#b");
  await ask(f, "set", "width", "150px");
  await ask(f, "set", "height", "70px");
  await frames(f);
  const id = (await view(page)).sel.id;
  await act(page, { type: "value", id, prop: "width", value: "180px" });
  assert.deepEqual((await ask(f, "diff")).elements[0].changes.map((c) => c.property), ["height"]);
  await ask(f, "reset");
  assert.deepEqual([await style(f, "#b", "width"), await style(f, "#b", "height")], ["180px", "50px"]);
  await page.close();
});

test("diff and reset are of the selection: what was set on another element is counted, and stays", async () => {
  const { page, f } = await openHosted(ROW);
  await click(page, f, "#a");
  await ask(f, "set", "opacity", "0.5");
  await click(page, f, "#b");
  const d = await ask(f, "diff");
  assert.deepEqual([d.elsewhere, d.unsent, d.elements], [1, 1, [{ selector: "#b", tag: "div", changes: [] }]]);
  assert.equal((await ask(f, "reset")).changed, false);
  assert.equal(await style(f, "#a", "opacity"), "0.5");
  // a range: every one of it, in one step
  await click(page, f, "#c", { shift: true });
  const s = await ask(f, "set", "width", "80px");
  assert.deepEqual(s.elements.map((e) => [e.selector, e.from, e.to]), [["#b", "100px", "80px"], ["#c", "60px", "80px"]]);
  await act(page, { type: "undo" });
  assert.deepEqual([await style(f, "#b", "width"), await style(f, "#c", "width"), await style(f, "#a", "opacity")], ["100px", "60px", "0.5"]);
  await page.close();
});

test("set takes one plain value of a property that loads nothing; a refused one changes nothing", async () => {
  const { page, f } = await open(`<style>#t { width: 200px; height: 80px; --space-40000: 12px; --pic: url(https://example.com/x.png); }</style><div id="t">T</div>`);
  const asked = [];
  page.on("request", (r) => asked.push(r.url()));
  await click(page, f, "#t");
  for (const key of ["background", "background-image", "filter", "mask", "content", "cursor", "position", "z-index", "transform", "transition", "animation",
    "font", "font-family", "all", "--space-40000", "color;x", "#t", "__proto__", "constructor", "", "x".repeat(300)])
    assert.match((await ask(f, "set", key, "initial")).error, /^set: /, key.slice(0, 20));
  for (const [key, v] of [
    ["color", "red; background: url(https://example.com/x)"], ["color", "red } body { color: red"], ["color", "red !important"], ["color", "re\\64"],
    ["color", "red /* x"], ["color", "red\n"+"blue"], ["color", "nope"], ["color", "12px"], ["color", ""], ["color", `rgb(${"1".repeat(300)})`],
    ["background-color", "url(https://example.com/x)"], ["background-color", "image-set(x)"], ["background-color", "var(--pic)"], ["color", "attr(title)"],
    ["width", "env(x)"], ["width", "var(--nope)"], ["width", "var(--nope, 10px)"], ["width", "10001px"], ["width", "1e9px"], ["width", "12"], ["width", 12],
    ["grid-template-columns", "repeat(500, 1fr)"], ["display", "none"],
  ]) assert.match((await ask(f, "set", key, v)).error, /^set: /, `${key}: ${String(v).slice(0, 40)}`);
  assert.match((await ask(f, "diff", "color")).error, /takes no property/);
  assert.match((await ask(f, "reset", undefined, "x")).error, /takes no value/);
  const none = await ask(f, "diff");
  assert.deepEqual([none.previewing, none.unsent], [false, 0]);

  for (const [key, v, to] of [["padding-left", "var(--space-40000)", "12px"], ["width", "calc(100px + 2 * var(--space-40000))", "124px"], ["color", "#123456", "rgb(18, 52, 86)"],
    ["background-color", "color-mix(in srgb, red, blue 50%)", null], ["border-radius", "8px / 4px", "8px / 4px"], ["box-shadow", "0 2px 8px rgba(0, 0, 0, 0.2)", null],
    ["display", "grid", "grid"], ["grid-template-columns", "repeat(2, minmax(0, 1fr))", null], ["aspectRatio", "16 / 9", "16 / 9"]]) {
    const s = await ask(f, "set", key, v);
    assert.equal(s.error, undefined, `${key}: ${v}`);
    if (to) assert.equal(s.elements[0].to, to, key);
  }
  assert.deepEqual(asked, []);
  await page.close();
});

test("set and diff read where a value ends, not the start of the page's transition to it", async () => {
  const { page, f } = await open(styled(`<div id="t" style="width:100px;height:60px;transition:width 5s"></div>`));
  await click(page, f, "#t");
  const s = await ask(f, "set", "width", "300px");
  assert.deepEqual([s.elements[0].from, s.elements[0].to], ["100px", "300px"]);
  const [c] = (await ask(f, "diff")).elements[0].changes;
  assert.deepEqual([c.from, c.to], ["100px", "300px"]);
  assert.equal(await style(f, "#t", "width"), "300px");
  assert.match(await style(f, "#t", "transition"), /^width 5s/, "the page's transition is back");
  await page.close();
});

test("diff leaves the page scrolled where it was", async () => {
  const { page, f } = await open(styled(`<div id="t" style="width:100px;height:60px"></div>`));
  await click(page, f, "#t");
  await ask(f, "set", "height", "3000px");
  await f.evaluate(() => window.scrollTo(0, 1500));
  assert.equal(await f.evaluate(() => window.scrollY), 1500);
  assert.equal((await ask(f, "diff")).elements[0].changes[0].from, "60px");
  assert.equal(await f.evaluate(() => window.scrollY), 1500);
  await page.close();
});

test("while the reviewer types, or has left a declaration unfinished, a script waits", async () => {
  const { page, f } = await openHosted(ROW);
  await click(page, f, "#b");
  const id = (await view(page)).sel.id;
  await act(page, { type: "text", field: "css", text: "color: gre", id, hold: true });
  for (const [op, ...a] of [["set", "width", "10px"], ["diff"], ["reset"]]) assert.match((await ask(f, op, ...a)).error, /reviewer is editing/, op);
  for (const css of ["color: red; /* open", "width: calc(10px", "&:hover { color: red", "color: 'x"]) {
    await type(page, f, css);
    assert.match((await ask(f, "set", "width", "10px")).error, /unfinished/, css);
    assert.equal((await view(page)).css.text, css);
  }
  await type(page, f, "color: red");
  assert.equal((await ask(f, "set", "width", "90px")).elements[0].to, "90px");
  await page.close();
});

test("the limit of edits holds, and a refused set leaves the batch and its history alone", async () => {
  const { page, f } = await openHosted(Array.from({ length: 45 }, (_, i) => `<p id="p${i}" style="margin:0;height:12px;width:300px"></p>`).join(""));
  await click(page, f, "#p0");
  await click(page, f, "#p24", { shift: true });
  assert.match((await ask(f, "set", "width", "200px")).error, /20 selected elements/);
  for (const [a, b] of [[0, 19], [20, 38]]) {
    await page.keyboard.press("Escape");
    await click(page, f, `#p${a}`);
    await click(page, f, `#p${b}`, { shift: true });
    assert.equal((await ask(f, "set", "width", "200px")).count, b - a + 1);
  }
  await page.keyboard.press("Escape");
  await click(page, f, "#p39");
  await click(page, f, "#p42", { shift: true }); // (not the one next to it: the selection's own handle is there)
  const over = await ask(f, "set", "width", "200px");
  assert.match(String(over.error), /40 edits is the limit/, JSON.stringify(over));
  assert.deepEqual([await style(f, "#p39", "width"), (await ask(f, "diff")).unsent], ["300px", 39]);
  await page.close();
});

test("what a script set is still its own after a reload, and goes with the batch only when the reviewer sends", async () => {
  // (the harness's own page, not one put in by the test: that would be gone after the reload)
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  await page.goto(`${base}/?delay=150&page=canvas`);
  const ready = async () => {
    await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
    const f = page.frames().find((fr) => fr.url().endsWith("/harness/canvas.html"));
    await f.waitForFunction(() => document.documentElement.hasAttribute("data-b42-review"));
    return f;
  };
  let f = await ready();
  await page.evaluate(() => window.__harness.hostDocks(["canvas"]));
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "canvas" }));
  await frames(f);
  const CARD = "#plans article:nth-of-type(2)";
  await click(page, f, CARD);
  await ask(f, "set", "padding", "30px");
  await page.waitForFunction(() => Object.keys(window.__harness.draft?.edits?.els ?? {}).length === 1);
  await f.evaluate(() => location.reload()).catch(() => {});
  await page.waitForTimeout(300);
  f = await ready();
  await f.waitForFunction((s) => getComputedStyle(document.querySelector(s)).paddingTop === "30px", CARD);
  await frames(f);
  await click(page, f, CARD);
  assert.deepEqual((await ask(f, "diff")).elements[0].changes.map((c) => [c.property, c.value]), [["padding", "30px"]]);
  assert.equal(await notes(page), 0);
  await act(page, { type: "send" });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const [edit] = await page.evaluate(() => window.__harness.notes[0].edits);
  assert.deepEqual([edit.kind, edit.css, "code" in edit], ["style", "padding: 30px;", false]);
  assert.ok(edit.changes.some((c) => c.prop === "padding" && c.to === "30px"));
  await page.close();
});

test("in a same-origin frame a style is previewed on the frame's element", async () => {
  const { page, f } = await open(`<iframe id="fr" style="border:0;margin:30px;width:300px;height:200px" srcdoc="<style>body{margin:0}#in{margin:20px;width:100px;height:40px}</style><p id='in'></p>"></iframe>`);
  await page.waitForFunction(() => document.getElementById("page").contentDocument.getElementById("fr").contentDocument?.getElementById("in"));
  const b = await f.locator("#fr").boundingBox();
  await page.mouse.click(b.x + 40, b.y + 40);
  await frames(f);
  const s = await ask(f, "set", "width", "150px");
  assert.deepEqual(s.elements, [{ selector: "#fr >>> #in", tag: "p", from: "100px", to: "150px" }]);
  assert.equal((await ask(f, "diff")).elements[0].changes[0].from, "100px");
  assert.deepEqual((await ask(f, "reset")).elements[0].removed, ["width"]);
  assert.equal(await f.evaluate(() => { const d = document.getElementById("fr").contentDocument; return d.defaultView.getComputedStyle(d.getElementById("in")).width; }), "100px");
  await page.close();
});

test("a note in progress is read, not styled", async () => {
  const { page, f } = await open(ROW, "notes");
  await click(page, f, "#a");
  assert.equal((await ask(f, "selection")).mode, "notes");
  assert.match((await ask(f, "set", "color", "red")).error, /in Edit/);
  await page.close();
});

test("a page's inline style wins, as over the reviewer's own edit: the answer says nothing moved", async () => {
  const { page, f } = await open(ROW);
  await click(page, f, "#b");
  const [el] = (await ask(f, "set", "width", "150px")).elements;
  assert.deepEqual([el.from, el.to], ["100px", "100px"]);
  await page.close();
});
