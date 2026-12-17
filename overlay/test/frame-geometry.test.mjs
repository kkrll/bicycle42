// Focused regressions for frame viewport caching in render.js/frames.js: many pins in a nested
// frame share one frame measure per read pass, and frame scroll/resize/move invalidates cached
// pin positions without waiting for the periodic measurement tick. Run: bun run test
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
  code = build(`import { render } from "./render.js";
window.__geom = { render };`);
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function open() {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/overlay.js", (route) => route.fulfill({ contentType: "text/javascript", body: code }));
  await page.goto(`${base}/?delay=60000`);
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/page.html"));
  await f.waitForFunction(() => document.querySelector("b42-review") && document.documentElement.hasAttribute("data-b42-review") && window.__geom);
  return { page, f, errors };
}

/** Two nested srcdoc frames with 25 absolutely-positioned targets in the innermost one. */
async function nested(f) {
  await f.evaluate(async () => {
    const outer = document.createElement("iframe");
    outer.id = "story";
    outer.style.cssText = "position:fixed;left:100px;top:80px;width:420px;height:300px;border:3px solid #000;padding:6px;box-sizing:border-box;z-index:50";
    outer.srcdoc = '<!doctype html><body style="margin:0"><iframe id="email" style="position:absolute;left:25px;top:35px;width:300px;height:180px;border:2px solid #000;padding:4px;box-sizing:border-box" srcdoc="<!doctype html><body></body>"></iframe></body>';
    document.body.append(outer);
    const wait = async (get) => {
      for (let i = 0; i < 200; i++) {
        const v = get();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("nested frame did not load");
    };
    const inner = await wait(() => outer.contentDocument?.readyState === "complete" && outer.contentDocument.getElementById("email"));
    const doc = await wait(() => {
      const d = inner.contentDocument;
      return d && d.URL === "about:srcdoc" && d.readyState === "complete" && d.body && d;
    });
    doc.body.style.cssText = "margin:0;position:relative;width:100%;height:700px";
    for (let i = 0; i < 25; i++) {
      const el = doc.createElement("div");
      el.id = `t${i}`;
      el.style.cssText = `position:absolute;left:${i === 0 ? "50%" : `${30 + i * 5}px`};top:${100 + i * 10}px;width:24px;height:12px`;
      doc.body.append(el);
    }
  });
}

test("25 pins in nested frames measure each frame viewport once per read pass", async () => {
  const { page, f, errors } = await open();
  await nested(f);
  const result = await f.evaluate(() => {
    const outer = document.getElementById("story");
    const inner = outer.contentDocument.getElementById("email");
    const doc = inner.contentDocument;
    const pins = Array.from({ length: 25 }, (_, i) => ({ id: `p${i}`, n: i + 1, status: "done", selector: `#story >>> #email >>> #t${i}` }));
    window.__b42.receive({ type: "pins", pins });
    const counts = { outer: 0, inner: 0, targets: 0 };
    const targets = Array.from({ length: 25 }, (_, i) => {
      const el = doc.getElementById(`t${i}`);
      return [el, el.getBoundingClientRect];
    });
    const origOuter = outer.getBoundingClientRect, origInner = inner.getBoundingClientRect;
    outer.getBoundingClientRect = function () { counts.outer++; return origOuter.call(this); };
    inner.getBoundingClientRect = function () { counts.inner++; return origInner.call(this); };
    for (const [el, orig] of targets) el.getBoundingClientRect = function () { counts.targets++; return orig.call(this); };
    try {
      window.__geom.render();
      window.__geom.render(); // unchanged pins reuse their target measurements
    } finally {
      delete outer.getBoundingClientRect;
      delete inner.getBoundingClientRect;
      for (const [el] of targets) delete el.getBoundingClientRect;
    }
    return { counts, drawn: document.querySelector("b42-review").shadowRoot.querySelectorAll(".pin").length };
  });
  assert.deepEqual(result.counts, { outer: 2, inner: 2, targets: 25 });
  assert.equal(result.drawn, 25);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a nested frame scroll, resize and move realign a pin immediately", async () => {
  const { page, f, errors } = await open();
  await nested(f);
  const result = await f.evaluate(() => {
    const outer = document.getElementById("story");
    const inner = outer.contentDocument.getElementById("email");
    window.__b42.receive({ type: "pins", pins: [{ id: "p0", n: 1, status: "done", selector: "#story >>> #email >>> #t0" }] });
    const at = () => {
      const el = document.querySelector("b42-review").shadowRoot.querySelector(".pin");
      const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(el?.style.transform || "");
      return m ? [Number(m[1]), Number(m[2])] : null;
    };
    window.__geom.render();
    const base = at();
    inner.contentWindow.scrollTo(0, 40);
    window.__geom.render();
    const scrolled = at();
    inner.style.width = "220px";
    window.__geom.render();
    const resized = at();
    outer.style.left = "130px";
    window.__geom.render();
    const moved = at();
    return { base, scrolled, resized, moved };
  });
  const near = (a, b, msg) => assert.ok(Math.abs(a - b) <= 1, `${msg}: ${a} vs ${b}`);
  assert.ok(result.base && result.scrolled && result.resized && result.moved);
  near(result.scrolled[0], result.base[0], "scroll keeps x");
  near(result.scrolled[1], result.base[1] - 40, "scroll moves the pin up by 40");
  near(result.resized[0], result.scrolled[0] - 40, "narrowing the frame moves a 50% target left by 40");
  near(result.resized[1], result.scrolled[1], "resize keeps y");
  near(result.moved[0], result.resized[0] + 30, "moving the outer frame moves the pin right by 30");
  near(result.moved[1], result.resized[1], "move keeps y");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a scroll of the top document leaves a pin in a fixed frame where it is, and moves one in a frame that scrolls with the page", async () => {
  const { page, f, errors } = await open();
  await nested(f);
  const result = await f.evaluate(() => {
    const spacer = document.createElement("div");
    spacer.style.height = "3000px";
    document.body.append(spacer);
    const outer = document.getElementById("story");
    window.__b42.receive({ type: "pins", pins: [{ id: "p0", n: 1, status: "done", selector: "#story >>> #email >>> #t0" }] });
    const at = () => {
      const el = document.querySelector("b42-review").shadowRoot.querySelector(".pin");
      const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(el?.style.transform || "");
      return m ? [Number(m[1]), Number(m[2])] : null;
    };
    window.scrollTo(0, 0);
    window.__geom.render();
    const fixedBase = at();
    window.scrollTo(0, 200);
    window.__geom.render();
    const fixedScrolled = at();
    window.scrollTo(0, 0);
    outer.style.position = "absolute";
    window.__geom.render();
    const absBase = at();
    window.scrollTo(0, 150);
    window.__geom.render();
    const absScrolled = at();
    return { fixedBase, fixedScrolled, absBase, absScrolled };
  });
  const near = (a, b, msg) => assert.ok(Math.abs(a - b) <= 1, `${msg}: ${a} vs ${b}`);
  assert.ok(result.fixedBase && result.fixedScrolled && result.absBase && result.absScrolled, JSON.stringify(result));
  near(result.fixedScrolled[1], result.fixedBase[1], "a fixed frame's pin stays");
  near(result.absScrolled[1], result.absBase[1] - 150, "a scrolling frame's pin moves up with the page");
  assert.deepEqual(errors, []);
  await page.close();
});
