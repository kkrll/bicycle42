// b42.canvas (src/canvas/command.js): what a host's script may read of the reviewer's selection.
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
const ask = async (f, op, key) => JSON.parse(await f.evaluate(([op, key]) => {
  try {
    return JSON.stringify(window.__b42.variantCommand({ op: `canvas.${op}`, ...(key === null ? {} : { key }) }));
  } catch (err) {
    return JSON.stringify({ error: err.message });
  }
}, [op, key ?? null]));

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
