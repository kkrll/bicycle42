// Compare (src/variant-compare.js): a /variants group's options side by side, used as the page.
// CHROMIUM=/path/to/chrome overrides the browser. Run: node --test test/variant-compare.test.mjs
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

/** A page with one group of four, each `css`. A press on an option's button counts, and opens a
 *  menu put at the end of the body, as a component library's portal does. */
async function open(css, enabled = true) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.goto(`${base}/?delay=150`, { timeout: 30000 });
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/page.html"));
  await f.waitForFunction(() => document.documentElement.hasAttribute("data-b42-review"));
  await f.evaluate(([css, enabled]) => {
    document.body.replaceChildren();
    window.__b42.receive({ type: "state", enabled, draft: null, pins: [], templates: [] });
    const w = document.createElement("div");
    w.id = "w";
    w.setAttribute("data-b42-variants", "cards");
    w.innerHTML = [0, 1, 2, 3].map((k) => `<div class="o" id="o${k}" data-b42-variant="${k}" data-b42-label="look ${k}" style="${css};height:150px;background:#ddd"><button>Press ${k}</button><input></div>`).join("");
    document.body.append(w, Object.assign(document.createElement("p"), { id: "after", textContent: "After" }));
    window.presses = [];
    w.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      window.presses.push(b.textContent);
      const r = b.getBoundingClientRect();
      const m = Object.assign(document.createElement("div"), { id: "menu", innerHTML: "<button>Item</button>" });
      m.style.cssText = `position:fixed;left:${r.left}px;top:${r.bottom}px;width:200px;height:400px;background:#fff;z-index:50`;
      m.addEventListener("click", () => (window.presses.push("Item"), m.remove()));
      document.body.append(m);
    });
  }, [css, enabled]);
  await f.waitForFunction(() => [...document.querySelectorAll(".o")].filter((o) => o.offsetParent).length === 1);
  return { page, f };
}
const command = (f, c) => f.evaluate((c) => window.__b42.variantCommand(c), c);
async function compare(f) {
  await command(f, { op: "compare", value: true });
  await f.locator("b42-review >> .cp-tag").first().waitFor();
}
const rects = (f) => f.evaluate(() => [...document.querySelectorAll(".o")].map((o) => {
  const r = o.getBoundingClientRect();
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
}));
const snapshot = (f) => f.evaluate(() => ({ html: document.getElementById("w").outerHTML, after: document.getElementById("after").getBoundingClientRect().y, scroll: scrollY, cursor: getComputedStyle(document.body).cursor }));

test("what fits stands side by side at its own width, what is wide goes one under another, and Done puts the page back", async () => {
  for (const [css, width, rows] of [["width:300px;margin:0 auto", 300, 2], ["max-width:500px", 500, 4], ["padding:10px", 0, 4], ["display:inline-block;width:90px", 90, 1], ["position:absolute;left:50%;transform:translateX(-50%);width:200px", 200, 2]]) {
    const { page, f } = await open(css);
    const was = await snapshot(f);
    const alone = (await rects(f))[0].w;
    await compare(f);
    const now = await rects(f);
    const frames = await f.locator("b42-review >> .cp-ring").evaluateAll(els => els.map(el => {
      const r = el.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height), active: el.classList.contains("chosen") };
    }));
    assert.equal(frames.length, 4);
    assert.equal(frames.filter(r => r.active).length, 1);
    assert.ok(frames.every((r, i) => r.w >= now[i].w + 16 && r.h >= now[i].h + 16), "frames sit outside live content");
    assert.deepEqual(now.map((r) => r.w), Array(4).fill(alone), css);
    if (width) assert.equal(alone, width);
    assert.equal(new Set(now.map((r) => r.y)).size, rows, `${css}: rows`);
    for (const [i, a] of now.entries()) for (const b of now.slice(i + 1))
      assert.ok(a.x + a.w + 40 <= b.x || b.x + b.w + 40 <= a.x || a.y + a.h + 80 <= b.y || b.y + b.h + 80 <= a.y, `${css}: two options overlap`);
    await f.locator("b42-review >> .cp-done").click();
    await f.waitForFunction(() => !document.documentElement.hasAttribute("data-b42-comparing"));
    assert.deepEqual(await snapshot(f), was, `${css}: as it was`);
    await page.close();
  }
});

test("the page is used as it is in every mode: presses, typing, Esc and a menu over the labels", async () => {
  const { page, f } = await open("width:300px");
  for (const mode of ["notes", "canvas", "motion"]) {
    await f.evaluate((mode) => (window.__b42.receive({ type: "mode", mode }), window.presses = [], window.keys = []), mode);
    await compare(f);
    await f.locator("#o1 input").click();
    await page.keyboard.type("hi");
    assert.equal(await f.locator("#o1 input").inputValue(), "hi", mode);
    assert.equal(await f.evaluate(() => getComputedStyle(document.querySelector("#o1 input")).cursor), "text", mode);
    // The menu opened from the first option lies over the label of the one under it.
    const tag = f.locator("b42-review >> .cp-tag").nth(2);
    assert.equal(await tag.isVisible(), true);
    await f.locator("#o0 button").click();
    await f.waitForFunction(() => getComputedStyle(document.querySelector("b42-review").shadowRoot.querySelectorAll(".cp-tag")[2]).visibility === "hidden");
    await f.locator("#menu button").click();
    assert.deepEqual(await f.evaluate(() => window.presses), ["Press 0", "Item"], mode);
    await f.waitForFunction(() => getComputedStyle(document.querySelector("b42-review").shadowRoot.querySelectorAll(".cp-tag")[2]).visibility === "visible");
    await page.keyboard.press("Escape");
    assert.equal(await f.evaluate(() => document.documentElement.hasAttribute("data-b42-comparing")), true, "Esc on the page is the page's");
    assert.equal(await f.evaluate(() => document.querySelector("b42-review").shadowRoot.querySelector("textarea").checkVisibility()), false, "no note was begun");
    await f.locator("b42-review >> .cp-pick").first().focus();
    await page.keyboard.press("Escape");
    await f.waitForFunction(() => !document.documentElement.hasAttribute("data-b42-comparing"));
    await f.evaluate(() => (document.querySelector("#o1 input").value = ""));
  }
  await f.evaluate(() => (window.presses = []));
  await f.locator("#o0 button").click({ force: true });
  assert.deepEqual(await f.evaluate(() => window.presses), [], "after it, a press is the layer's again");
  await page.close();
});

test("labels choose, star and discard; favourites alone; undo brings one back", async () => {
  const { page, f } = await open("width:300px");
  await compare(f);
  const tag = (k) => f.locator("b42-review >> .cp-tag").filter({ hasText: `look ${k}` });
  const on = () => f.evaluate(() => [...document.querySelectorAll(".o")].filter((o) => o.checkVisibility()).map((o) => o.id).join());
  const chosen = async () => (await command(f, { op: "list" })).find((o) => o.selected).key;
  await tag(2).locator(".cp-pick").click();
  assert.equal(await chosen(), "2");
  await tag(1).locator(".cp-star").click();
  await tag(3).locator(".cp-star").click();
  await f.locator("b42-review >> .cp-only").click();
  await f.waitForFunction(() => !document.getElementById("o0").checkVisibility());
  assert.equal(await on(), "o1,o3");
  assert.equal(await chosen(), "1", "the chosen one is one that shows");
  await tag(3).locator(".cp-drop").click();
  await f.waitForFunction(() => !document.getElementById("o3").checkVisibility());
  await f.locator("b42-review >> .cp-only").click();
  await f.waitForFunction(() => document.getElementById("o0").checkVisibility());
  assert.equal(await on(), "o0,o1,o2");
  assert.equal(await f.locator("b42-review >> .cp-undo").isVisible(), false);
  await f.locator("#o1 input").click();
  await page.keyboard.type("abc");
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await f.locator("#o1 input").inputValue(), "");
  assert.equal(await on(), "o0,o1,o2", "typing has its own undo");
  await tag(1).locator(".cp-pick").focus();
  await page.keyboard.press("ControlOrMeta+z");
  await f.waitForFunction(() => document.getElementById("o3").checkVisibility());
  await f.locator("b42-review >> .cp-done").click();
  await f.waitForFunction(() => !document.getElementById("o0").checkVisibility());
  assert.equal(await on(), "o1", "the chosen one, to keep");
  await page.close();
});

test("typing goes on through a resize, and with review off the labels follow a scroll", async () => {
  const { page, f } = await open("width:auto", false);
  await compare(f);
  await f.locator("#o1 input").click();
  await page.keyboard.type("a");
  const wide = (await rects(f))[1].w;
  await page.setViewportSize({ width: 800, height: 700 });
  await f.waitForFunction((wide) => document.getElementById("o1").offsetWidth < wide, wide);
  await page.keyboard.type("b");
  assert.equal(await f.locator("#o1 input").inputValue(), "ab");
  await f.evaluate(() => scrollTo(0, 120));
  await f.waitForFunction(() => {
    const t = document.querySelector("b42-review").shadowRoot.querySelectorAll(".cp-tag")[2].getBoundingClientRect();
    return Math.abs(document.getElementById("o2").getBoundingClientRect().top - 48 - t.top) <= 1;
  });
  await page.close();
});

test("each option is as wide as it is alone, also where the others or a float of the page's would change that", async () => {
  // [the wrapper's css, what is around it, each option's css]
  const cases = [
    ["", "", ["", "padding:10px", "max-width:400px", "width:50%"]],
    ["width:fit-content", "", ["", "width:300px", "padding:0 30px", "width:90px;padding:0 5%"]],
    ["", '<i style="float:left;width:200px;height:320px"></i>', ["display:flex", "display:flex", "display:flex", "display:flex"]],
    ["display:flex", "", ["", "flex:1", "width:80%", "width:2000px"]],
  ];
  for (const [css, before, options] of cases) {
    const { page, f } = await open("");
    await f.evaluate(([css, before, options]) => {
      const w = document.getElementById("w");
      w.style.cssText = css;
      w.insertAdjacentHTML("beforebegin", before);
      options.forEach((o, i) => (w.children[i].style.cssText = `${o};height:150px`));
    }, [css, before, options]);
    const alone = [];
    for (const k of options.keys()) {
      await command(f, { op: "show", key: String(k) });
      alone.push((await rects(f))[k].w);
    }
    await compare(f);
    assert.deepEqual((await rects(f)).map((r) => r.w), alone, `${css} ${before}`);
    await page.close();
  }
});

test("on a quiet page nothing is asked about the labels; a class alone that puts something over one hides it", async () => {
  for (const enabled of [true, false]) {
    const { page, f } = await open("width:300px", enabled);
    await f.evaluate(() => {
      document.head.append(Object.assign(document.createElement("style"), { textContent: "#over{display:none;position:fixed;inset:0;z-index:9} #over.open{display:block}" }));
      document.body.append(Object.assign(document.createElement("div"), { id: "over" }));
    });
    await compare(f);
    await f.evaluate(() => {
      window.asked = 0;
      const was = document.elementsFromPoint;
      document.elementsFromPoint = function (...at) { return window.asked++, was.apply(this, at); };
    });
    await page.waitForTimeout(1200);
    const asked = await f.evaluate(() => window.asked);
    await page.waitForTimeout(700);
    assert.equal(await f.evaluate(() => window.asked), asked, "quiet");
    const first = (visibility) => f.waitForFunction((v) => getComputedStyle(document.querySelector("b42-review").shadowRoot.querySelector(".cp-tag")).visibility === v, visibility);
    await f.evaluate(() => (document.getElementById("over").className = "open"));
    await first("hidden");
    await f.evaluate(() => (document.getElementById("over").className = ""));
    await first("visible");
    await page.close();
  }
});
