// End-to-end tests for the structural edits of canvas mode (src/canvas/copies.js): a group of
// siblings in a new div, an element moved into another, an empty div put in. Each shows as a copy
// the batch owns (the page's own nodes are hidden, never moved), and goes with undo, Delete, a
// reset and a reload with the draft. The keys that make them are the host's: here the module is
// put on the page with the overlay (scripts/build.mjs's `also`) and called. Run: bun run test
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { serve } from "../scripts/serve.mjs";
import { build } from "../scripts/build.mjs";

const CANDIDATES = [
  process.env.CHROMIUM,
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean);
const executablePath = CANDIDATES.find((p) => existsSync(p));

let server, browser, base, code;

before(async () => {
  assert.ok(executablePath, `no Chromium found; set CHROMIUM (tried ${CANDIDATES.join(", ")})`);
  server = await serve(0);
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ executablePath, headless: true });
  code = build(`import * as S from "./canvas/copies.js";
import { undo, redo, draft, restoreEdits, reset } from "./canvas/batch.js";
import { editRows } from "./canvas/edits.js";
import { C } from "./canvas/state.js";
import { applyAll } from "./canvas/apply.js";
window.__s = { ...S, undo, redo, draft, restoreEdits, reset, editRows, applyAll, C };`);
});

after(async () => {
  await browser?.close();
  server?.close();
});

const frames = (f, n = 2) => f.evaluate((k) => new Promise((done) => {
  const step = () => (k-- > 0 ? requestAnimationFrame(step) : done());
  step();
}), n);

async function open() {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/overlay.js", (route) => route.fulfill({ contentType: "text/javascript", body: code }));
  await page.goto(`${base}/?delay=150&page=canvas`);
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__s);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/canvas.html"));
  await f.waitForFunction(() => document.querySelector("b42-review") && document.documentElement.hasAttribute("data-b42-review"));
  await page.evaluate(() => window.__harness.hostDocks(["canvas"]));
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "canvas" }));
  await page.waitForFunction(() => window.__harness.mode === "canvas" && !!window.__harness.view("canvas"));
  return { page, f, errors };
}

/** What #plans shows: each child that is displayed, "div>(a b)" for a div and what it shows. */
const shown = (f, sel = "#plans") =>
  f.evaluate((s) => {
    const vis = (el) => getComputedStyle(el).display !== "none";
    const say = (el) => {
      const kids = [...el.children].filter(vis);
      const name = el.localName === "article" ? el.querySelector("h3").textContent : el.localName;
      return el.localName === "div" ? `div(${kids.map(say).join(" ")})` : name;
    };
    return [...document.querySelector(s).children].filter(vis).map(say).join(" ");
  }, sel);
const pageState = (f) =>
  f.evaluate(() => ({
    html: document.documentElement.outerHTML,
    rules: document.adoptedStyleSheets.flatMap((s) => [...s.cssRules].map((r) => r.cssText)).filter((t) => !/cursor:|^html\[data-b42-review\] \{ padding-bottom/.test(t)),
  }));

test("group: siblings side by side go in one new div, the page's own hidden; undo, redo, Delete", async () => {
  const { f, errors } = await open();
  const start = await pageState(f);
  assert.equal(await shown(f), "Free Pro Scale");
  // in any order, put in page order; the div is selected
  const sel = await f.evaluate(() => {
    const a = document.querySelectorAll("#plans article");
    const div = window.__s.groupSelection([a[2], a[1]]);
    return !!div && window.__s.C.sel === div;
  });
  await frames(f);
  assert.ok(sel);
  assert.equal(await shown(f), "Free div(Pro Scale)");
  assert.equal(await f.evaluate(() => document.querySelectorAll("#plans > article").length), 3); // (not moved)
  assert.deepEqual(await f.evaluate(() => window.__s.editRows(false).map((r) => r.kind)), ["duplicate"]);
  // not side by side, or not siblings: refused
  assert.equal(await f.evaluate(() => {
    window.__s.reset();
    const a = document.querySelectorAll("#plans article");
    return window.__s.groupSelection([a[0], a[2]]) === null && window.__s.groupSelection([a[0], document.querySelector("#grid .tile")]) === null;
  }), true);
  await f.evaluate(() => window.__s.undo()); // (the reset)
  await frames(f);
  assert.equal(await shown(f), "Free div(Pro Scale)");
  await f.evaluate(() => window.__s.undo());
  await frames(f);
  assert.equal(await shown(f), "Free Pro Scale");
  await f.evaluate(() => window.__s.redo());
  await frames(f);
  assert.equal(await shown(f), "Free div(Pro Scale)");
  // Delete on the div: the elements are back where they were, as they were
  await f.evaluate(() => window.__s.dropCopy(window.__s.C.draft.B.ops[0].copy));
  await frames(f);
  assert.equal(await shown(f), "Free Pro Scale");
  assert.deepEqual(await pageState(f), start);
  assert.deepEqual(errors, []);
  await f.page().close();
});

test("group: style edits on an element show on its copy in the div, and the page re-rendering keeps the div", async () => {
  const { f, errors } = await open();
  await f.evaluate(() => {
    const a = document.querySelectorAll("#plans article");
    window.__s.C.draft.B.els = {}; // (nothing else)
    window.__s.groupSelection([a[0], a[1]]);
  });
  await frames(f);
  const rs = await f.evaluate(() => window.__s.C.draft.B.ops[0].group[1].rs);
  await f.evaluate((r) => {
    const B = window.__s.C.draft.B;
    B.els[r] = { ...B.ops[0].group[1], css: "border-top-color: rgb(0, 128, 0);" };
    window.__s.C.found.set(r, document.querySelector(r));
  }, rs);
  await f.evaluate(() => window.__s.applyAll());
  await frames(f, 3);
  const copy = await f.evaluate(() => window.__s.C.draft.B.ops[0].copy);
  assert.equal(await f.evaluate((c) => getComputedStyle(document.querySelector(`${c} > [data-b42w="1"]`)).borderTopColor, copy), "rgb(0, 128, 0)");
  // the framework builds the cards anew: the div comes back after them, hiding them again
  await f.evaluate(() => window.rerender());
  await frames(f, 4);
  assert.equal(await shown(f), "div(Free Pro) Scale");
  assert.deepEqual(errors, []);
  await f.page().close();
});

test("move: an element's copy goes last in another, the element hidden; Delete puts it back; the draft brings it back after a reload", async () => {
  const { page, f, errors } = await open();
  const start = await pageState(f);
  assert.equal(await f.evaluate(() => {
    const a = document.querySelector("#plans article");
    return window.__s.moveInto(a, a.querySelector("h3")) === null && window.__s.moveInto(a, a) === null;
  }), true);
  await f.evaluate(() => window.__s.moveInto(document.querySelector("#plans article"), document.querySelector("#grid")));
  await frames(f);
  assert.equal(await shown(f), "Pro Scale");
  assert.equal(await f.evaluate(() => {
    const last = document.querySelector("#grid").lastElementChild;
    return last.localName === "article" && last.querySelector("h3").textContent === "Free" && window.__s.C.sel === last;
  }), true);
  assert.match(await f.evaluate(() => window.__s.editRows(true)[0].text), /^moved into/);
  // the draft, as the host keeps it, and a reload
  const d = await f.evaluate(() => JSON.parse(JSON.stringify(window.__s.draft())));
  assert.ok(d.paths[d.edits.ops[0].rs], "the moved element's path (where it went has an id: no path)");
  assert.equal(d.edits.ops[0].into.rs, "#grid");
  await f.evaluate(() => window.__s.dropCopy(window.__s.C.draft.B.ops[0].copy));
  await frames(f);
  assert.equal(await shown(f), "Free Pro Scale");
  assert.deepEqual(await pageState(f), start);
  await page.close();
  const p2 = await open();
  await p2.f.evaluate((x) => window.__s.restoreEdits(x), d);
  await frames(p2.f, 3);
  assert.equal(await shown(p2.f), "Pro Scale");
  assert.equal(await p2.f.evaluate(() => document.querySelector("#grid").lastElementChild.querySelector("h3")?.textContent), "Free");
  assert.deepEqual(errors, []);
  await p2.page.close();
});

test("insert: an empty div last in an element, shown and selected; undo takes it out", async () => {
  const { f, errors } = await open();
  const start = await pageState(f);
  const ok = await f.evaluate(() => {
    const div = window.__s.insertDiv(document.querySelector("#stack"));
    return !!div && div.localName === "div" && !div.firstChild && window.__s.C.sel === div && div.parentElement.lastElementChild === div;
  });
  assert.ok(ok);
  await frames(f);
  // (empty, it still takes room, so it can be seen and picked)
  assert.ok(await f.evaluate(() => document.querySelector("#stack > div").getBoundingClientRect().height >= 40));
  assert.match(await f.evaluate(() => window.__s.editRows(false)[0].kind), /duplicate/);
  await f.evaluate(() => window.__s.undo());
  await frames(f);
  assert.equal(await f.evaluate(() => document.querySelector("#stack > div")), null);
  assert.deepEqual(await pageState(f), start);
  assert.deepEqual(errors, []);
  await f.page().close();
});
