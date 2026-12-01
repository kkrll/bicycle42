// End-to-end tests for motion mode's stage ("Only this", motion/stage.js) on
// harness/stage-page.html: on by default and kept as chosen, what can be seen (near.js, look), a
// hidden parent shown, what nothing shows said, and the element's own visibility left to animate.
// Same set-up as motion-hosted.test.mjs: the harness is the host and draws the dock.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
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
/** Where pictures of the stage go, when asked (B42_SHOTS=dir). */
const SHOTS = process.env.B42_SHOTS || "";

let server, browser, base;

before(async () => {
  assert.ok(executablePath, `no Chromium found; set CHROMIUM (tried ${CANDIDATES.join(", ")})`);
  server = await serve(0);
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath, headless: true });
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function pageFrame(page) {
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/stage-page.html"));
  await f.waitForFunction(() => document.querySelector("b42-review") && document.documentElement.hasAttribute("data-b42-review"));
  return f;
}
const frames = (f, n = 2) => f.evaluate((k) => new Promise((done) => {
  const step = () => (k-- > 0 ? requestAnimationFrame(step) : done());
  step();
}), n);
const adopted = (f) => f.evaluate(() => document.adoptedStyleSheets.map((s) => [...s.cssRules].map((r) => r.cssText).join("\n")).join("\n"));
async function view(page, fn = "true", timeout = 3000) {
  await page.waitForFunction((src) => {
    const v = window.__harness.panel.filter((m) => m.panel === "motion" && m.view).at(-1)?.view;
    return !!v && new Function("v", `return (${src})`)(v);
  }, fn, { timeout });
  return page.evaluate(() => window.__harness.panel.filter((m) => m.panel === "motion" && m.view).at(-1).view);
}
const act = (page, a) => page.evaluate((x) => window.__harness.act("motion", x), a);
/** The row of the list that says `text` (an element's row before its name's). */
const rowId = (v, text) => (v.rows.find((r) => r.text === text && r.sub) || v.rows.find((r) => r.text === text && !r.group))?.id;
/** What the layer's stage marks say: the chip, and the words in the middle. */
const marks = (f) => f.evaluate(() => {
  const r = document.querySelector("b42-review").shadowRoot, chip = r.querySelector(".m-stage"), none = r.querySelector(".m-none");
  return { chip: !!chip && !chip.hidden, none: none && !none.hidden ? none.textContent : "" };
});
/** The element's box and whether it is drawn. */
const box = (f, sel) => f.evaluate((s) => {
  const el = document.querySelector(s), r = el.getBoundingClientRect(), cs = getComputedStyle(el);
  return { x: r.left, y: r.top, w: r.width, h: r.height, cx: r.left + r.width / 2, cy: r.top + r.height / 2, vis: cs.visibility, vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight };
}, sel);
const shot = async (page, name) => SHOTS && page.screenshot({ path: `${SHOTS}/${name}.png` });

async function open() {
  const page = await browser.newPage({ viewport: { width: 1200, height: 820 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/?delay=150&page=stage`);
  const f = await pageFrame(page);
  await page.evaluate(() => window.__harness.hostDocks(["motion"]));
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "motion" }));
  const v = await view(page, "v.on && v.rows.length > 0");
  return { page, f, errors, v };
}

test("stage: on by default; it stays through a recording and comes back; switched off it stays off, kept for a reload", async () => {
  const { page, f, errors, v } = await open();
  assert.equal(v.isolate, true, "on before anything is selected");
  await act(page, { type: "row", id: rowId(v, "Buy") });
  let w = await view(page, "v.open && v.open.kind === 'transition'");
  assert.equal(w.isolate, true);
  await frames(f);
  let b = await box(f, ".btn");
  assert.ok(Math.abs(b.cx - b.vw / 2) <= 2 && Math.abs(b.cy - b.vh / 2) <= 2, JSON.stringify(b));
  assert.equal((await box(f, ".menu")).vis, "hidden", "the rest of the page is hidden");
  assert.deepEqual(await marks(f), { chip: true, none: "" });
  await shot(page, "stage-normal");
  // a press beside the element keeps it: there is nothing else to press on the stage
  await page.mouse.click(30, 790);
  await frames(f);
  assert.equal((await view(page)).open?.kind, "transition");
  // recording: the page is used as it is, and the switch keeps its choice
  await act(page, { type: "record", on: true });
  w = await view(page, "v.open && v.open.recording");
  assert.equal(w.isolate, true);
  assert.doesNotMatch(await adopted(f), /visibility: hidden !important/);
  assert.equal((await marks(f)).chip, false);
  await act(page, { type: "record", on: false });
  w = await view(page, "v.open && !v.open.recording");
  assert.equal(w.isolate, true);
  assert.match(await adopted(f), /visibility: hidden !important/);
  b = await box(f, ".btn");
  assert.ok(Math.abs(b.cx - b.vw / 2) <= 2, "back in the middle");
  // review off (Preview): down; on again, back
  await f.evaluate(() => window.__b42.receive({ type: "enabled", enabled: false }));
  await f.waitForFunction(() => !document.adoptedStyleSheets.some((s) => [...s.cssRules].some((r) => /visibility: hidden !important/.test(r.cssText))));
  await f.evaluate(() => window.__b42.receive({ type: "enabled", enabled: true }));
  await f.waitForFunction(() => document.adoptedStyleSheets.some((s) => [...s.cssRules].some((r) => /visibility: hidden !important/.test(r.cssText))));
  // off by the switch: the page in place, and so it stays after a reload
  await act(page, { type: "isolate", on: false });
  await view(page, "!v.isolate");
  assert.doesNotMatch(await adopted(f), /visibility|transform/);
  assert.equal(await f.evaluate(() => sessionStorage.getItem("b42-motion-stage")), "0");
  assert.deepEqual(errors, []);
  await page.close();
});

test("stage: what is at opacity 0 is not in view, wherever its box is", async () => {
  const { page, errors, v } = await open();
  const said = v.rows.map((r) => (r.group ? `#${r.group}` : r.text));
  const inView = said.slice(said.indexOf("#In view") + 1, said.findIndex((x, i) => i > 0 && x[0] === "#"));
  assert.ok(said[0] === "#In view", said.join(" | "));
  assert.ok(inView.includes("pulse"), said.join(" | "));
  assert.ok(!inView.includes("out") && said.includes("out"), `the faded "out" is listed, not in view: ${said.join(" | ")}`);
  assert.ok(!inView.includes("nudge") && !inView.includes("Menu item"), `display:none is not in view: ${said.join(" | ")}`);
  assert.deepEqual(errors, []);
  await page.close();
});

test("stage: a parent the page has as display:none is shown, and the dock says so; off, it is hidden again", async () => {
  const { page, f, errors, v } = await open();
  await act(page, { type: "row", id: rowId(v, "nudge") });
  const w = await view(page, "v.open && v.open.name === 'nudge' && v.msg !== ''");
  assert.match(w.msg, /a parent with display:none\): shown here/);
  await frames(f);
  const b = await box(f, ".tip");
  assert.ok(b.w > 0 && b.h > 0 && b.vis === "visible", JSON.stringify(b));
  // (it nudges 4px up and down, enlarged 4×: the middle is the middle of the whole motion)
  assert.ok(Math.abs(b.cx - b.vw / 2) <= 4 && Math.abs(b.cy - b.vh / 2) <= 10, JSON.stringify(b));
  assert.deepEqual(await marks(f), { chip: true, none: "" });
  await shot(page, "stage-rescued");
  await act(page, { type: "isolate", on: false });
  await view(page, "!v.isolate");
  assert.equal(await f.evaluate(() => getComputedStyle(document.querySelector(".wrap")).display), "none");
  assert.deepEqual(errors, []);
  await page.close();
});

test("stage: a menu that jumps in from display:none is shown at its end, and the dock says it jumps", async () => {
  const { page, f, errors, v } = await open();
  await act(page, { type: "row", id: rowId(v, "Menu item") });
  const w = await view(page, "v.open && v.open.kind === 'transition' && v.msg !== ''");
  assert.match(w.msg, /from display:none it jumps in/);
  await frames(f);
  const b = await box(f, ".menu");
  assert.ok(b.w > 0 && b.h > 0 && Math.abs(b.cx - b.vw / 2) <= 4 && Math.abs(b.cy - b.vh / 2) <= 4, JSON.stringify(b));
  assert.deepEqual(await marks(f), { chip: true, none: "" });
  assert.equal(await f.evaluate(() => document.querySelector(".menu").className), "menu", "the page's class is not left on");
  assert.deepEqual(errors, []);
  await page.close();
});

test("stage: a drawer off the view is framed with the whole of its slide in view", async () => {
  const { page, f, errors, v } = await open();
  await act(page, { type: "row", id: rowId(v, "Drawer content") });
  await view(page, "v.open && v.open.kind === 'transition'");
  await frames(f);
  const ends = [];
  for (const pos of [0, 1]) {
    await act(page, { type: "seek", p: pos });
    await frames(f);
    ends.push(await box(f, ".drawer"));
  }
  for (const b of ends) assert.ok(b.x >= -1 && b.x + b.w <= b.vw + 1 && b.w > 0, `in view at both ends: ${JSON.stringify(ends)}`);
  assert.ok(Math.abs(ends[0].x - ends[1].x) > 50, `it slides: ${JSON.stringify(ends)}`);
  assert.deepEqual(errors, []);
  await page.close();
});

test("stage: an element nothing shows says so in the middle of the view, and why", async () => {
  const { page, f, errors, v } = await open();
  await act(page, { type: "row", id: rowId(v, "Ghost") });
  await view(page, "v.open && v.open.kind === 'transition'");
  await f.waitForFunction(() => {
    const n = document.querySelector("b42-review").shadowRoot.querySelector(".m-none");
    return n && !n.hidden;
  });
  const m = await marks(f);
  assert.match(m.none, /^The element is not visible/);
  assert.match(m.none, /opacity 0/);
  await shot(page, "stage-not-visible");
  // another element that is seen: the words go
  await act(page, { type: "row", id: rowId(v, "Buy") });
  await view(page, "v.open && v.sel && /Buy/.test(v.sel)");
  await frames(f);
  assert.equal((await marks(f)).none, "");
  assert.deepEqual(errors, []);
  await page.close();
});

test("stage: the element's own visibility still animates (a paused animation reads as it would in place)", async () => {
  const { page, f, errors, v } = await open();
  const read = () => f.evaluate(() => {
    const el = document.querySelector(".vis");
    // (Hidden from half way: from visible to hidden in one step is visible all the way between,
    // as the spec has it, and hidden only at its end.)
    const a = el.animate([{ visibility: "visible", opacity: 1 }, { visibility: "hidden", opacity: 0, offset: 0.5 }, { visibility: "hidden", opacity: 0 }], { duration: 1000, fill: "forwards" });
    a.pause();
    const out = [0.25, 0.75, 1].map((p) => ((a.currentTime = 1000 * p), getComputedStyle(el).visibility));
    a.cancel();
    return out;
  });
  const inPlace = await read();
  await act(page, { type: "row", id: rowId(v, "Toggled") });
  await view(page, "v.open && v.isolate");
  await frames(f);
  assert.equal((await box(f, ".vis")).vis, "visible", "shown on the stage");
  const staged = await read();
  assert.deepEqual(staged, inPlace);
  assert.equal(staged[1], "hidden", `at 75%: ${JSON.stringify(staged)}`);
  assert.equal(staged[2], "hidden");
  assert.deepEqual(errors, []);
  await page.close();
});
