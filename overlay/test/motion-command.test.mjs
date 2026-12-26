// b42.motion (src/motion/command.js): what a host's script may see and preview of what moves.
// Asked as the host asks, through window.__b42.variantCommand, on harness/motion-page.html with
// the reviewer in Motion. CHROMIUM=/path/to/chrome overrides the browser.
// Run: node --test test/motion-command.test.mjs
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

const frames = (f) => f.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
/** The motion page with the reviewer in Motion, "Only this" off. */
async function open(t, mode = "motion") {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  t.after(() => page.close());
  await page.goto(`${base}/?delay=150&page=motion`, { timeout: 30000 });
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/motion-page.html"));
  await f.waitForFunction(() => document.documentElement.hasAttribute("data-b42-review"));
  await page.evaluate(() => window.__harness.hostDocks(["motion"]));
  await f.evaluate((m) => window.__b42.receive({ type: "mode", mode: m }), mode);
  if (mode === "motion") {
    await page.waitForFunction(() => window.__harness.view("motion")?.rows.length > 0);
    await act(page, { type: "isolate", on: false });
  }
  await frames(f);
  return { page, f, errors };
}
const act = (page, a) => page.evaluate((x) => window.__harness.act("motion", x), a);
const view = async (page, f) => {
  await frames(f);
  return page.evaluate(() => window.__harness.view("motion"));
};
const click = async (page, f, sel) => {
  const b = await f.locator(sel).first().boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await frames(f);
};
/** What commands give, as the host gets them (JSON), or { error }: all in one task. */
const askAll = async (f, commands) => JSON.parse(await f.evaluate((list) => JSON.stringify(list.map((c) => {
  try {
    return window.__b42.variantCommand(c);
  } catch (err) {
    return { error: err.message };
  }
})), commands));
const ask = async (f, op, more = {}) => (await askAll(f, [{ op: `motion.${op}`, ...more }]))[0];
const set = (f, key, group, value) => ask(f, "set", { key, group, value });
const css = (f, sel, prop) => f.evaluate(([s, p]) => getComputedStyle(document.querySelector(s)).getPropertyValue(p), [sel, prop]);
/** The one animation of the list for which `is` holds. */
async function find(f, is) {
  const found = (await ask(f, "list")).animations.filter(is);
  assert.equal(found.length, 1, JSON.stringify(found));
  return found[0];
}
const h2 = (a) => a.name === "rise" && a.element.tag === "h2";
const ghost = (a) => a.kind === "transition" && a.element.classes.includes("ghost");
const bob = (a) => a.kind === "script";

test("outside Motion every command says to open it, and changes nothing", async (t) => {
  const { f } = await open(t, "notes");
  for (const op of ["list", "diff", "play", "reset"]) assert.match((await ask(f, op)).error, /Motion is not open/);
});

test("list: every animation, transition and script's animation, by a key that stays", async (t) => {
  const { page, f, errors } = await open(t);
  const l = await ask(f, "list");
  assert.equal(l.truncated, false);
  assert.equal(l.total, l.animations.length);
  assert.equal(new Set(l.animations.map((a) => a.key)).size, l.total);
  const rise = l.animations.find(h2);
  assert.deepEqual({ ...rise, key: "", playState: "" }, { key: "", kind: "keyframes", name: "rise", element: { tag: "h2", classes: [] }, selected: false, open: false, edited: false,
    playState: "", moves: ["opacity", "transform"], duration: 700, delay: 0, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
  assert.deepEqual([l.animations.find(ghost).moves, l.animations.find(ghost).duration], [["background-color"], 250]);
  assert.deepEqual([l.animations.find(bob).name, l.animations.find(bob).duration], ["bob", 800]);
  // A script's own properties are named as CSS has them, as a transition's are.
  await f.evaluate(() => document.querySelector(".card h3").animate([{ backgroundColor: "red" }, { backgroundColor: "blue" }], { duration: 900, id: "tint" }));
  await frames(f);
  assert.deepEqual((await ask(f, "list")).animations.find((a) => a.name === "tint").moves, ["background-color"]);
  assert.ok(!JSON.stringify(l).includes("Ship calmer"), "the page's words stay out");

  // something put in before it: the key is still its own
  await f.evaluate(() => document.querySelector(".hero").prepend(Object.assign(document.createElement("h2"), { textContent: "New", id: "new" })));
  const s = await set(f, rise.key, "duration", 300);
  assert.equal(s.changed, true);
  assert.deepEqual([await css(f, "#new", "animation-duration"), await css(f, ".hero h2:not(#new)", "animation-duration")], ["0.7s", "0.3s"]);

  await click(page, f, ".badge");
  const [first] = (await ask(f, "list")).animations;
  assert.deepEqual([first.selected, first.open, first.name], [true, true, "bob"]);
  assert.deepEqual(errors, []);
});

test("set: a keyframe animation is previewed without opening it; diff says it, undo takes one step back", async (t) => {
  const { page, f, errors } = await open(t);
  const { key } = await find(f, h2);
  const a = await set(f, key, "duration", 320);
  assert.deepEqual([a.changed, a.property, a.from, a.to, a.animation.edited, a.animation.open], [true, "duration", 700, 320, true, false]);
  assert.equal((await set(f, key, "easing", "cubic-bezier(.1,.2,.3,1)")).to, "cubic-bezier(0.1, 0.2, 0.3, 1)");
  assert.equal((await set(f, key, "delay", -40)).to, -40);
  assert.equal((await set(f, key, "delay", -40)).changed, false);
  assert.deepEqual([await css(f, "h2", "animation-duration"), await css(f, "h2", "animation-delay"), await css(f, "h2", "animation-timing-function")], ["0.32s", "-0.04s", "cubic-bezier(0.1, 0.2, 0.3, 1)"]);
  assert.equal(await css(f, ".hero p", "animation-duration"), "0.7s", "the other that plays it is as it was");

  const d = await ask(f, "diff");
  assert.deepEqual([d.total, d.gone, d.previews[0].key], [1, 0, key]);
  assert.deepEqual(d.previews[0].changes[0], { property: "duration", page: 700, from: 700, to: 320 });
  assert.equal((await view(page, f)).open, null);

  await act(page, { type: "undo" });
  assert.equal(await css(f, "h2", "animation-delay"), "0s");
  assert.deepEqual((await ask(f, "diff")).previews[0].changes.map((c) => c.property), ["duration", "easing"]);
  await act(page, { type: "redo" });
  assert.equal((await ask(f, "diff")).previews[0].changes.length, 3);
  const r = await ask(f, "reset", { key });
  assert.deepEqual([r.changed, r.reset], [true, [{ key, properties: ["duration", "delay", "easing"] }]]);
  assert.equal(await css(f, "h2", "animation-duration"), "0.7s");
  assert.equal((await ask(f, "reset")).changed, false);
  assert.equal(await page.evaluate(() => window.__harness.notes.length), 0, "nothing is sent");
  assert.deepEqual(errors, []);
});

test("the reviewer's own edits: reset puts them back, and one made after a script's is theirs", async (t) => {
  const { page, f } = await open(t);
  await click(page, f, ".hero h2");
  await act(page, { type: "timing", what: "duration", value: "500", done: true });
  await act(page, { type: "timing", what: "delay", value: "50", done: true });
  const { key } = await find(f, h2);
  // Back to the page's own value over the reviewer's edit is a preview too.
  await set(f, key, "duration", 700);
  assert.deepEqual((await ask(f, "diff")).previews[0].changes, [{ property: "duration", page: 700, from: 500, to: 700 }]);
  await set(f, key, "duration", 200);
  await set(f, key, "easing", "linear");
  await act(page, { type: "timing", what: "easing", value: "ease-in", done: true });
  assert.deepEqual((await ask(f, "diff")).previews[0].changes.map((c) => c.property), ["duration"]);
  await ask(f, "reset");
  assert.deepEqual([await css(f, "h2", "animation-duration"), await css(f, "h2", "animation-delay"), await css(f, "h2", "animation-timing-function")], ["0.5s", "0.05s", "ease-in"]);
});

test("while the reviewer types, or has a note begun, nothing is taken from under them", async (t) => {
  const { page, f } = await open(t);
  await click(page, f, ".hero h2");
  const list = (await ask(f, "list")).animations, rise = list.find(h2), other = list.find(ghost);
  await act(page, { type: "timing", what: "duration", value: "5", done: false });
  for (const [op, more] of [["set", { key: rise.key, group: "duration", value: 100 }], ["reset", {}], ["play", {}]]) assert.match((await ask(f, op, more)).error, /editing now/);
  await act(page, { type: "timing", what: "duration", value: "550", done: true });
  assert.equal((await set(f, rise.key, "duration", 100)).from, 550);
  await act(page, { type: "note", text: "Softer" });
  assert.match((await ask(f, "play", { key: other.key })).error, /writing a note/);
  assert.equal((await ask(f, "play")).playing, true);
  assert.equal((await view(page, f)).note, "Softer");
});

test("a transition: set opens it, play right after runs at the new timing, reset gives each property its own back", async (t) => {
  const { page, f, errors } = await open(t);
  const a = await find(f, (x) => x.kind === "transition" && x.element.classes.includes("primary"));
  assert.deepEqual([a.duration, a.varies], [200, ["duration", "easing"]]);
  const [s, p] = await askAll(f, [{ op: "motion.set", key: a.key, group: "duration", value: 900 }, { op: "motion.play", key: a.key }]);
  assert.deepEqual([s.from, s.to, s.animation.open, p.playing], [200, 900, true, true]);
  await page.waitForTimeout(300); // past the wait an edit's preview is made again after
  assert.equal((await view(page, f)).clock.playing, true);
  assert.equal((await view(page, f)).open.T, 900);
  assert.equal(await css(f, ".primary", "transition-duration"), "0.9s, 0.9s");
  await ask(f, "reset", { key: a.key });
  assert.equal(await css(f, ".primary", "transition-duration"), "0.2s, 0.15s");
  assert.deepEqual(await ask(f, "diff"), { total: 0, truncated: false, gone: 0, previews: [] });
  assert.deepEqual(errors, []);
});

test("a script's animation: changed in place, not left for another while changed, and put back", async (t) => {
  const { page, f } = await open(t);
  const { key } = await find(f, bob), rise = await find(f, h2);
  const running = () => f.evaluate(() => document.querySelector(".badge").getAnimations().find((a) => a.id === "bob").effect.getTiming());
  await set(f, key, "duration", 1500);
  await set(f, key, "easing", "steps(3)");
  assert.deepEqual([(await running()).duration, (await running()).easing, (await running()).iterations], [1500, "steps(3)", null].map((x, i) => (i === 2 ? Infinity : x)));
  assert.match((await ask(f, "play", { key: rise.key })).error, /would be lost/);
  assert.equal((await set(f, rise.key, "duration", 400)).changed, true, "one that need not be opened can still be set");
  await act(page, { type: "undo" });
  await act(page, { type: "undo" });
  assert.deepEqual((await ask(f, "diff")).previews.map((p) => p.changes.map((c) => c.property)), [["duration"]]);
  await ask(f, "reset", { key });
  assert.deepEqual([(await running()).duration, (await running()).easing], [800, "ease-in-out"]);
  assert.equal((await ask(f, "play", { key: rise.key })).playing, true);
});

test("what is not a key, a property or a plain value is refused, and nothing is changed", async (t) => {
  const { page, f } = await open(t);
  const { key } = await find(f, h2);
  const bad = [
    ["h2", "duration", 100], ["", "duration", 100], [undefined, "duration", 100],
    [key, "transform", 1], [key, "__proto__", 1], [key, undefined, 1],
    ...[-1, 600001, "100", null, undefined, NaN].map((v) => [key, "duration", v]), [key, "delay", -600001],
    ...["", "ease, linear", "ease; color: red", "var(--e)", "inherit", "calc(1)", "cubic-bezier(2,0,1,1)", "cubic-bezier(0,1e9,1,1)", "ease !important", "x".repeat(201), `linear(${"0,1,".repeat(45)}1)`, 5].map((v) => [key, "easing", v]),
  ];
  for (const [k, g, v] of bad) assert.ok((await set(f, k, g, v)).error, `${k} ${g} ${v}`);
  for (const c of [{ op: "motion.list", key }, { op: "motion.diff", key }, { op: "motion.play", value: 1 }, { op: "motion.send" }]) assert.ok((await askAll(f, [c]))[0].error, JSON.stringify(c));
  assert.match((await ask(f, "play")).error, /nothing that can be played is open/);
  assert.equal((await view(page, f)).undo, false);
  assert.equal((await ask(f, "diff")).total, 0);
});

test("a page of many animations with long names: the answer stays small, the selected one first", async (t) => {
  const { page, f } = await open(t);
  await f.evaluate(() => {
    const box = document.createElement("div");
    const long = "漢".repeat(300);
    for (let i = 0; i < 300; i++) box.append(Object.assign(document.createElement("i"), { id: `${long}${i}`, className: Array(9).fill(long).map((c, n) => c + n).join(" "), style: "animation: spin 1s infinite" }));
    document.body.append(box);
  });
  await click(page, f, ".hero h2");
  const l = await ask(f, "list");
  assert.equal(l.truncated, true);
  assert.ok(l.total > 300 && l.animations.length < 61);
  assert.ok(Buffer.byteLength(JSON.stringify(l)) < 48000);
  assert.equal(l.animations[0].element.tag, "h2");
});

test("the draft carries what a script set over a reviewer's edit; an element that went is counted", async (t) => {
  const { page, f } = await open(t);
  await click(page, f, ".hero h2");
  await act(page, { type: "timing", what: "duration", value: "500", done: true });
  await set(f, (await find(f, h2)).key, "duration", 700);
  await page.waitForFunction(() => JSON.stringify(window.__harness.draft || "").includes('"code"'));
  await act(page, { type: "back" });
  await f.evaluate(() => document.querySelector(".hero").remove());
  await frames(f);
  const d = await ask(f, "diff");
  assert.deepEqual([d.total, d.gone, d.previews], [1, 1, []]);
  assert.equal((await ask(f, "reset")).changed, true);
});

test("with \"Only this\" on, what is played is on the stage; what runs along a scroll is listed and left alone", async (t) => {
  const { page, f, errors } = await open(t);
  await f.evaluate(() => {
    document.body.style.height = "3000px";
    document.head.append(Object.assign(document.createElement("style"), { textContent: ".cards { animation: wiggle linear both; animation-timeline: scroll(); }" }));
  });
  await frames(f);
  const strip = await find(f, (a) => a.name === "wiggle"), rise = await find(f, h2);
  assert.equal(strip.scroll, true);
  assert.match((await set(f, strip.key, "duration", 100)).error, /runs along a scroll/);
  assert.match((await ask(f, "play", { key: strip.key })).error, /runs along a scroll/);
  await act(page, { type: "isolate", on: true });
  const p = await ask(f, "play", { key: rise.key });
  assert.deepEqual([p.playing, p.animation.open, p.animation.selected], [true, true, true]);
  assert.deepEqual([await css(f, "h2", "visibility"), await css(f, ".primary", "visibility")], ["visible", "hidden"]);
  assert.equal((await set(f, rise.key, "delay", 80)).to, 80);
  assert.deepEqual(errors, []);
});
