// /variants and +N answered in steps: one option in place until the reviewer opens Compare.
// CHROMIUM=/path/to/chrome overrides the browser.
// Run: node --test test/variant-rounds.test.mjs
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
  await page.evaluate((templates) => {
    const pins = window.__harness.notes.map(({ id, n, status }) => ({ id, n, status }));
    document.getElementById("page").contentWindow.__b42.receive({ type: "state", enabled: true, draft: null, pins, templates });
  }, templates);
  return f;
}
/** The harness's agent works on a note for a minute unless a test ends it (`finish`). */
async function open() {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.setDefaultTimeout(5000);
  await page.goto(`${base}/?delay=60000`, { timeout: 30000 });
  return { page, f: await ready(page) };
}
const noteId = async (page, n = 0) => {
  await page.waitForFunction((n) => window.__harness.notes[n]?.status === "working", n);
  return page.evaluate((n) => window.__harness.notes[n].id, n);
};
/** A /variants note, sent as the reviewer sends it; its id. */
async function ask(page, f) {
  await f.evaluate((templates) => window.__b42.receive({ type: "state", enabled: true, pins: [], templates, draft: { text: "", template: "variants", targets: ["#cta"], area: null, strokes: [] } }),
    TEMPLATES.map(({ name, hint }) => ({ name, hint })));
  await f.locator("b42-review >> .card textarea").press("Enter");
  return noteId(page);
}
const finish = (page, status = "done") => page.evaluate((status) => {
  const pins = window.__harness.notes.map(({ id, n }) => ({ id, n, status }));
  document.getElementById("page").contentWindow.__b42.receive({ type: "pins", pins });
}, status);
/** What a save does to the page: the group with these options added; those there stay as they are. */
const save = (f, keys, round = "", id = "hero") => f.evaluate(([keys, round, id]) => {
  let w = document.getElementById(id);
  if (!w) {
    w = Object.assign(document.createElement("div"), { id });
    w.dataset.b42Variants = id;
  }
  if (round) w.dataset.b42Round = round;
  for (const k of keys) {
    const o = document.createElement("div");
    o.dataset.b42Variant = k;
    o.dataset.b42Label = `look ${k}`;
    o.className = "o";
    o.style.cssText = "width:300px;height:120px;background:#ddd";
    o.innerHTML = `<input><button>Press ${k}</button>`;
    w.append(o);
  }
  if (!w.isConnected) document.body.prepend(w);
}, [keys, round, id]);
const frames = (f) => f.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
const comparing = async (f) => (await frames(f), f.evaluate(() => window.__b42.variantCommand({ op: "groups" }).filter((g) => g.comparing).map((g) => g.group).join()));
const shown = (f, id = "hero") => f.evaluate((id) => [...document.getElementById(id).children].filter((x) => x.checkVisibility()).map((x) => x.dataset.b42Variant).join(), id);
const agent = (f, command) => f.evaluate((c) => {
  try {
    return window.__b42.variantCommand(c);
  } catch (err) {
    return { error: err.message };
  }
}, command);
const tag = (f, k) => f.locator("b42-review >> .cp-tag").filter({ hasText: `look ${k}` });
const done = (f) => f.locator("b42-review >> .cp-done").click();

test("the first option shows in place; Compare follows subsequent saves when requested", async () => {
  const { page, f } = await open();
  await save(f, ["0", "1"], "", "older");
  const id = await ask(page, f);
  await save(f, ["0", "1", "2"], "n_of_another_session", "other");
  assert.equal(await comparing(f), "", "no other group opens");
  await save(f, ["0", "1"], id);
  assert.equal(await comparing(f), "");
  assert.equal(await shown(f), "1");
  assert.equal((await agent(f, { op: "compare", value: true, group: "hero" })).comparing, false);
  await bar(f, "vcompare").click();
  assert.equal(await comparing(f), "hero");
  assert.equal(await shown(f), "0,1");

  await tag(f, 1).locator(".cp-star").click();
  await tag(f, 1).locator(".cp-pick").click();
  const input = f.locator('#hero [data-b42-variant="1"] input');
  await input.click();
  await page.keyboard.type("ab");
  const at = await input.boundingBox();
  await save(f, ["2", "3"]);
  await frames(f);
  await page.keyboard.type("cd");
  await save(f, ["4", "5"]);
  await frames(f);
  await page.keyboard.type("ef");
  assert.equal(await input.inputValue(), "abcdef", "the caret stays");
  assert.deepEqual(await input.boundingBox(), at, "and so does the option");
  assert.equal(await shown(f), "0,1,2,3,4,5");
  await f.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelectorAll(".cp-tag").length === 6);
  const one = (await agent(f, { op: "list", group: "hero" })).find((o) => o.key === "1");
  assert.deepEqual([one.starred, one.selected], [true, true]);
  assert.deepEqual(await agent(f, { op: "compare", value: true, group: "hero" }), { group: "hero", comparing: true }, "the final check finds it open");
  await page.close();
});

test("closed by the reviewer it stays closed: for later options, a reload and the agent's check", async () => {
  const { page, f } = await open();
  const id = await ask(page, f);
  await save(f, ["0", "1"], id);
  assert.equal(await comparing(f), "");
  assert.equal(await shown(f), "1");
  await bar(f, "vcompare").click();
  assert.equal(await comparing(f), "hero");
  await done(f);
  await save(f, ["2", "3"]);
  assert.equal(await comparing(f), "");
  assert.deepEqual(await agent(f, { op: "compare", value: true, group: "hero" }), { group: "hero", comparing: false, closed: true });
  await page.evaluate(() => document.getElementById("page").contentWindow.location.reload());
  await page.waitForTimeout(200);
  const g = await ready(page);
  await save(g, ["0", "1", "2", "3", "4", "5"], id);
  assert.equal(await comparing(g), "");
  // The panel's button is the reviewer's, and once the agent is done it may be asked to open it.
  await g.locator("b42-review >> .vcompare").click();
  assert.equal(await comparing(g), "hero");
  await done(g);
  await finish(page);
  assert.equal(await comparing(g), "");
  assert.equal((await agent(g, { op: "compare", value: true, group: "hero" })).comparing, true);
  await page.close();
});

test("a reload or a wrapper drawn anew while the agent works brings Compare back", async () => {
  const { page, f } = await open();
  const id = await ask(page, f);
  await save(f, ["0", "1"], id);
  assert.equal(await comparing(f), "");
  assert.equal(await shown(f), "1");
  await bar(f, "vcompare").click();
  assert.equal(await comparing(f), "hero");
  await f.evaluate(() => document.getElementById("hero").remove());
  assert.equal(await comparing(f), "");
  await save(f, ["0", "1", "2"], id);
  assert.equal(await comparing(f), "hero");
  await page.evaluate(() => document.getElementById("page").contentWindow.location.reload());
  await page.waitForTimeout(200);
  const g = await ready(page);
  await save(g, ["0", "1", "2", "3"], id);
  assert.equal(await comparing(g), "hero");
  await page.close();
});

test("nothing opens over a note being written, or in place of another comparison", async () => {
  const { page, f } = await open();
  const id = await ask(page, f);
  await f.waitForFunction(() => !window.__b42.busy());
  await f.evaluate((templates) => window.__b42.receive({ type: "state", enabled: true, templates, draft: { text: "half a", targets: ["#cta"], area: null, strokes: [] } }), []);
  await save(f, ["0", "1"], id);
  assert.equal(await comparing(f), "");
  assert.match((await agent(f, { op: "compare", value: true, group: "hero" })).error, /middle of something/);
  assert.equal(await f.locator("b42-review >> .card textarea").inputValue(), "half a");
  await f.locator("b42-review >> .card textarea").press("Escape");
  assert.equal(await comparing(f), "");
  assert.equal(await shown(f), "1", "once the note is closed");
  await page.close();

  const two = await open();
  await save(two.f, ["0", "1"], "", "older");
  const later = await ask(two.page, two.f);
  await two.f.locator("b42-review >> .vcompare").click();
  await save(two.f, ["0", "1"], later);
  assert.equal(await comparing(two.f), "older");
  assert.equal((await agent(two.f, { op: "compare", value: true, group: "hero" })).comparing, false);
  assert.equal(await comparing(two.f), "older");
  await done(two.f);
  assert.equal(await comparing(two.f), "", "and it does not pop up after it");
  await two.page.close();
});

test("cut short, what is there is compared, kept, or asked to be completed; +N opens on its first new option", async () => {
  const { page, f } = await open();
  const id = await ask(page, f);
  await save(f, ["0", "1", "2"], id);
  assert.equal(await comparing(f), "");
  assert.equal(await shown(f), "1");
  await bar(f, "vcompare").click();
  assert.equal(await comparing(f), "hero");
  await finish(page, "stopped");
  assert.equal(await comparing(f), "hero");
  await tag(f, 1).locator(".cp-star").click();
  await tag(f, 2).locator(".cp-drop").click();
  await done(f);
  await page.evaluate(() => (window.__harness.notes = window.__harness.notes.filter(() => false)));
  await f.locator("b42-review >> .vmore").click();
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const note = await page.evaluate(() => window.__harness.notes[0]);
  assert.equal(note.text, "Keep the original and #1. Make 4 new variants for hero. Discarded: #2.");
  assert.match(note.prompt, new RegExp(`data-b42-round="${note.id}"`));
  await f.locator("b42-review >> .vbar").waitFor();
  assert.equal(await comparing(f), "", "not before there is something new");
  // The first save: 2 is written over in place, wider, and the round is marked.
  await f.evaluate((round) => {
    const w = document.getElementById("hero"), o = w.querySelector('[data-b42-variant="2"]');
    w.dataset.b42Round = round;
    o.dataset.b42Label = "look 2 anew";
    o.style.width = "420px";
  }, note.id);
  assert.equal(await comparing(f), "");
  assert.equal(await shown(f), "2");
  await bar(f, "vcompare").click();
  assert.equal(await comparing(f), "hero");
  assert.equal(await shown(f), "0,1,2", "a discarded number is back with its new design");
  await save(f, ["3", "4", "5"]);
  await frames(f);
  assert.equal(await shown(f), "0,1,2,3,4,5");
  assert.equal((await agent(f, { op: "list" })).find((o) => o.key === "1").starred, true);
  await done(f);
  assert.match(await f.locator("b42-review >> .vkeep").getAttribute("title"), /Keep|Wait/);
  await page.close();
});

test("an option is measured again when its styles come after it, or it is written over in place", async () => {
  const { page, f } = await open();
  const id = await ask(page, f);
  await save(f, ["0"], id);
  await f.evaluate(() => {
    const o = Object.assign(document.createElement("div"), { className: "late", textContent: "Late" });
    o.dataset.b42Variant = "1";
    document.getElementById("hero").append(o);
  });
  assert.equal(await comparing(f), "");
  assert.equal(await shown(f), "1");
  await bar(f, "vcompare").click();
  assert.equal(await comparing(f), "hero");
  const width = () => f.evaluate(() => Math.round(document.querySelector('#hero [data-b42-variant="1"]').getBoundingClientRect().width));
  assert.ok((await width()) > 600);
  await f.evaluate(() => document.head.append(Object.assign(document.createElement("style"), { id: "hot", textContent: ".late { width: 240px } .late.wide { width: 380px }" })));
  await frames(f);
  assert.equal(await width(), 240);
  await f.evaluate(() => (document.getElementById("hot").textContent += ".late { width: 260px }"));
  await frames(f);
  assert.equal(await width(), 260);
  await f.evaluate(() => document.querySelector(".late").classList.add("wide"));
  await f.waitForFunction(() => Math.round(document.querySelector(".late").getBoundingClientRect().width) === 380);
  await page.close();
});

const sent = async (page, n) => {
  await page.waitForFunction((n) => window.__harness.notes.length === n, n);
  return page.evaluate((n) => window.__harness.notes[n - 1], n);
};
const bar = (f, cls) => f.locator(`b42-review >> .vbar .${cls}`);
const card = (f) => f.locator("b42-review >> .card textarea");
const show = (f, key) => agent(f, { op: "show", key, group: "hero" });

test("+N and Keep name the generation they replace, also before the new one has saved anything", async () => {
  const { page, f } = await open();
  const one = await ask(page, f);
  await save(f, ["0", "1", "2"], one);
  assert.equal(await comparing(f), "");

  await bar(f, "vmore").click(); // the agent is at work on the first, with three of six saved
  const two = await sent(page, 2);
  assert.deepEqual([two.template, two.supersedesVariant], ["variant-round", one]);
  await bar(f, "vmore").click(); // (the group still has the first one's mark)
  const three = await sent(page, 3);
  assert.equal(three.supersedesVariant, two.id);
  await save(f, ["3"], two.id); // a last save of the second, on its way as it was stopped
  assert.equal(await comparing(f), "", "it does not open Compare");
  await page.evaluate(() => document.getElementById("page").contentWindow.location.reload());
  await page.waitForTimeout(200);
  const g = await ready(page);
  await save(g, ["0", "1", "2", "3"], two.id);
  await show(g, "2");
  await bar(g, "vkeep").click();
  await card(g).press("Enter");
  const keep = await sent(page, 4);
  assert.deepEqual([keep.template, keep.text, keep.supersedesVariant], ["keep", "variant 2 (look 2) of hero", three.id]);
  await save(g, ["4"], three.id);
  assert.equal(await comparing(g), "", "nor does one after Keep");
  await page.close();
});

test("a Keep card opened and closed says nothing; the wrapper drawn anew under it is followed", async () => {
  const { page, f } = await open();
  const id = await ask(page, f);
  await save(f, ["0", "1"], id);
  assert.equal(await comparing(f), "");

  await show(f, "0");
  await bar(f, "vkeep").click();
  await card(f).press("Escape");
  await frames(f);
  assert.equal(await page.evaluate(() => window.__harness.notes.length), 1);
  await bar(f, "vkeep").click();
  await f.evaluate(() => document.getElementById("hero").remove());
  await card(f).press("Enter");
  assert.match(await f.locator("b42-review >> .card .hint").textContent(), /not on the page now/);
  await save(f, ["1", "2", "0"], id); // (the original is no longer the first)
  await card(f).press("Enter");
  const keep = await sent(page, 2);
  assert.deepEqual([keep.text, keep.supersedesVariant, keep.targets.length], ["variant 0 of hero", id, 1]);
  assert.equal(await shown(f), "0", "the choice itself is on show");
  await page.close();
});

test("Keep does not go for another design under the same number", async () => {
  const { page, f } = await open();
  const id = await ask(page, f);
  await save(f, ["0", "1", "2"], id);
  assert.equal(await comparing(f), "");

  await show(f, "2");
  await bar(f, "vkeep").click();
  await f.evaluate(() => (document.getElementById("hero").dataset.b42Variants = "footer"));
  await card(f).press("Enter");
  assert.match(await f.locator("b42-review >> .card .hint").textContent(), /group changed/);
  await f.evaluate(() => (document.getElementById("hero").dataset.b42Variants = "hero"));
  await f.evaluate(() => (document.querySelector('#hero [data-b42-variant="2"]').dataset.b42Label = "fresh"));
  await card(f).press("Enter");
  assert.match(await f.locator("b42-review >> .card .hint").textContent(), /was replaced/);
  assert.equal(await page.evaluate(() => window.__harness.notes.length), 1);
  await page.close();
});

test("nothing is named that is not certain: another group, a mark not ours, no mark, a refused round", async () => {
  const { page, f } = await open();
  await save(f, ["0", "1"], "n_of_another_session", "older");
  const id = await ask(page, f);
  await save(f, ["0", "1"]); // no mark: the agent's check only takes it for the round's group
  assert.equal((await agent(f, { op: "compare", value: true, group: "hero" })).comparing, false);

  const more = async (group) => {
    await agent(f, { op: "groups" });
    while ((await agent(f, { op: "groups" })).find((g) => g.current).group !== group) {
      await bar(f, "vgnext").click();
      await frames(f);
    }
    const n = await page.evaluate(() => window.__harness.notes.length);
    await bar(f, "vmore").click();
    return sent(page, n + 1);
  };
  const older = await more("older");
  assert.equal("supersedesVariant" in older, false);
  assert.equal((await more("older")).supersedesVariant, older.id, "a +N from here is known all the same");
  assert.equal("supersedesVariant" in (await more("hero")), false);
  await page.close();

  const two = await open();
  const first = await ask(two.page, two.f);
  await save(two.f, ["0", "1"], first);
  assert.equal(await comparing(two.f), "");

  await two.page.evaluate(() => (window.__harness.refuse = "no agent"));
  await bar(two.f, "vmore").click();
  await two.f.locator("b42-review >> .card .hint").waitFor();
  await two.page.evaluate(() => (window.__harness.refuse = ""));
  await card(two.f).press("Escape");
  await bar(two.f, "vkeep").click();
  await card(two.f).press("Enter");
  assert.equal((await sent(two.page, 2)).supersedesVariant, first, "the refused round is no generation");
  await two.page.close();
});

test("a Keep card whose selection was moved to another group stops neither", async () => {
  const { page, f } = await open();
  const id = await ask(page, f);
  await save(f, ["0", "1"], id);
  assert.equal(await comparing(f), "");

  await save(f, ["0", "1"], id, "other");
  await show(f, "1");
  await bar(f, "vkeep").click();
  await f.locator("#other").click({ position: { x: 280, y: 100 } });
  await frames(f);
  await card(f).press("Enter");
  const keep = await sent(page, 2);
  assert.match(keep.targets[0].selector, /other/);
  assert.deepEqual([keep.template, "supersedesVariant" in keep], ["keep", false]);
  await page.close();
});

test("a plain note on a group being made does not name it", async () => {
  const { page, f } = await open();
  const id = await ask(page, f);
  await save(f, ["0", "1"], id);
  assert.equal(await comparing(f), "");

  await f.evaluate(() => window.__b42.receive({ type: "state", enabled: true, pins: [], templates: [], draft: { text: "wider", targets: ["#hero"], area: null, strokes: [] } }));
  await card(f).press("Enter");
  assert.equal("supersedesVariant" in (await sent(page, 2)), false);
  await page.close();
});

test("the prompts: saved in steps with the note's mark, and one script at the end", () => {
  const promptOf = (template, id = "n_abc") => notePrompt({ id, text: "t", template, targets: [], strokes: [], viewport: { w: 1, h: 1 } }, 1, {});
  for (const template of ["variants", "variant-round"]) {
    const words = promptOf(template);
    assert.match(words, /Save in steps/);
    assert.match(words, /data-b42-round="n_abc"/);
    assert.match(words, /Never rewrite, reorder, relabel or remount an option you have saved/);
    assert.match(words, /Once all six options are saved, use one execute script/);
    assert.doesNotMatch(promptOf(template, 'x" onload="'), /data-b42-round/);
  }
  assert.match(promptOf("variants"), /save the wrapper with the original and variant 1/);
  assert.match(promptOf("variant-round"), /numbers are missing, add them/);
  assert.match(promptOf("variant-round"), /may have been stopped midway/);
  assert.doesNotMatch(promptOf("show-states"), /data-b42-round|Save in steps/);
});

test("while a round is waited for, a change elsewhere reads no option again, and a class or a word in one ends its mark", async () => {
  const { page, f } = await open();
  const id = await ask(page, f);
  await save(f, ["0", "1", "2", "3"], id);
  await frames(f);
  await agent(f, { op: "remove", key: "2", group: "hero" });
  await agent(f, { op: "remove", key: "3", group: "hero" });
  await bar(f, "vmore").click();
  await sent(page, 2);
  await frames(f);
  await f.evaluate(() => {
    window.walks = 0;
    const was = document.createTreeWalker;
    document.createTreeWalker = function (el, ...more) { return el.matches?.("#hero > *") && window.walks++, was.call(this, el, ...more); };
  });
  const elsewhere = (change = "") => f.evaluate((change) => {
    const o = (k) => document.querySelector(`#hero [data-b42-variant="${k}"] button`);
    if (change === "class") o(2).className = "anew";
    if (change === "word") o(3).firstChild.data = "Buy 3";
    document.body.append(document.createElement("p"));
    return window.__b42.variantCommand({ op: "list", group: "hero" }).filter((v) => v.removed).map((v) => v.key).join();
  }, change);
  for (let i = 0; i < 5; i++) (await elsewhere(), await frames(f));
  assert.equal(await f.evaluate(() => window.walks), 0);
  await elsewhere("class");
  await frames(f);
  assert.equal(await elsewhere(), "3");
  await elsewhere("word");
  await frames(f);
  assert.equal(await elsewhere(), "");
  await page.close();
});
