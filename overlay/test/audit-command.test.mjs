// b42.audit (src/audit.js): what it finds on a page, and what it leaves alone.
// The module is put on a plain page together with the overlay, so nothing here needs a host.
// CHROMIUM=/path/to/chrome overrides the browser. Run: node --test test/audit-command.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { build } from "../scripts/build.mjs";

const executablePath = [
  process.env.CHROMIUM,
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean).find((p) => existsSync(p));
const overlay = build('import { auditCommand } from "./audit.js"; window.__audit = auditCommand;');

let browser, page;
before(async () => {
  assert.ok(executablePath, "no Chromium found; set CHROMIUM");
  browser = await chromium.launch({ executablePath, headless: true });
});
after(() => browser?.close());

/** A page with `html` as its body, audited. */
async function open(html, { width = 1000, css = "" } = {}) {
  await page?.close();
  page = await browser.newPage({ viewport: { width, height: 700 } });
  await page.setContent(`<!doctype html><html><head><style>body{margin:0;font:16px/1.5 Arial,sans-serif;color:#111;background:#fff}${css}</style></head><body>${html}</body></html>`);
  await page.addScriptTag({ content: overlay });
}
const ask = (command = { op: "audit.run" }) => page.evaluate((command) => {
  try {
    return JSON.parse(JSON.stringify(window.__audit(command)));
  } catch (err) {
    return { error: err.message };
  }
}, command);
const audit = async (html, options) => (await open(html, options), ask());
const kinds = (r) => r.issues.map((i) => `${i.kind} ${i.selector}`);

test("a sound page has no issues; the answer says what was looked at, and nothing is written", async () => {
  await open('<main id="m"><h1>Title</h1><p>Some words</p><button>Go</button></main>');
  const before = await page.evaluate(() => document.documentElement.outerHTML);
  const r = await ask();
  assert.equal(await page.evaluate(() => document.documentElement.outerHTML), before);
  assert.deepEqual(r.issues, []);
  assert.deepEqual([r.scope, r.viewport.w, r.viewport.h, r.inspected, r.truncated, r.limits], ["page", 1000, 700, 5, false, []]);
});

test("bad commands are refused", async () => {
  await open("<p>x</p>");
  assert.match((await ask({ op: "audit.fix" })).error, /Unknown audit command/);
  assert.match((await ask({ op: "audit.run", key: "#m" })).error, /"page" or "selection"/);
  assert.match((await ask({ op: "audit.run", value: "x" })).error, /only a scope/);
  assert.match((await ask({ op: "audit.run", key: "selection" })).error, /No element is selected/);
});

test("a page that scrolls sideways: the element that makes it, not what is in it", async () => {
  const html = '<section id="wide" style="width:600px"><p style="margin:0">Words</p></section><div style="overflow:auto"><div id="ok" style="width:900px">x</div></div>';
  const r = await audit(html, { width: 390 });
  assert.deepEqual(kinds(r), ["page-overflow #wide"]);
  assert.equal(r.issues[0].confidence, "measured");
  assert.deepEqual(r.issues[0].evidence, { availableWidth: 390, contentWidth: 600, past: 210, what: "element" });
  assert.equal(r.content.w, 600);
  assert.deepEqual(kinds(await audit(html)), []);
  const word = await audit(`<p id="p">${"W".repeat(60)}</p>`, { width: 390 });
  assert.deepEqual(kinds(word), ["page-overflow #p"]);
  assert.equal(word.issues[0].evidence.what, "text");
});

test("text cut off by a box, by the window, and text out of its painted box", async () => {
  const r = await audit(`<div id="cut" style="width:80px;overflow:hidden;white-space:nowrap"><span id="s">A long line of words</span></div>
    <button id="b" style="width:60px;height:30px;padding:0;border:0;background:#eee;white-space:nowrap">Start the free trial</button>`);
  assert.deepEqual(kinds(r), ["clipped #s", "box-overflow #b"]);
  assert.equal(r.issues[0].evidence.box, "#cut");
  assert.ok(r.issues[0].evidence.by.right > 30);
  const w = await audit('<p id="p" style="white-space:nowrap">A line that does not fit in a window as narrow as this one is</p>', { width: 240, css: "body{overflow-x:hidden}" });
  assert.deepEqual(kinds(w), ["clipped #p"]);
});

test("what is cut or leaves its box on purpose is left alone", async () => {
  const r = await audit(`
    <div style="width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">A long line of words</div>
    <div style="width:80px;overflow:auto;white-space:nowrap">A long line of words</div>
    <div style="width:80px;height:0;overflow:hidden">A closed panel</div>
    <div style="width:200px;overflow:hidden"><div style="display:flex;transform:translateX(-50px)"><p style="flex:none;width:200px">First slide</p><p style="flex:none;width:200px">Second</p></div></div>
    <div style="position:relative;width:100px;height:40px;background:#eee"><b style="position:absolute;top:-10px;right:-30px">Beta</b></div>
    <div style="width:200px;overflow:hidden"><div style="margin-right:-300px;white-space:nowrap">A picture made of words that runs past the edge</div></div>
    <h2 style="line-height:1;overflow:hidden;font-size:40px">Tight gyp</h2>
    <span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;color:#eee">For a screen reader</span>
    <div style="overflow:hidden;width:50px;height:50px"><img alt="" style="width:100px;height:100px"></div>
    <div style="display:none;color:#eee">Hidden</div><div style="opacity:0;color:#eee">Hidden</div><div style="visibility:hidden;color:#eee">Hidden</div>`);
  assert.deepEqual(kinds(r), []);
});

test("low contrast: the ratio and both colours, one issue for the same pair", async () => {
  const r = await audit(`<p id="a" style="color:#999">Faint</p><p style="color:#999">Faint too</p>
    <h2 id="h" style="color:#888;font-size:32px">Large enough</h2>
    <div style="background:rgb(0 0 0 / .5)"><p id="c" style="margin:0;color:#aaa">On a tint</p></div>
    <p id="o" style="color:oklch(0.8 0 0)">Any notation</p>
    <div style="height:40px;overflow:auto;background:#fffffe"><div style="height:200px"></div><p id="in" style="color:#999">Further down</p></div>
    <button disabled style="color:#ccc;background:#fff">Off</button>`);
  assert.deepEqual(kinds(r).sort(), ["low-contrast #a", "low-contrast #c", "low-contrast #in", "low-contrast #o"]);
  const a = r.issues.find((i) => i.selector === "#a");
  assert.equal(a.similar, 1);
  assert.deepEqual(a.evidence, { ratio: 2.84, required: 4.5, text: "#999999", background: "#ffffff", fontSize: 16, fontWeight: 400 });
  assert.equal(r.counts["low-contrast"], 5);
});

test("contrast that cannot be known is counted, not guessed", async () => {
  const r = await audit(`<div style="background:linear-gradient(#000,#333)"><p style="margin:0;color:#ddd">On a gradient</p></div>
    <div style="position:relative;height:60px"><div style="position:absolute;inset:0;background:#000"></div><p style="position:relative;margin:0;color:#fff">Over a sibling</p></div>
    <p style="color:#999;opacity:.9">Seen through</p>
    <div class="under" style="position:relative"><span style="position:relative;color:#fff">Over a pseudo</span></div>`,
    { css: ".under::before{content:'';position:absolute;inset:0;background:#000}" });
  assert.deepEqual(kinds(r), []);
  assert.equal(r.unmeasured.contrast, 4);
});

const list = (gaps, more = "") => `<div id="l" style="display:flex;flex-direction:column;${more}">${[0, ...gaps].map((g, i) => `<div class="i" id="i${i}" style="height:20px;margin-top:${g}px"></div>`).join("")}</div>`;
test("one gap that differs among comparable items; not a group's break, an even list or a grid", async () => {
  const r = await audit(list([16, 16, 10, 16]));
  assert.deepEqual(kinds(r), ["uneven-spacing #i3"]);
  assert.equal(r.issues[0].confidence, "heuristic");
  assert.deepEqual(r.issues[0].evidence, { axis: "y", usualGap: 16, gap: 10, items: 5, uneven: 1, previous: "#i2", container: "#l" });
  const across = await audit(list([0, 0, 0]).replace("column", "row;gap:12px").replaceAll('class="i"', 'class="i w"').replace('id="i2" style="', 'id="i2" style="margin-left:6px;'), { css: ".w{width:40px}" });
  assert.equal(across.issues[0]?.evidence.axis, "x");
  for (const gaps of [[16, 16, 16], [16, 16, 80, 16], [16, 24, 16, 24], [16, 17, 16]]) assert.deepEqual(kinds(await audit(list(gaps))), [], String(gaps));
  const prose = `<div>${[16, 16, 8, 16, 16].map((g) => `<p style="margin:0 0 ${g}px">Words</p>`).join("")}</div>`;
  assert.deepEqual(kinds(await audit(prose)), []);
  const grid = '<div style="display:grid;grid-template-columns:repeat(4,100px);justify-items:start">' + [40, 60, 40, 40].map((w) => `<div class="i" style="width:${w}px;height:20px"></div>`).join("") + "</div>";
  assert.deepEqual(kinds(await audit(grid)), []);
});

test("inside a frame of the page's own; the frame's selector leads, boxes are the page's", async () => {
  await open('<iframe id="f" style="border:0;margin:50px;width:300px;height:200px" srcdoc="<!doctype html><body style=\'margin:0;background:#fff\'><p id=x style=\'margin:0;color:#999\'>Faint</p>"></iframe>');
  await page.frameLocator("#f").locator("#x").waitFor();
  const r = await ask();
  assert.deepEqual(kinds(r), ["low-contrast #f >>> #x"]);
  assert.deepEqual([r.issues[0].rect.x, Math.round(r.issues[0].rect.y) >= 50], [50, true]);
});

test("the selection alone is audited; the page's words and addresses stay out", async () => {
  await open('<div id="one" style="width:300px"><a href="https://secret.example/x" style="color:#999">PRIVATE</a></div><p id="two" style="color:#aaa">Other</p>');
  await page.evaluate(() => {
    window.__b42.receive({ type: "state", enabled: true, draft: null, pins: [], templates: [] });
    window.__b42.receive({ type: "mode", mode: "canvas" });
  });
  await page.mouse.click(290, 12);
  const r = await ask({ op: "audit.run", key: "selection" });
  assert.equal(r.scope, "selection");
  assert.equal(r.inspected, 2);
  assert.deepEqual(kinds(r), ["low-contrast #one > a"]);
  assert.doesNotMatch(JSON.stringify(r), /PRIVATE|secret/);
  assert.equal((await ask()).issues.length, 2);
  // And as a host asks.
  const hosted = await page.evaluate(() => window.__b42.variantCommand({ op: "audit.run", key: "selection" }));
  assert.deepEqual(hosted, r);
});

test("a page of nothing but trouble: the answer is bounded and says so", async () => {
  const rows = Array.from({ length: 5000 }, (_, i) =>
    `<div class="row-${i} ${"long-class-name-".repeat(8)}${i}" style="width:60px;overflow:hidden;white-space:nowrap;color:rgb(${150 + (i % 60)},${150 + (i % 50)},170)">Words that do not fit</div>`).join("");
  await open(rows);
  const started = Date.now();
  const r = await ask();
  assert.ok(Date.now() - started < 3000);
  assert.equal(r.truncated, true);
  assert.ok(r.limits.includes("issues") && (r.limits.includes("elements") || r.limits.includes("time")), String(r.limits));
  assert.ok(r.inspected <= 4000 && r.issues.length > 1 && r.issues.length <= 24);
  assert.ok(Buffer.byteLength(JSON.stringify(r)) <= 12_000);
});
