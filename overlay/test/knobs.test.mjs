// The knobs panel (src/knobs.js) and "/" after a note's words, in the harness.
// CHROMIUM=/path/to/chrome overrides the browser. Run: node --test test/knobs.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { serve } from "../scripts/serve.mjs";
import { notePrompt, TEMPLATES } from "../prompt.js";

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

const SPEC = "blur: 0..80px; count: 1..8 step 1; blend: normal | screen | overlay; tint: color; glow: toggle";
const START = "--knob-blur: 24px; --knob-count: 3; --knob-blend: screen; --knob-tint: #ff2700; --knob-glow: 1";

/** The harness with the note templates a real host sends, and a page whose script counts the events. */
async function open() {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(`${base}/?delay=150`);
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/page.html"));
  await f.waitForFunction(() => document.documentElement.hasAttribute("data-b42-review"));
  const templates = TEMPLATES.map(({ name, hint }) => ({ name, hint }));
  await page.evaluate((templates) => document.getElementById("page").contentWindow.__b42.receive({ type: "state", enabled: true, draft: null, pins: [], templates }), templates);
  await f.evaluate(() => {
    const el = document.createElement("section");
    el.id = "mesh";
    el.style.cssText = "height: 120px; filter: blur(var(--knob-blur, 0px))";
    document.body.prepend(el);
    window.__told = [];
    el.addEventListener("b42:knobs", () => window.__told.push(getComputedStyle(el).getPropertyValue("--knob-count").trim()));
  });
  return { page, f };
}
const knob = (f, name) => f.evaluate((name) => getComputedStyle(document.getElementById("mesh")).getPropertyValue(`--knob-${name}`).trim(), name);
const ui = (f, fn, arg) => f.evaluate(([src, arg]) => new Function("r", "arg", `return (${src})(r, arg)`)(document.querySelector("b42-review").shadowRoot, arg), [String(fn), arg]);
const row = (f, i) => f.locator("b42-review >> .knrow").nth(i);
async function drag(page, f, i, dx) {
  const b = await row(f, i).boundingBox();
  await page.mouse.move(b.x + 40, b.y + 10);
  await page.mouse.down();
  await page.mouse.move(b.x + 40 + dx / 2, b.y + 10);
  await page.mouse.move(b.x + 40 + dx, b.y + 10);
  await page.mouse.up();
}

test("attributes written on an element that is there make a panel; a drag is the element's property at once, and its script is told", async () => {
  const { page, f } = await open();
  assert.equal(await f.locator("b42-review >> .knpanel").count(), 0);
  // As a framework patches an element in place: no element comes or goes.
  await f.evaluate(([spec, start]) => {
    const el = document.getElementById("mesh");
    el.style.cssText += ";" + start;
    el.setAttribute("data-b42-knob-spec", spec);
    el.setAttribute("data-b42-knobs", "hero-mesh");
  }, [SPEC, START]);
  await f.locator("b42-review >> .knpanel").waitFor();
  assert.equal(await f.locator("b42-review >> .knrow").count(), 5);
  assert.equal(await ui(f, (r) => r.querySelector(".knname").textContent), "hero-mesh");
  assert.equal(await ui(f, (r) => r.querySelector(".knreset").disabled), true, "nothing to put back yet");
  assert.deepEqual(await f.evaluate(() => window.__told), [], "the start values are the code's: nothing to tell");

  const width = (await row(f, 0).boundingBox()).width;
  await drag(page, f, 0, width / 4); // a quarter of 0..80px on from 24px
  assert.equal(await knob(f, "blur"), "44px");
  assert.equal(await f.evaluate(() => document.getElementById("mesh").style.getPropertyValue("--knob-blur")), "24px", "the element's own style is not written");
  await drag(page, f, 1, width); // past the end: cut to it
  assert.equal(await knob(f, "count"), "8");
  assert.equal((await f.evaluate(() => window.__told)).at(-1), "8", "the page's script read the new value at the event");

  // A press without a drag types the number; arrows step it.
  await row(f, 0).click({ position: { x: 40, y: 10 } });
  await page.keyboard.type("12.5");
  await page.keyboard.press("Enter");
  assert.equal(await knob(f, "blur"), "12.5px");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  assert.equal(await knob(f, "blur"), "24px", "13 then 23, by the step; then the value in the code");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await knob(f, "blur"), "23px");

  await f.locator("b42-review >> .knseg button").nth(2).click();
  assert.equal(await knob(f, "blend"), "overlay");
  await f.locator("b42-review >> .kntoggle").click();
  assert.equal(await knob(f, "glow"), "0");
  await f.locator("b42-review >> .knhex").fill("oklch(0.7 0.2 150)");
  await page.keyboard.press("Enter");
  assert.equal(await knob(f, "tint"), "oklch(0.7 0.2 150)");
  await f.locator("b42-review >> .knhex").fill("red; } body { display: none");
  await page.keyboard.press("Enter");
  assert.equal(await knob(f, "tint"), "oklch(0.7 0.2 150)", "what is not a colour is not written");

  // The values outlive a reload (the code has not changed yet), and the page's script reads them as it starts.
  await f.evaluate(() => sessionStorage.getItem("b42-knobs")).then((kept) => assert.match(kept, /hero-mesh/));

  // Keep: a /bake note that names every value, and the agent is told what to do with them.
  await f.locator("b42-review >> .knkeep").click();
  assert.equal(await ui(f, (r) => r.querySelector(".chip").textContent), "/bake");
  const words = await ui(f, (r) => r.querySelector("textarea").value);
  assert.equal(words, "the knobs of hero-mesh: blur 23px, count 8, blend overlay, tint oklch(0.7 0.2 150), glow off (0)");
  assert.equal(await f.locator("b42-review >> .knpanel").count(), 0, "the panel stays out of the open note");
  await page.keyboard.press("Enter");
  const note = await page.waitForFunction(() => window.__harness.notes.at(-1)).then((h) => h.jsonValue());
  assert.equal(note.template, "bake");
  assert.match(notePrompt(note, 1, {}), /Template \/bake: .*remove the scaffolding/);

  // The agent wrote them in and took the attributes away: the values are let go with the group.
  await f.evaluate(() => {
    const el = document.getElementById("mesh");
    el.removeAttribute("data-b42-knobs");
    el.removeAttribute("data-b42-knob-spec");
  });
  await f.waitForFunction(() => sessionStorage.getItem("b42-knobs") === "{}");
  assert.equal(await knob(f, "blur"), "24px", "only the code's value is left");
  await page.close();
});

test("Reset puts every knob back; a start value in a stylesheet is read too", async () => {
  const { page, f } = await open();
  await f.evaluate((spec) => {
    const css = document.createElement("style");
    css.textContent = "#mesh { --knob-blur: 30px; --knob-count: 2; --knob-blend: normal; --knob-tint: teal; --knob-glow: 0 }";
    document.head.append(css);
    const el = document.getElementById("mesh");
    el.setAttribute("data-b42-knob-spec", spec);
    el.setAttribute("data-b42-knobs", "hero-mesh");
  }, SPEC);
  await f.locator("b42-review >> .knpanel").waitFor();
  assert.equal(await ui(f, (r) => r.querySelector(".knslide").getAttribute("aria-valuenow")), "30");
  await drag(page, f, 0, 50);
  assert.notEqual(await knob(f, "blur"), "30px");
  const told = await f.evaluate(() => window.__told.length);
  assert.ok(told > 0, "told of each change");
  await f.locator("b42-review >> .knreset").click();
  assert.equal(await knob(f, "blur"), "30px");
  assert.equal(await f.evaluate(() => window.__told.length), told + 1, "and once of its going");
  await page.close();
});

test('"/" after a note\'s words lists the templates; picking one keeps the words', async () => {
  const { page, f } = await open();
  const b = await f.locator("#mesh").boundingBox();
  await page.mouse.click(b.x + 20, b.y + 20);
  await f.locator("b42-review >> textarea").waitFor();
  await page.keyboard.type("/");
  const names = await ui(f, (r) => [...r.querySelectorAll(".menu .opt-name")].map((o) => o.textContent));
  assert.ok(names.includes("/variants") && names.includes("/knobs"));
  assert.ok(!names.includes("/keep") && !names.includes("/bake"));
  await page.keyboard.press("Backspace");
  await page.keyboard.type("either/or, a mesh gradient here /kn");
  assert.deepEqual(await ui(f, (r) => [...r.querySelectorAll(".menu .opt-name")].map((o) => o.textContent)), ["/knobs"]);
  await page.keyboard.press("Enter");
  assert.equal(await ui(f, (r) => r.querySelector(".chip").textContent), "/knobs");
  assert.equal(await ui(f, (r) => r.querySelector("textarea").value), "either/or, a mesh gradient here");
  await page.keyboard.press("Enter");
  const note = await page.waitForFunction(() => window.__harness.notes.at(-1)).then((h) => h.jsonValue());
  assert.equal(note.template, "knobs");
  assert.equal(note.text, "either/or, a mesh gradient here");
  assert.match(notePrompt(note, 1, {}), /Template \/knobs: .*data-b42-knob-spec/);
  await page.close();
});
