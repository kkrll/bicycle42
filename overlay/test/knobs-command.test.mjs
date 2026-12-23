// The host's commands on a page's knobs (knobCommand in src/knobs.js), in the harness, by the
// door the host uses: window.__b42.variantCommand.
// CHROMIUM=/path/to/chrome overrides the browser. Run: node --test test/knobs-command.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { serve } from "../scripts/serve.mjs";
import { TEMPLATES } from "../prompt.js";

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

const addGroup = (f, id, spec, start) => f.evaluate(([id, spec, start]) => {
  const el = document.createElement("section");
  el.id = id;
  el.style.cssText = `height: 80px; ${start}`;
  el.setAttribute("data-b42-knob-spec", spec);
  el.setAttribute("data-b42-knobs", id);
  window.__told ||= [];
  el.addEventListener("b42:knobs", () => window.__told.push(id));
  document.body.append(el);
}, [id, spec, start]);
const enable = (page, enabled) => page.evaluate(([enabled, templates]) => document.getElementById("page").contentWindow.__b42.receive({ type: "state", enabled, draft: null, pins: [], templates }), [enabled, TEMPLATES.map(({ name, hint }) => ({ name, hint }))]);

async function open() {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(`${base}/?delay=150`);
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/page.html"));
  await f.waitForFunction(() => document.documentElement.hasAttribute("data-b42-review"));
  await enable(page, true);
  await f.evaluate(() => document.body.replaceChildren());
  await addGroup(f, "mesh", SPEC, START);
  await f.locator("b42-review >> .knpanel").waitFor();
  return { page, f };
}
/** A command's result, or { error }. */
const cmd = (f, command) => f.evaluate((c) => {
  try {
    return window.__b42.variantCommand(c);
  } catch (err) {
    return { error: err.message };
  }
}, command);
const set = (f, key, value, group) => cmd(f, { op: "knobs.set", key, value, group });
const prop = (f, name, id = "mesh") => f.evaluate(([name, id]) => getComputedStyle(document.getElementById(id)).getPropertyValue(`--knob-${name}`).trim(), [name, id]);
const stored = (f) => f.evaluate(() => JSON.parse(sessionStorage.getItem("b42-knobs") || "{}"));

test("list says what each knob takes; set is the page's value, the panel's and the stored one; reset puts all back", async () => {
  const { page, f } = await open();
  assert.deepEqual(await cmd(f, { op: "knobs.groups" }), [{ group: "mesh", current: true, count: 5, changed: 0 }]);
  const start = await cmd(f, { op: "knobs.list" });
  assert.deepEqual(start, [
    { group: "mesh", key: "blur", label: "Blur", type: "range", value: 24, default: 24, changed: false, min: 0, max: 80, step: 1, unit: "px" },
    { group: "mesh", key: "count", label: "Count", type: "range", value: 3, default: 3, changed: false, min: 1, max: 8, step: 1, unit: "" },
    { group: "mesh", key: "blend", label: "Blend", type: "choice", value: "screen", default: "screen", changed: false, choices: ["normal", "screen", "overlay"] },
    { group: "mesh", key: "tint", label: "Tint", type: "color", value: "#ff2700", default: "#ff2700", changed: false },
    { group: "mesh", key: "glow", label: "Glow", type: "toggle", value: true, default: true, changed: false },
  ]);

  // In one task: the property is written and the page told before the command is back.
  assert.deepEqual(await f.evaluate(() => {
    const got = window.__b42.variantCommand({ op: "knobs.set", key: "blur", value: 40 });
    return [got.value, got.default, got.changed, getComputedStyle(document.getElementById("mesh")).getPropertyValue("--knob-blur").trim(), window.__told.length];
  }), [40, 24, true, "40px", 1]);
  await set(f, "blur", 40);
  assert.equal(await f.evaluate(() => window.__told.length), 1, "the same value again is no change");
  assert.equal((await set(f, "blur", "12.5px")).value, 12.5);
  assert.equal((await set(f, "count", 8)).value, 8);
  assert.equal((await set(f, "blend", "overlay")).value, "overlay");
  assert.equal((await set(f, "tint", "oklch(0.7 0.2 150)")).value, "oklch(0.7 0.2 150)");
  assert.equal((await set(f, "glow", false)).value, false);
  assert.deepEqual([await prop(f, "blur"), await prop(f, "count"), await prop(f, "blend"), await prop(f, "tint"), await prop(f, "glow")], ["12.5px", "8", "overlay", "oklch(0.7 0.2 150)", "0"]);
  assert.equal(await f.evaluate(() => document.getElementById("mesh").style.getPropertyValue("--knob-blur")), "24px", "the element's own style is not written");
  assert.equal((await cmd(f, { op: "knobs.groups" }))[0].changed, 5);
  await f.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelector(".knslide").getAttribute("aria-valuenow") === "12.5");
  assert.deepEqual((await stored(f)).mesh.blur, ["0..80px", "12.5px"], "kept for a reload as the panel's are");

  // Nothing is sent, and no note is opened, by any of it.
  assert.equal(await page.evaluate(() => window.__harness.notes.length), 0);
  assert.equal(await cmd(f, { op: "knobs.keep" }).then((r) => /Unknown/.test(r.error)), true);

  assert.deepEqual(await cmd(f, { op: "knobs.reset" }), start);
  assert.equal(await prop(f, "blur"), "24px");
  assert.deepEqual(await stored(f), {});
  await page.close();
});

test("a value the knob does not have throws and changes nothing", async () => {
  const { page, f } = await open();
  const bad = {
    blur: [-1, 81, "81px", "12em", "12px; color: red", "calc(1px)", "", null, true, [12], undefined],
    count: ["3px", "three"],
    blend: ["multiply", "Screen", "", 1, null],
    tint: ["nope", "red; } body { display: none", "red /*", "rgb(1 2 3", "red)", "inherit", "unset", "var(--x)", "var(--x) url(//example.test/a)", "color-mix(in srgb, var(--x), red)", "env(x)", 0, true, null],
    glow: ["1", "true", 1, 0, null],
  };
  for (const [key, values] of Object.entries(bad)) for (const value of values) {
    assert.match((await set(f, key, value)).error ?? "no error", new RegExp(`^${key} takes `), `${key}: ${JSON.stringify(value)}`);
  }
  // (JSON has no NaN; a caller in the page's own process could have.)
  assert.equal(await f.evaluate(() => { try { window.__b42.variantCommand({ op: "knobs.set", key: "blur", value: NaN }); return "set"; } catch { return "threw"; } }), "threw");
  assert.match((await set(f, "blurr", 1)).error, /mesh has no knob blurr: it has blur, count/);
  assert.match((await set(f, "--knob-blur", 1)).error, /no knob/);
  assert.match((await set(f, undefined, 1)).error, /needs the knob's key/);
  assert.match((await set(f, "blur", 1, "other")).error, /No knobs group is called other/);
  assert.deepEqual(await stored(f), {});
  assert.deepEqual(await f.evaluate(() => window.__told), []);

  await f.evaluate(() => document.getElementById("mesh").remove());
  assert.deepEqual(await cmd(f, { op: "knobs.groups" }), []);
  assert.match((await cmd(f, { op: "knobs.list" })).error, /no knobs on this page/);
  await page.close();
});

test("without a group it is the one in hand; another is reached by its name, with review off too", async () => {
  const { page, f } = await open();
  await addGroup(f, "card", "lift: 0..1; ink: color", "--knob-lift: 0.5; --knob-ink: var(--brand)");
  await f.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelector(".kncount").textContent === "1/2");
  assert.equal((await set(f, "lift", 0.25, "card")).group, "card");
  assert.equal(await prop(f, "lift", "card"), "0.25");
  assert.equal((await cmd(f, { op: "knobs.list" }))[0].group, "mesh", "the panel's group is still the one in hand");
  await f.locator("b42-review >> .kngnext").click();
  assert.deepEqual((await cmd(f, { op: "knobs.groups" })).map((g) => [g.group, g.current, g.changed]), [["mesh", false, 0], ["card", true, 1]]);

  // The code's own value can be put back, though a script could not have written it.
  assert.equal((await set(f, "ink", "teal")).changed, true);
  assert.deepEqual([(await set(f, "ink", "var(--brand)")).changed, (await cmd(f, { op: "knobs.list" }))[1].default], [false, "var(--brand)"]);

  await enable(page, false);
  await set(f, "blur", 7, "mesh");
  assert.equal(await prop(f, "blur"), "7px");
  await cmd(f, { op: "knobs.reset", group: "card" });
  assert.deepEqual([await prop(f, "lift", "card"), await prop(f, "blur")], ["0.5", "7px"], "only the group named is put back");
  await page.close();
});

test("Keep writes the values a command set into its /bake note, and they hold still while it is open", async () => {
  const { page, f } = await open();
  await set(f, "blur", 30);
  await set(f, "glow", false);
  await f.locator("b42-review >> .knkeep").click();
  assert.equal(await f.locator("b42-review >> textarea").inputValue(), "the knobs of mesh: blur 30px, count 3, blend screen, tint #ff2700, glow off (0)");
  assert.match((await set(f, "blur", 50)).error, /Finish the open note first/);
  assert.match((await cmd(f, { op: "knobs.reset" })).error, /Finish the open note first/);
  assert.equal((await cmd(f, { op: "knobs.list" }))[0].value, 30, "they can still be read");
  await page.keyboard.press("Enter");
  const note = await page.waitForFunction(() => window.__harness.notes.at(-1)).then((h) => h.jsonValue());
  assert.equal(note.template, "bake");
  // Written in: the group goes, and its values with it.
  await f.evaluate(() => document.getElementById("mesh").remove());
  await f.waitForFunction(() => sessionStorage.getItem("b42-knobs") === "{}");
  await page.close();
});
