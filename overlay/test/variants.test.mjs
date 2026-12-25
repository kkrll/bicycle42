// The variants panel and its commands (src/variants.js, src/variant-state.js), in the harness.
// CHROMIUM=/path/to/chrome overrides the browser. Run: node --test test/variants.test.mjs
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

async function ready(page) {
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/page.html"));
  await f.waitForFunction(() => document.documentElement.hasAttribute("data-b42-review"));
  const templates = TEMPLATES.map(({ name, hint }) => ({ name, hint }));
  await page.evaluate((templates) => document.getElementById("page").contentWindow.__b42.receive({ type: "state", enabled: true, draft: null, pins: [], templates }), templates);
  return f;
}
const addGroup = (f, id = "hero", labels = ["now", "one", "two", "three", "four", "five"], kind = "") => f.evaluate(([id, labels, kind]) => {
  const w = document.createElement("div");
  w.id = id;
  w.dataset.b42Variants = id;
  if (kind) w.dataset.b42Kind = kind;
  labels.forEach((label, i) => {
    const o = document.createElement("p");
    o.dataset.b42Variant = String(i);
    o.dataset.b42Label = label;
    o.textContent = `Design ${label}`;
    w.append(o);
  });
  document.body.prepend(w);
}, [id, labels, kind]);
async function open(hasTouch = false) {
  const page = await browser.newPage({ hasTouch, viewport: { width: 1400, height: 900 } });
  await page.goto(`${base}/?delay=150`);
  const f = await ready(page);
  await addGroup(f);
  await f.locator("b42-review >> .vbar").waitFor();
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
const shown = (f, id = "hero") => f.evaluate((id) => [...document.getElementById(id).children].filter((x) => x.checkVisibility()).map((x) => x.dataset.b42Variant).join(), id);
const press = (f, cls) => f.locator(`b42-review >> .vbar .${cls}`).click();
const removed = async (f) => (await cmd(f, { op: "list" })).filter((o) => o.removed).map((o) => o.key).join();
const starred = async (f) => (await cmd(f, { op: "list" })).filter((o) => o.starred).map((o) => o.key).join();

test("commands list, show, star, remove, restore and undo, at once", async () => {
  const { page, f } = await open();
  assert.deepEqual((await cmd(f, { op: "list" }))[0], { group: "hero", key: "0", label: "now", starred: false, removed: false, original: true, selected: true });
  // In one task: what is asked next sees what was done before it, and so does the page.
  assert.deepEqual(await f.evaluate(() => {
    const run = window.__b42.variantCommand;
    run({ op: "show", key: "2" });
    run({ op: "star" });
    const after = run({ op: "remove" });
    return [after.key, after.removed, document.querySelector('#hero [data-b42-variant="3"]').checkVisibility(), run({ op: "list" }).find((o) => o.selected).key];
  }), ["2", true, true, "3"]);
  assert.equal(await starred(f), "", "a removed option does not count as starred");
  assert.equal((await cmd(f, { op: "undo" })).key, "2");
  assert.equal(await shown(f), "2", "undo shows it again");
  assert.equal(await starred(f), "2", "with its star");
  await cmd(f, { op: "undo" });
  assert.equal(await starred(f), "");
  await cmd(f, { op: "remove", key: "5" });
  await cmd(f, { op: "restore", key: "5" });
  await cmd(f, { op: "undo" });
  assert.equal(await removed(f), "5", "a restore can be undone");
  await cmd(f, { op: "star", key: "1", value: true });
  await cmd(f, { op: "star", key: "1", value: false });
  assert.equal(await starred(f), "");
  const one = await cmd(f, { op: "inspect", key: "1" });
  assert.deepEqual([one.key, one.tag, one.text], ["1", "p", "Design one"]);
  assert.deepEqual((await cmd(f, { op: "groups" })).map((g) => [g.group, g.kind, g.current, g.count, g.removed]), [["hero", "variants", true, 5, 1]]);
  await page.close();
});

test("inspect distinguishes hidden options from rendered overflow without changing the choice", async () => {
  const { page, f } = await open();
  await f.evaluate(() => {
    const el = document.querySelector('#hero [data-b42-variant="1"]');
    el.style.cssText = "width: 100px; padding: 0; border: 0; overflow: hidden";
    el.innerHTML = '<span style="display:block;width:140px">Too wide</span>';
  });
  const inspect = () => cmd(f, { op: "inspect", key: "1" });
  assert.equal((await inspect()).overflow, null);
  assert.equal(await shown(f), "0");
  await cmd(f, { op: "compare" });
  const result = await inspect();
  assert.equal(result.rendered, true);
  assert.equal(result.overflow.x, 40);
  assert.equal(result.overflow.overflowX, "hidden");
  assert.equal(result.selected, false);
  await page.close();
});

test("what cannot be done throws", async () => {
  const { page, f } = await open();
  await cmd(f, { op: "remove", key: "3" });
  for (const [c, words] of [
    [{ op: "remove", key: "0" }, /original/],
    [{ op: "star", key: "0" }, /original/],
    [{ op: "show", key: "3" }, /removed/],
    [{ op: "show", key: "9" }, /no variant 9/],
    [{ op: "show" }, /key/],
    [{ op: "list", group: "nope" }, /nope/],
    [{ op: "explode" }, /Unknown/],
    [{ op: "star", key: "1", value: "yes" }, /true or false/],
  ]) assert.match((await cmd(f, c)).error ?? "", words, JSON.stringify(c));
  await addGroup(f, "card", ["live", "empty"], "states");
  assert.match((await cmd(f, { op: "compare", group: "card" })).error, /States/);
  assert.match((await cmd(f, { op: "remove", group: "card", key: "1" })).error, /states/);
  assert.equal((await cmd(f, { op: "show", group: "card", key: "1" })).selected, true);
  await page.close();
});

test("the panel removes at once, steps past what is removed, and undoes", async () => {
  const { page, f } = await open();
  const disabled = (cls) => f.locator(`b42-review >> .vbar .${cls}`).isDisabled();
  assert.equal(await disabled("vremove"), true, "not the original");
  assert.equal(await f.locator("b42-review >> .vundo").isVisible(), false);
  assert.equal(await f.locator("b42-review >> .vbar").evaluate(el => el.offsetWidth), 560);
  await press(f, "vnext");
  await press(f, "vremove");
  assert.equal(await shown(f), "2");
  await press(f, "vprev");
  assert.equal(await shown(f), "0");
  await press(f, "vnext");
  assert.equal(await shown(f), "2");
  await page.keyboard.press("ControlOrMeta+z");
  assert.equal(await shown(f), "1");
  await page.close();
});

test("touch users can still undo a removal without a keyboard", async () => {
  const { page, f } = await open(true);
  await press(f, "vnext");
  await press(f, "vremove");
  assert.equal(await shown(f), "2");
  await press(f, "vundo");
  assert.equal(await shown(f), "1");
  await page.close();
});

test("a session's marks outlive a reload; a design that is replaced loses its own", async () => {
  const { page, f } = await open();
  await cmd(f, { op: "star", key: "2" });
  await cmd(f, { op: "remove", key: "3" });
  await cmd(f, { op: "remove", key: "4" });
  await page.reload();
  const g = await ready(page);
  await addGroup(g);
  await g.locator("b42-review >> .vbar").waitFor();
  assert.deepEqual([await starred(g), await removed(g)], ["2", "3,4"]);

  await press(g, "vmore");
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const note = await page.evaluate(() => window.__harness.notes[0]);
  assert.equal(note.text, "Keep the original and #2. Make 4 new variants for hero. Discarded: #3, #4.");
  assert.match(note.prompt, /Options the note calls discarded/);
  await g.locator("b42-review >> .vbar").waitFor();
  assert.equal(await removed(g), "3,4", "still out of sight while the round is made");
  // A hot reload in place: one with a new label, one with new words under the old label.
  await g.evaluate(() => {
    document.querySelector('#hero [data-b42-variant="3"]').dataset.b42Label = "fresh";
    document.querySelector('#hero [data-b42-variant="4"]').innerHTML = "<b>Another design</b>";
  });
  await g.waitForFunction(() => !window.__b42.variantCommand({ op: "list" }).some((o) => o.removed));
  assert.equal(await starred(g), "2");
  assert.match((await cmd(g, { op: "restore", key: "3" })).key, /3/);
  await page.close();
});

test("Compare shows all that is left, with review off too", async () => {
  const { page, f } = await open();
  await cmd(f, { op: "remove", key: "5" });
  await cmd(f, { op: "show", key: "1" });
  await press(f, "vcompare");
  assert.equal(await shown(f), "0,1,2,3,4");
  await page.evaluate(() => document.getElementById("page").contentWindow.__b42.receive({ type: "enabled", enabled: false }));
  assert.equal(await shown(f), "0,1,2,3,4");
  assert.equal((await cmd(f, { op: "compare", value: false })).comparing, false);
  assert.equal(await shown(f), "1");
  assert.equal((await cmd(f, { op: "compare" })).comparing, true, "from Preview");
  assert.equal(await shown(f), "0,1,2,3,4");
  for (const key of ["1", "2", "3", "4"]) await cmd(f, { op: "remove", key });
  assert.equal(await shown(f), "0");
  assert.equal((await cmd(f, { op: "groups" }))[0].comparing, false, "one is nothing to compare");
  assert.match((await cmd(f, { op: "compare" })).error, /Only one/);
  await page.close();
});

test("a picture taken while comparing is of the one on show; the comparison comes back after it", async () => {
  const { page, f } = await open();
  await cmd(f, { op: "show", key: "2" });
  await cmd(f, { op: "compare" });
  await f.evaluate(() => {
    const send = window.__review;
    window.__review = (s) => {
      if (JSON.parse(s).type === "note") window.__pictured = [...document.getElementById("hero").children].filter((x) => x.checkVisibility()).map((x) => x.dataset.b42Variant).join();
      send(s);
    };
    window.__b42.receive({ type: "state", enabled: true, pins: [], templates: [], draft: { text: "wider", targets: ["#cta"], area: null, strokes: [] } });
  });
  await f.locator("b42-review >> .card textarea").press("Enter");
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  assert.equal(await f.evaluate(() => window.__pictured), "2");
  await f.waitForFunction(() => [...document.getElementById("hero").children].every((x) => x.checkVisibility()));
  await page.close();
});

test("Keep: closed with Esc it changes nothing, sent it is forgotten when the group goes", async () => {
  const { page, f } = await open();
  await cmd(f, { op: "star", key: "2" });
  await cmd(f, { op: "remove", key: "3" });
  await cmd(f, { op: "show", key: "2" });
  await press(f, "vkeep");
  assert.match((await cmd(f, { op: "show", key: "1" })).error, /open note/);
  await page.keyboard.press("Escape");
  await f.locator("b42-review >> .vbar").waitFor();
  assert.deepEqual([await starred(f), await removed(f)], ["2", "3"]);
  await press(f, "vkeep");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  assert.equal(await page.evaluate(() => window.__harness.notes[0].text), "variant 2 (two) of hero");
  await f.waitForFunction(() => JSON.parse(sessionStorage.getItem("b42-variants")).hero?.kept);
  await f.evaluate(() => document.getElementById("hero").remove());
  await f.waitForFunction(() => !JSON.parse(sessionStorage.getItem("b42-variants")).hero);
  await addGroup(f);
  await f.locator("b42-review >> .vbar").waitFor();
  assert.deepEqual([await starred(f), await removed(f), await shown(f)], ["", "", "0"]);
  await page.close();
});

test("in a narrow page the panel fits, its name over its keys", async () => {
  const { page, f } = await open();
  await page.setViewportSize({ width: 700, height: 800 });
  await f.evaluate(() => (window.frameElement.style.cssText = "width:360px;min-width:0;flex:none"));
  await f.waitForFunction(() => window.innerWidth === 360);
  const fits = await f.evaluate(() => {
    const bar = document.querySelector("b42-review").shadowRoot.querySelector(".vbar");
    const box = bar.getBoundingClientRect();
    return [...bar.querySelectorAll("button")].filter(b => b.checkVisibility()).every((b) => {
      const r = b.getBoundingClientRect();
      return r.left >= box.left && r.right <= box.right && r.bottom <= box.bottom;
    }) && bar.querySelector(".vname").getBoundingClientRect().bottom <= bar.querySelector(".vprev").getBoundingClientRect().top;
  });
  assert.equal(fits, true);
  await page.close();
});

test("the prompts ask for ids that occur once", () => {
  assert.match(TEMPLATES.find((t) => t.name === "variants").prompt, /element id may occur only once/);
  const round = notePrompt({ id: "x", text: "t", template: "variant-round", targets: [], strokes: [], viewport: { w: 1, h: 1 } }, 1, {});
  assert.match(round, /Replace only the other options/);
  assert.match(round, /element id may occur only once/);
});

const promptOf = (more) => notePrompt({ id: "x", text: "t", targets: [], strokes: [], viewport: { w: 1, h: 1 }, ...more }, 1, {});
const checkOf = (more) => promptOf(more).split("\n").find((l) => l.startsWith("Live check: ")) ?? "";

test("the live check: which notes ask for it, what each may call, and what to do without the tool", () => {
  const variants = checkOf({ template: "variants" });
  assert.match(variants, /one execute script.*Never call compare or show.*b42\.variants\.list\(group\)/);
  assert.match(variants, /never call star, remove, restore, undo/i);
  assert.match(variants, /b42\.variants\.inspect\(key, group\)/);
  assert.equal(checkOf({ template: "variant-round" }), variants);

  const states = checkOf({ template: "show-states" });
  assert.match(states, /b42\.states\.list\(group\)/);
  assert.doesNotMatch(states, /b42\.variants|compare\(/); // (the page refuses to compare states)

  const knobs = checkOf({ template: "knobs" });
  assert.match(knobs, /set every knob back to the value you noted\. Never call reset/);

  for (const template of ["layout", "polish", "tidy"]) assert.match(checkOf({ template }), /only if selection\(\) said previewing: false and diff\(\) showed no changes/);
  for (const template of ["layout", "mobile"]) {
    const check = checkOf({ template });
    assert.match(check, /await b42\.viewport\.set\(width\) then await b42\.audit\.run\(\)/);
    assert.match(check, /await b42\.viewport\.reset\(\) in finally/);
  }
  assert.match(checkOf({ template: "layout" }), /320, 390, 768 and 1440/);
  assert.match(checkOf({ template: "tidy" }), /b42\.tokens\.list/);
  assert.match(checkOf({ template: "accessible" }), /b42\.audit\.run/);
  assert.match(checkOf({ motion: { kind: "canvas", label: "card" } }), /b42\.motion\.list/);
  const edits = checkOf({ edits: [{ kind: "hide", selector: "#a", label: "A" }] });
  assert.match(edits, /Never call b42\.canvas\.set or reset here/);

  for (const check of [variants, states, knobs, edits]) {
    assert.match(check, /if you have Bicycle42's execute tool/);
    assert.match(check, /finish the task all the same/);
    assert.match(check, /never report a check you did not make/);
  }
  // What inspect cannot see is not taken for a fit.
  for (const check of [variants, states]) assert.match(check, /null means not measured, and content clipped deeper inside is not counted/);
  assert.match(knobs, /b42\.canvas\.measure\(\) gives overflow only when/); // (knobs have no inspect)

  // One script and no more: what comes after the options are up keeps the reviewer waiting.
  const keep = checkOf({ template: "keep" });
  for (const check of [variants, keep]) {
    assert.match(check, /one execute script/);
    assert.match(check, /[Tt]ake no screenshots/);
    assert.match(check, /make sure it builds and finish the task all the same/);
    assert.doesNotMatch(check, /usual checks/);
  }
  assert.match(keep, /b42\.variants\.groups\(\).*await b42\.audit\.run\(\)/);
  const kept = promptOf({ template: "keep" });
  for (const words of [/Keep exactly that one/, /Number 0 is the original/, /stopped midway/, /half-written/, /no redesign/, /remove every data-b42-\* attribute/]) assert.match(kept, words);
  for (const template of ["variants", "variant-round"]) assert.match(promptOf({ template }), /one short sentence.*Skip the list of variants/);

  // Nothing is made to look at by these, or by a plain note. The check is the last line, after the reviewer's words.
  for (const template of ["bake", "done", "grade", "explain", undefined]) assert.equal(checkOf({ template }), "");
  assert.match(promptOf({ template: "variants" }).split("\n").at(-1), /^Live check: /);
});

test("/show-states commands only address state groups alongside ordinary variants", async () => {
  const { page, f } = await open();
  try {
    assert.deepEqual(await cmd(f, { op: "states.groups" }), []);
    await addGroup(f, "feed", ["live", "empty", "error"], "states");
    const groups = await cmd(f, { op: "states.groups" });
    assert.deepEqual(groups.map((g) => g.group), ["feed"]);
    assert.deepEqual((await cmd(f, { op: "states.list" })).map((s) => s.label), ["live", "empty", "error"]);
    await cmd(f, { op: "states.show", key: "1" });
    assert.equal(await shown(f, "feed"), "1");
    assert.equal((await cmd(f, { op: "states.inspect", key: "1", group: "feed" })).text, "Design empty");
    assert.match((await cmd(f, { op: "states.show", key: "1", group: "hero" })).error, /show-states/);
    assert.match((await cmd(f, { op: "states.remove", key: "1" })).error, /Unknown/);
    assert.equal(await shown(f), "0");
  } finally {
    await page.close();
  }
});

test("the accent is the pale one on a dark page whose background is an oklch() colour, not an rgb() one", async () => {
  const { page, f } = await open();
  const accent = () => f.evaluate(() => document.querySelector("b42-review").style.getPropertyValue("--pa"));
  await f.waitForFunction(() => document.querySelector("b42-review").style.getPropertyValue("--pa"));
  assert.equal(await accent(), "#3b4d22", "the sample page is a light one");
  // (Chromium writes such a background back as an oklch() colour, so there is no rgb() to match)
  await f.evaluate(() => (document.body.style.background = "oklch(0.141 0.005 285.823)"));
  assert.match(await f.evaluate(() => getComputedStyle(document.body).backgroundColor), /^oklch\(/);
  await f.waitForFunction(() => document.querySelector("b42-review").style.getPropertyValue("--pa") === "#fffaa0", null, { timeout: 2000 });
  // and the same colour written the other way gets the same accent
  await f.evaluate(() => (document.body.style.background = "rgb(9, 9, 11)"));
  await f.waitForFunction(() => document.querySelector("b42-review").style.getPropertyValue("--pa") === "#fffaa0", null, { timeout: 2000 });
  assert.equal(await accent(), "#fffaa0");
  await page.close();
});
