// End-to-end test for the view's `sources` (src/canvas/sources.js, CanvasView.sources): where the
// host's inspector can open the selection — its component's file, and the files of the page's CSS
// rules that match it. The harness plays the host, as in canvas-hosted.test.mjs.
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

/** The canvas test page in canvas mode, with the inspector the host's. */
async function open() {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/?delay=150&page=canvas`);
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/canvas.html"));
  await f.waitForFunction(() => document.querySelector("b42-review") && document.documentElement.hasAttribute("data-b42-review"));
  await page.evaluate(() => window.__harness.hostDocks(["canvas"]));
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "canvas" }));
  await page.waitForFunction(() => window.__harness.panel.some((m) => m.panel === "canvas" && m.view));
  return { page, f, errors };
}

const frames = (f, n = 2) => f.evaluate((k) => new Promise((done) => {
  const step = () => (k-- > 0 ? requestAnimationFrame(step) : done());
  step();
}), n);
const clickAt = async (page, f, sel, dx, dy) => {
  const b = await f.locator(sel).first().boundingBox();
  await page.mouse.click(b.x + (dx ?? b.width / 2), b.y + (dy ?? b.height / 2));
  await frames(f);
};
const view = (page) => page.evaluate(() => window.__harness.panel.filter((m) => m.panel === "canvas" && m.view).at(-1).view);
const until = (page, fn) => page.waitForFunction(`(() => { const v = window.__harness.panel.filter((m) => m.panel === "canvas" && m.view).at(-1)?.view; return !!v && (${fn})(v); })()`);

// A dev server's stylesheet: the file it says it is, with the rules on known lines.
const DEV = [
  "/* a comment",
  "   over two lines */",
  ".card { border-style: solid; }",
  "",
  "@media (min-width: 100px) {",
  "  .card h3 { font-style: italic; }",
  "}",
  "#plans article.card {",
  "  color: #1c1c1e;",
  "  p { text-transform: none; }",
  "}",
].join("\n");
const SECOND = "#plans article:nth-of-type(2)";

test("hosted: the view says where the selection is written — its component, then the rules that match it", async () => {
  const { page, f, errors } = await open();

  // A page that says nothing about itself: the harness's own <style> has no file, and neither
  // have the overlay's own stylesheets, so there is nothing to open.
  await clickAt(page, f, SECOND, 100, 80);
  await until(page, "(v) => v.sel");
  assert.deepEqual((await view(page)).sources, [], "a <style> no one signed is no file");

  await f.evaluate((css) => {
    const s = document.createElement("style");
    s.setAttribute("data-vite-dev-id", "/home/k/app/src/cards.css?t=1731000000000");
    s.textContent = css;
    document.head.appendChild(s);
    const l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = "/test/sources.css";
    document.head.appendChild(l);
  }, DEV);
  await f.waitForFunction(() => [...document.styleSheets].some((s) => s.href?.endsWith("/test/sources.css") && s.cssRules.length));
  // What the page's framework says about the element (React's fibers, read by component.js): the
  // card is a component, its heading an element of that component's, as React has it.
  await f.evaluate((sel) => {
    const card = {
      type: function Card() {},
      _debugSource: { fileName: "/home/k/app/src/Card.tsx", lineNumber: 42, columnNumber: 7 },
      return: null,
    };
    document.querySelector(sel).__reactFiber$b42test = card;
    document.querySelector(`${sel} h3`).__reactFiber$b42test = { type: "h3", return: card };
  }, SECOND);
  // The selection again, so the files are looked for with all of that in the page.
  await clickAt(page, f, "#title", 10, 10);
  await until(page, "(v) => v.sel && v.sel.tag.startsWith('h1')");
  await clickAt(page, f, SECOND, 100, 80);
  await until(page, "(v) => v.sources.length > 1");

  const v = await view(page);
  assert.equal(v.sel.label, "Card", "the header says what the framework calls it");
  assert.deepEqual(v.sources[0], { label: "Card", file: "/home/k/app/src/Card.tsx", line: 42, column: 7 },
    "the component's own file first, with the line and column React kept");
  const dev = v.sources.filter((s) => s.file === "/home/k/app/src/cards.css");
  assert.deepEqual(dev, [
    { label: "#plans article.card", file: "/home/k/app/src/cards.css", line: 8, column: 1 },
    { label: ".card", file: "/home/k/app/src/cards.css", line: 3, column: 1 },
  ], "every rule of the dev server's stylesheet that matches, on its own line");
  // The <link>'s rules have no line (its text is not here, and nothing is fetched for a hint):
  // one entry for the file, under the selector with the last word on the element.
  assert.deepEqual(v.sources.filter((s) => s.file === "test/sources.css"),
    [{ label: "#plans article", file: "test/sources.css" }]);
  // A sheet the <link>'s stylesheet @imports is not one of the document's: its rules are the
  // file its own URL names.
  assert.deepEqual(v.sources.filter((s) => s.file === "test/sources-imported.css"),
    [{ label: "#plans article", file: "test/sources-imported.css" }], "an @import's rules are in the file it names");
  assert.ok(!v.sources.some((s) => s.label === ".card h3"), "a rule of another element is not the selection's");

  // The h3 inside it: the rule in the media query, by its own line, and the <link>'s other rule.
  await clickAt(page, f, `${SECOND} h3`);
  await until(page, "(v) => v.sel && v.sel.tag.startsWith('h3')");
  const h = await view(page);
  assert.deepEqual(h.sources.filter((s) => s.file === "/home/k/app/src/cards.css"),
    [{ label: ".card h3", file: "/home/k/app/src/cards.css", line: 6, column: 3 }],
    "a rule inside a media query is where the block has it, not where the query starts");
  assert.deepEqual(h.sources.filter((s) => s.file === "test/sources.css"),
    [{ label: ".card h3", file: "test/sources.css" }]);
  assert.deepEqual(h.sources[0], { label: "Card", file: "/home/k/app/src/Card.tsx", line: 42, column: 7 },
    "an element of a component is that component's file (React's fibers, up to the one that has a source)");

  // Nothing selected: nothing to open.
  await act(page, { type: "escape" });
  await until(page, "(v) => !v.sel");
  assert.deepEqual((await view(page)).sources, []);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a theme or state put on an ancestor looks for the selection's rules again", async () => {
  const { page, f, errors } = await open();
  await f.evaluate(() => {
    const s = document.createElement("style");
    s.setAttribute("data-vite-dev-id", "/home/k/app/src/theme.css");
    s.textContent = [
      ".cta { font-style: normal; }",
      ".dark .cta { font-style: italic; }",
      '[data-theme="night"] .cta { font-weight: 700; }',
      '[data-state="open"] .cta { font-weight: 600; }',
    ].join("\n");
    document.head.appendChild(s);
    document.getElementById("cta").classList.add("cta");
  });
  await clickAt(page, f, "#cta");
  await until(page, "(v) => v.sources.length");
  const labels = async () => (await view(page)).sources.map((s) => s.label);
  assert.deepEqual(await labels(), [".cta"]);

  // An attribute alone: nothing else of the page changes, and the selection stays.
  await f.evaluate(() => document.documentElement.classList.add("dark"));
  await until(page, "(v) => v.sources.length === 2");
  assert.deepEqual(await labels(), [".dark .cta", ".cta"]);
  await f.evaluate(() => document.documentElement.classList.remove("dark"));
  await until(page, "(v) => v.sources.length === 1");
  assert.deepEqual(await labels(), [".cta"]);

  await f.evaluate(() => document.body.setAttribute("data-theme", "night"));
  await until(page, "(v) => v.sources.length === 2");
  assert.deepEqual(await labels(), ['[data-theme="night"] .cta', ".cta"]);
  await f.evaluate(() => document.querySelector("header").setAttribute("data-state", "open"));
  await until(page, "(v) => v.sources.length === 3");
  assert.deepEqual(await labels(), ['[data-state="open"] .cta', '[data-theme="night"] .cta', ".cta"]);
  assert.deepEqual(errors, []);
  await page.close();
});

const act = (page, a) => page.evaluate((x) => window.__harness.act("canvas", x), a);
