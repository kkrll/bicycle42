// End-to-end tests for motion mode's dock when the host draws it (src/motion/host.js): the
// harness plays a host that draws the dock (__harness.hostDocks), reads the views the overlay
// sends (__harness.panel) and acts in the dock (__harness.act). The page is
// harness/motion-page.html, as in motion.test.mjs (which has what motion mode does on the page,
// driven the same way). Run: bun run test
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

async function pageFrame(page) {
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/motion-page.html"));
  await f.waitForFunction(() => document.querySelector("b42-review") && document.documentElement.hasAttribute("data-b42-review"));
  return f;
}
const frames = (f, n = 2) => f.evaluate((k) => new Promise((done) => {
  const step = () => (k-- > 0 ? requestAnimationFrame(step) : done());
  step();
}), n);
/** Every rule the page has adopted from us (the unsent sheet and the sent ones), as text. */
const adopted = (f) => f.evaluate(() => document.adoptedStyleSheets.map((s) => [...s.cssRules].map((r) => r.cssText).join("\n")).join("\n"));
const views = (page) => page.evaluate(() => window.__harness.panel.filter((m) => m.panel === "motion" && m.view).length);
/** The last view the overlay sent, once `fn` (its source, run on the view) holds for it. */
async function view(page, fn = "true", timeout = 10000) {
  await page.waitForFunction((src) => {
    const v = window.__harness.panel.filter((m) => m.panel === "motion" && m.view).at(-1)?.view;
    return !!v && new Function("v", `return (${src})`)(v);
  }, fn, { timeout });
  return page.evaluate(() => window.__harness.panel.filter((m) => m.panel === "motion" && m.view).at(-1).view);
}
const act = (page, a) => page.evaluate((x) => window.__harness.act("motion", x), a);
const rowId = (v, text) => v.rows.find((r) => r.text === text && !r.sub)?.id;

/** The motion page in motion mode, its dock the host's. `before` (its source, run in the page)
 *  changes the page first, while it is still in notes mode. */
async function open({ delay = 150, before = "" } = {}) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/?delay=${delay}&page=motion`);
  const f = await pageFrame(page);
  if (before) await f.evaluate(before);
  await page.evaluate(() => window.__harness.hostDocks(["motion"]));
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "motion" }));
  // (The stage is on by default; these look at the page in place, and turn it on where they mean
  // to: motion-stage.test.mjs has it as it comes.)
  await view(page, "v.on && v.rows.length > 0");
  await act(page, { type: "isolate", on: false });
  const v = await view(page, "v.on && v.rows.length > 0 && !v.isolate");
  return { page, f, errors, v };
}

test("hosted: the view lists what moves, and opening a row says everything the dock shows of it", async () => {
  const { page, f, errors, v } = await open();
  const names = v.rows.map((r) => r.group ? `#${r.group}` : r.text);
  for (const want of ["#Animations", "spin", "rise", "pulse", "card-in", "#Transitions", "#Scripts", "bob", "#Unused", "wiggle"]) assert.ok(names.includes(want), `${want} in ${names.join(" ")}`);
  // rise is played by two elements: they are listed under it, with ids of their own
  const rise = v.rows.findIndex((r) => r.text === "rise");
  assert.equal(v.rows[rise + 1].sub, true);
  assert.notEqual(v.rows[rise + 1].id, v.rows[rise + 2].id);
  assert.equal(v.open, null);
  // (the whole page was looked at: keyframes nothing plays are unused)
  assert.equal(v.partial, false);
  // the pointer over a row outlines its elements on the page
  await act(page, { type: "hover", id: rowId(v, "rise") });
  await frames(f, 3);
  assert.equal(await f.evaluate(() => document.querySelector("b42-review").shadowRoot.querySelectorAll(".box.mrow").length), 2);
  await act(page, { type: "hover", id: null });
  // open the heading's rise: its timing, its lanes, its keyframes as text
  await act(page, { type: "row", id: v.rows[rise + 1].id });
  const o = (await view(page, "v.open && v.open.name === 'rise'")).open;
  assert.equal(o.kind, "css");
  assert.equal(o.readOnly, false);
  assert.equal(o.shared, 2);
  assert.deepEqual(o.timing, { duration: 700, delay: 0, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", count: "1", direction: "normal", fill: "both" });
  assert.deepEqual(o.lanes.map((l) => l.prop).sort(), ["opacity", "transform"]);
  assert.deepEqual(o.lanes.find((l) => l.prop === "opacity").keys, [{ at: 0, value: "0" }, { at: 100, value: "1" }]);
  assert.deepEqual(o.frames, [0, 100]);
  assert.match(o.css, /^@keyframes rise \{/);
  assert.equal(o.dirty, false);
  const after = await view(page);
  assert.match(after.sel, /Ship calmer interfaces/);
  assert.ok(after.rows.find((r) => r.id === v.rows[rise + 1].id).on);
  assert.ok(after.choices.easings.length > 3 && after.choices.props.includes("opacity") === false);
  // the page still shows its outline and the name tag
  await frames(f, 3);
  assert.equal(await f.evaluate(() => !document.querySelector("b42-review").shadowRoot.querySelector(".m-tag").hidden), true);
  assert.deepEqual(errors, []);
  await page.close();
});

// Caught 2026-11-25: grouping what plays in a state split the unused keyframes' list and lost some.
test("hosted: a page too large to look at whole says so, lists what plays past where the look stopped, and calls no keyframes unused", async () => {
  // 4,100 elements ahead of everything that moves, and keyframes an element at the end played
  // once and is done with (nothing holds its last frame: the page no longer lists it as playing).
  const { page, errors, v } = await open({ before: `(async () => {
    const st = document.createElement("style");
    st.textContent = "@keyframes blink { to { opacity: 0.5; } } .once { animation: blink 30ms; }";
    document.head.append(st);
    const box = document.createElement("div");
    box.hidden = true;
    box.innerHTML = "<i></i>".repeat(4100);
    document.body.prepend(box);
    const once = document.createElement("p");
    once.className = "once";
    once.textContent = "Played once";
    document.body.append(once);
    await Promise.all(once.getAnimations().map((a) => a.finished));
  })()` });
  assert.equal(v.partial, true);
  const under = (group) => {
    const i = v.rows.findIndex((r) => r.group === group);
    const n = v.rows.slice(i + 1).findIndex((r) => r.group);
    return i < 0 ? [] : v.rows.slice(i + 1, n < 0 ? undefined : i + 1 + n).filter((r) => !r.sub).map((r) => r.text);
  };
  // What plays now is listed with its element, wherever in the page it is.
  for (const nm of ["spin", "pulse", "rise", "card-in"]) assert.ok(under("Animations").includes(nm), `${nm} in ${under("Animations")}`);
  assert.equal(v.rows.find((r) => r.text === "spin").running, true);
  // What was not seen to play may play further down: it is not called unused.
  assert.equal(v.rows.some((r) => r.group === "Unused"), false, "nothing is called unused");
  assert.deepEqual(under("Not seen playing").sort(), ["blink", "wiggle"]);
  // A row past where the look stopped opens as any other.
  await act(page, { type: "row", id: rowId(v, "spin") });
  const o = (await view(page, "v.open && v.open.name === 'spin'")).open;
  assert.equal(o.timing.duration, 900);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: each act changes the page and the next view; undo takes it back", async () => {
  const { page, f, errors, v } = await open();
  await act(page, { type: "row", id: v.rows[v.rows.findIndex((r) => r.text === "rise") + 2].id }); // the paragraph's rise
  await view(page, "v.open && v.open.name === 'rise'");
  // a duration typed: shown at once, one undo step when done
  await act(page, { type: "timing", what: "duration", value: "9", done: false });
  await act(page, { type: "timing", what: "duration", value: "900", done: false });
  await act(page, { type: "timing", what: "duration", value: "900", done: true });
  let w = await view(page, "v.open.timing.duration === 900 && v.undo");
  // (timing belongs to the element: its animation is written, not the keyframes)
  const css = await adopted(f);
  assert.match(css, /animation: 900ms cubic-bezier\(0\.2, 0\.8, 0\.2, 1\) 120ms 1 normal both running rise;/);
  assert.match(css, /section\.hero|body > section/);
  assert.doesNotMatch(css, /@keyframes/);
  assert.equal(w.open.dirty, true);
  // a choice of the "more" sheet
  await act(page, { type: "timing", what: "direction", value: "alternate", done: true });
  await view(page, "v.open.timing.direction === 'alternate'");
  assert.match(await adopted(f), /alternate/);
  // a keyframe grabbed, dragged and let go: one undo step
  await act(page, { type: "select", key: { at: 100, prop: "opacity" }, grab: true });
  for (const to of [95, 85, 75, 60]) await act(page, { type: "drag", to });
  await act(page, { type: "drop" });
  w = await view(page, "v.open.key && v.open.key.at === 60");
  assert.deepEqual(w.open.lanes.find((l) => l.prop === "opacity").keys.filter((k) => !k.implied).map((k) => k.at), [0, 60]);
  assert.match(await adopted(f), /@keyframes rise \{[^]*?60% \{ opacity: 1; \}/);
  // its value
  await act(page, { type: "key", what: "val", value: "0.6", done: true });
  await view(page, "v.open.key && v.open.key.value === '0.6'");
  assert.match(await adopted(f), /60% \{ opacity: 0\.6; \}/);
  // a lane added, a keyframe added where it was pressed twice
  await act(page, { type: "addLane", prop: "scale" });
  w = await view(page, "v.open.lanes.some((l) => l.prop === 'scale')");
  assert.equal(w.choices.props.includes("scale"), false);
  await act(page, { type: "addKey", prop: "scale", at: 50 });
  await view(page, "v.open.lanes.find((l) => l.prop === 'scale').keys.length === 3");
  await act(page, { type: "removeKey" });
  await view(page, "v.open.lanes.find((l) => l.prop === 'scale').keys.length === 2");
  // something that is not a property: the line says so
  await act(page, { type: "addLane", prop: "nonsense" });
  assert.match((await view(page, "v.msg !== ''")).msg, /nonsense is not a property/);
  // the keyframes as text: what is not keyframes is said, and dropped once the field is left
  await act(page, { type: "view", view: "css" });
  await view(page, "v.view === 'css'");
  await act(page, { type: "css", text: "@keyframes rise { from { opacity: 0 } to { opacity: banana } }", done: false });
  assert.match((await view(page, "v.open.cssError !== ''")).open.cssError, /Not a value for opacity/);
  await act(page, { type: "css", text: "@keyframes rise { from { opacity: 0.2 } to { opacity: 1 } }", done: true });
  w = await view(page, "v.open.cssError === '' && /20%|0\\.2/.test(v.open.css)");
  assert.deepEqual(w.open.lanes.map((l) => l.prop), ["opacity"]);
  // speed, loop, show only this one
  await act(page, { type: "rate", rate: 0.25 });
  await act(page, { type: "loop", on: true });
  await act(page, { type: "isolate", on: true });
  w = await view(page, "v.rate === 0.25 && v.loop && v.isolate");
  assert.match(await adopted(f), /visibility: hidden !important/);
  await act(page, { type: "isolate", on: false });
  // undo all the way: the page's own animation again; redo once
  for (let i = 0; i < 12; i++) await act(page, { type: "undo" });
  w = await view(page, "!v.undo && v.redo");
  assert.equal(w.open.timing.duration, 700);
  assert.doesNotMatch(await adopted(f), /rise/);
  await act(page, { type: "redo" });
  assert.equal((await view(page, "v.open.timing.duration === 900")).open.dirty, true);
  // put back as the page has it
  await act(page, { type: "discard" });
  assert.equal((await view(page, "v.open.timing.duration === 700")).open.dirty, false);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: play moves the playhead in the views; seek and step stop it at a frame", async () => {
  const { page, f, errors, v } = await open();
  await act(page, { type: "row", id: rowId(v, "card-in") });
  await view(page, "v.open && v.open.name === 'card-in'");
  await act(page, { type: "seek", p: 0.5 });
  assert.equal((await view(page, "v.clock.pos !== null && Math.abs(v.clock.pos - 0.5) < 0.01")).clock.playing, false);
  await act(page, { type: "step", by: 0.1 });
  await view(page, "Math.abs(v.clock.pos - 0.6) < 0.01");
  // A quarter of the speed: what is left of card-in (200ms) plays for 800ms, so a loaded machine
  // still draws several frames of it.
  await act(page, { type: "rate", rate: 0.25 });
  await view(page, "v.rate === 0.25");
  const n = await views(page);
  await act(page, { type: "play" });
  // (Any view since: the last one may already say it ended, on a machine that polls slowly.)
  await page.waitForFunction((k) => window.__harness.panel.filter((m) => m.panel === "motion" && m.view).slice(k).some((m) => m.view.clock.playing), n);
  const end = await view(page, "!v.clock.playing && v.clock.pos > 0.99", 4000);
  // one view a frame at most, each with the playhead where the page had it
  const sent = await views(page);
  assert.ok(sent - n > 3, `${sent - n} views while it played`);
  // Nothing new to say about the playhead: nothing is sent for it. (The list may still have
  // something new: the page's frame-by-frame bar is listed once it has been seen to move for a
  // while, which on a loaded machine can be now. Such a view says it, and the same clock.)
  await frames(f, 6);
  const after = await page.evaluate((k) => window.__harness.panel.filter((m) => m.panel === "motion" && m.view).slice(k).map((m) => m.view), sent - 1);
  for (let i = 1; i < after.length; i++) {
    const { clock: _, ...before } = after[i - 1], { clock, ...now } = after[i];
    assert.deepEqual(clock, end.clock, "the playhead stays where it ended");
    assert.notDeepEqual(now, before, `view ${i} after the end says nothing new`);
  }
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a frame that only moved the playhead sends the clock and nothing else; a host that asks gets the whole view again", async () => {
  const { page, f, errors, v } = await open();
  await act(page, { type: "row", id: rowId(v, "card-in") });
  await view(page, "v.open && v.open.name === 'card-in'");
  await act(page, { type: "rate", rate: 0.25 });
  await view(page, "v.rate === 0.25");
  await act(page, { type: "seek", p: 0 });
  await view(page, "v.clock.pos !== null && v.clock.pos < 0.01");
  const raw = () => page.evaluate(() => window.__harness.panel.filter((m) => m.panel === "motion" && m.view).map((m) => ({ part: m.part ? Object.keys(m.part) : null, pos: m.view.clock.pos, bytes: JSON.stringify(m.part ?? m.view).length })));
  const n = (await raw()).length;
  await act(page, { type: "play" });
  await view(page, "!v.clock.playing && v.clock.pos > 0.99", 4000);
  const played = (await raw()).slice(n);
  // (The list may have something new once, as in the test above: every other message is the clock's.)
  const clocks = played.filter((m) => m.part && m.part.join() === "clock");
  assert.ok(clocks.length > 3 && clocks.length >= played.length - 2, `${clocks.length} of ${played.length} messages were the clock alone: ${JSON.stringify(played.map((m) => m.part))}`);
  assert.ok(clocks.every((m) => m.bytes < 100), `a clock is small: ${clocks.map((m) => m.bytes)}`);
  // The view the host has put together from them is the one the overlay has.
  const whole = await view(page);
  // A host that lost its view asks: the whole one comes, the same.
  const before = (await raw()).length;
  await act(page, { type: "whole" });
  await page.waitForFunction((k) => window.__harness.panel.filter((m) => m.panel === "motion" && m.view).length > k, before);
  const again = await page.evaluate(() => window.__harness.panel.filter((m) => m.panel === "motion" && m.view).at(-1));
  assert.equal(again.part, undefined, "the whole view, not a part of it");
  assert.deepEqual(again.view, whole);
  // And a host that has none (as one that just started) asks by itself on the first part.
  await page.evaluate(() => (window.__harness.panel.length = 0));
  await act(page, { type: "seek", p: 0.3 });
  const got = await view(page, "Math.abs(v.clock.pos - 0.3) < 0.01");
  assert.deepEqual({ ...got, clock: null }, { ...whole, clock: null });
  assert.deepEqual(errors, []);
  await page.close();
});

// Caught 2026-11-25: every view read the page's styles again, at each key typed in the note too.
test("hosted: a keystroke in the note and a step of a keyframe's drag send only what they changed, and read nothing of the page for the list", async () => {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The module is put on the page (two lines more, which run after the overlay's own), so that
  // the list motion mode keeps can be seen to be the one it kept.
  const withMotion = build('import * as Motion from "./motion/api.js";\nwindow.__motion = Motion;');
  await page.route("**/overlay.js", (route) => route.fulfill({ contentType: "text/javascript", body: withMotion }));
  await page.goto(`${base}/?delay=150&page=motion`);
  const f = await pageFrame(page);
  await page.evaluate(() => window.__harness.hostDocks(["motion"]));
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "motion" }));
  // (The page's bar that a script moves is listed once it has been seen to move: wait for it, so
  // that the list has nothing new to say while the messages are counted.)
  const v = await view(page, "v.on && v.rows.some((r) => r.kind === 'frames')", 5000);
  await act(page, { type: "row", id: v.rows[v.rows.findIndex((r) => r.text === "rise") + 2].id }); // the paragraph's rise
  await view(page, "v.open && v.open.name === 'rise'");
  // (An edit first: the row has its dot already, so the drag below changes nothing in the list.)
  await act(page, { type: "timing", what: "duration", value: "900", done: true });
  const before = await view(page, "v.open.timing.duration === 900 && v.undo && v.rows.some((r) => r.sub && r.dirty)");
  // (And the playhead stopped: a playing one is a clock in every frame, counted in the test above.)
  await act(page, { type: "seek", p: 0.5 });
  await view(page, "!v.clock.playing && v.clock.pos !== null && Math.abs(v.clock.pos - 0.5) < 0.01");
  await frames(f, 3);
  /** Each message since the `n`th: the fields it carried (null: a whole view) and its size. */
  const since = (n) => page.evaluate((k) => window.__harness.panel.filter((m) => m.panel === "motion" && m.view).slice(k).map((m) => ({ part: m.part ? Object.keys(m.part).sort().join() : null, bytes: JSON.stringify(m.part ?? m.view).length })), n);
  // What the list costs to make is read from the page: a computed style for a row's timing, a
  // look at the siblings for its path. Both are counted here, and the list itself is watched.
  await f.evaluate(() => {
    const real = window.getComputedStyle;
    window.getComputedStyle = function (...a) {
      window.__styles++;
      return real.apply(this, a);
    };
    const kids = Object.getOwnPropertyDescriptor(Element.prototype, "children");
    // (Of the page's elements: the layer counts its own boxes in its shadow root when it draws.)
    Object.defineProperty(Element.prototype, "children", { ...kids, get() {
      if (this.getRootNode() === document) window.__siblings++;
      return kids.get.call(this);
    } });
    window.__styles = window.__siblings = 0;
    window.__list = window.__motion.debug.M.list;
  });
  const read = () => f.evaluate(() => {
    const out = { styles: window.__styles, siblings: window.__siblings, listKept: !!window.__list && window.__motion.debug.M.list === window.__list };
    window.__styles = window.__siblings = 0;
    return out;
  });
  // The note, a key at a time: each view is the note's words and nothing else.
  let n = await views(page);
  for (const text of ["s", "sl", "slo", "slow", "slowe", "slower"]) {
    await act(page, { type: "note", text });
    await view(page, `v.note === ${JSON.stringify(text)}`);
  }
  await frames(f, 2);
  const typed = await since(n), typing = await read();
  assert.deepEqual(typed.map((m) => m.part), Array(6).fill("note"), `six keystrokes sent ${JSON.stringify(typed)}`);
  assert.ok(typed.every((m) => m.bytes < 40), `a keystroke is small: ${typed.map((m) => m.bytes)}`);
  assert.deepEqual(typing, { styles: 0, siblings: 0, listKept: true }, "typing the note reads nothing of the page, and the list is the one kept");
  // A keyframe grabbed and dragged: each step is what is open (its lanes, its text) and the
  // playhead, never the list, the choices or anything else.
  await act(page, { type: "select", key: { at: 100, prop: "opacity" }, grab: true });
  await view(page, "v.open.key && v.open.key.at === 100");
  await frames(f, 2);
  await read();
  n = await views(page);
  for (const to of [95, 85, 75, 60]) {
    await act(page, { type: "drag", to });
    await view(page, `v.open.key && v.open.key.at === ${to}`);
  }
  await frames(f, 2);
  const dragged = await since(n), dragging = await read();
  assert.equal(dragged.length, 4);
  // (The first step makes the keyframes unsent: the dot on the animation's own row, and so the
  // list, once. The list is still the one read from the page before: see the reads below.)
  assert.ok(dragged.every((m, i) => m.part === "open" || m.part === "clock,open" || (i === 0 && m.part === "clock,open,rows")), `four steps sent ${JSON.stringify(dragged)}`);
  assert.deepEqual(dragging, { styles: 0, siblings: 0, listKept: true }, "a step of the drag reads nothing of the page for the list, and the list is the one kept");
  // Let go, the page is looked at again (one undo step: commit), and the list is made again. A
  // list that says what it said is not sent again; one that says something new is (the dot of
  // the keyframes now unsent, an animation that has stopped playing since the last look).
  const held = (await view(page)).rows;
  n = await views(page);
  await act(page, { type: "drop" });
  await f.waitForFunction(() => window.__motion.debug.M.list !== window.__list);
  await frames(f, 3);
  const dropped = await since(n), now = (await view(page)).rows;
  assert.ok(dropped.every((m) => m.part !== null), `letting go sent ${JSON.stringify(dropped)}`);
  if (dropped.some((m) => m.part.split(",").includes("rows"))) assert.notDeepEqual(now, held, "a list sent again says something new");
  else assert.deepEqual(now, held);
  const plain = (rows) => rows.map(({ dirty: _, running: __, ...r }) => r);
  assert.deepEqual(plain(now), plain(before.rows));
  // And what says the same in every view went once: after the first view the choices came again
  // only for the animation opened (the properties it does not set yet are what they offer).
  const all = await since(0);
  assert.equal(all.filter((m) => m.part === null).length, 1, "one whole view");
  assert.ok(all.filter((m) => m.part && m.part.split(",").includes("choices")).length <= 1, `the choices went ${JSON.stringify(all.map((m) => m.part))}`);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: while it plays, the open element is not searched for in the page: it is the selection", async () => {
  const { page, f, errors, v } = await open();
  await act(page, { type: "row", id: rowId(v, "card-in") });
  await view(page, "v.open && v.open.name === 'card-in'");
  await act(page, { type: "rate", rate: 0.25 });
  await view(page, "v.rate === 0.25");
  await act(page, { type: "seek", p: 0 });
  await view(page, "v.clock.pos !== null && v.clock.pos < 0.01");
  await f.evaluate(() => {
    const real = Document.prototype.querySelector;
    window.__finds = 0;
    Document.prototype.querySelector = function (...a) {
      window.__finds++;
      return real.apply(this, a);
    };
    window.__frames = 0;
    const tick = () => (window.__frames++, requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  });
  const n = await views(page);
  await act(page, { type: "play" });
  await view(page, "!v.clock.playing && v.clock.pos > 0.99", 4000);
  const { finds, count } = await f.evaluate(() => ({ finds: window.__finds, count: window.__frames }));
  assert.ok((await views(page)) - n > 3 && count > 3, `${count} frames`);
  assert.ok(finds <= 4, `${finds} searches of the page in ${count} frames`);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a row says the reviewer's edits of its element after the page put another element before it", async () => {
  const { page, f, errors, v } = await open();
  // The page changes after the list was read: the spinner is no longer its parent's first <i>,
  // so the path its edits are kept under is another than the one the list was read with.
  await f.evaluate(() => document.querySelector(".sync").prepend(document.createElement("i")));
  await frames(f, 3);
  await act(page, { type: "row", id: rowId(v, "spin") });
  await view(page, "v.open && v.open.name === 'spin'");
  await act(page, { type: "timing", what: "duration", value: "2000", done: false });
  const now = await view(page, "v.open.timing.duration === 2000");
  const row = now.rows.find((r) => r.text === "spin" && !r.sub);
  assert.deepEqual({ on: row.on, dirty: row.dirty, duration: row.duration }, { on: true, dirty: true, duration: 2000 });
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a new animation, named in the dock; Esc steps back to notes mode", async () => {
  const { page, f, errors } = await open();
  const b = await f.locator(".card h3").first().boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  let w = await view(page, "v.sel && !v.open");
  assert.match(w.sel, /Review/);
  assert.ok(w.names.includes("wiggle"));
  await act(page, { type: "new" });
  w = await view(page, "v.open && v.open.renamable");
  assert.equal(w.open.removable, true);
  await act(page, { type: "name", value: "nudge", done: true });
  await view(page, "v.open.name === 'nudge'");
  assert.match(await adopted(f), /@keyframes nudge/);
  await act(page, { type: "select", key: { at: 0, prop: null } });
  await view(page, "v.open.key && v.open.key.prop === null");
  await act(page, { type: "escape" });
  await view(page, "v.open && !v.open.key");
  await act(page, { type: "escape" });
  await view(page, "!v.open && !v.sel");
  await act(page, { type: "escape" });
  await page.waitForFunction(() => window.__harness.mode === "notes");
  assert.equal((await view(page, "!v.on")).rows.length, 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: the note's words and Send make one note; the note field is the overlay's", async () => {
  const { page, f, errors, v } = await open({ delay: 700 });
  await act(page, { type: "row", id: v.rows[v.rows.findIndex((r) => r.text === "rise") + 2].id });
  await view(page, "v.open && v.open.name === 'rise'");
  await act(page, { type: "timing", what: "duration", value: "900", done: true });
  await act(page, { type: "note", text: "calm" });
  await act(page, { type: "note", text: "calmer" });
  assert.equal((await view(page, "v.note === 'calmer'")).note, "calmer");
  // the words are in the draft the host keeps
  await page.waitForFunction(() => window.__harness.draft?.motion?.note === "calmer");
  await act(page, { type: "send", background: true });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const note = await page.evaluate(() => window.__harness.notes[0]);
  assert.equal(note.text, "calmer");
  assert.equal(note.lane, "bg");
  assert.equal(note.motion.name, "rise");
  assert.deepEqual(note.motion.changes, [{ prop: "duration", from: "700ms", to: "900ms" }]);
  const w = await view(page, "v.note === '' && /^Sent/.test(v.status)");
  assert.equal(w.status, "Sent · preview stays until note 1 is done");
  // nothing more to send: the line says why, and no second note goes
  await act(page, { type: "send", background: false });
  assert.match((await view(page, "v.msg !== ''")).msg, /Nothing to send yet/);
  await frames(f, 4);
  assert.equal(await page.evaluate(() => window.__harness.notes.length), 1);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: after a reload the view comes again, with the unsent edits and words; resend asks for it", async () => {
  const { page, errors, v } = await open();
  await act(page, { type: "row", id: v.rows[v.rows.findIndex((r) => r.text === "rise") + 2].id });
  await view(page, "v.open && v.open.name === 'rise'");
  await act(page, { type: "timing", what: "duration", value: "1200", done: true });
  await act(page, { type: "note", text: "slower" });
  await page.waitForFunction(() => window.__harness.draft?.motion?.note === "slower");
  await page.evaluate(() => (window.__harness.panel.length = 0));
  await page.evaluate(() => document.getElementById("page").contentWindow.location.reload());
  const f2 = await pageFrame(page);
  // motion mode comes back by itself; its dock is still the host's, and says what is unsent
  const w = await view(page, "v.on && v.note === 'slower' && v.rows.some((r) => r.sub && r.dirty)", 5000);
  assert.ok(w.rows.length > 0);
  assert.equal(await page.evaluate(() => window.__harness.mode), "motion");
  await f2.waitForFunction(() => document.adoptedStyleSheets.some((s) => [...s.cssRules].some((r) => /1200ms[^;]* rise;/.test(r.cssText))));
  // a host that lost its view asks for it again
  const n = await views(page);
  await act(page, { type: "resend" });
  await page.waitForFunction((k) => window.__harness.panel.filter((m) => m.panel === "motion" && m.view).length > k, n);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: Only this puts the element alone in the middle, a small one enlarged; go steps through what moves", async () => {
  const { page, f, errors, v } = await open();
  const box = () => f.evaluate(() => {
    const r = document.querySelector(".spinner").getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, s: new DOMMatrix(getComputedStyle(document.body).transform).a, vw: document.documentElement.clientWidth, vh: document.documentElement.clientHeight, y: scrollY };
  });
  await act(page, { type: "row", id: rowId(v, "spin") });
  await view(page, "v.open && v.open.name === 'spin'");
  const was = await box();
  await act(page, { type: "isolate", on: true });
  await view(page, "v.isolate");
  // the 12px spinner: four times as large, in the middle of the view
  let b = await box();
  assert.ok(Math.abs(b.cx - b.vw / 2) <= 2 && Math.abs(b.cy - b.vh / 2) <= 2, JSON.stringify(b));
  assert.equal(b.s, 4);
  assert.match(await adopted(f), /visibility: hidden !important/);
  // it still plays, and the outline is where it is drawn
  assert.equal((await view(page)).clock.playing, true);
  // the next thing that moves is put there in its place; the one before brings the spinner back
  await act(page, { type: "go", by: 1 });
  const next = await view(page, "v.open && v.open.name !== 'spin'");
  assert.ok(next.rows.some((r) => r.on && r.sub), "the next stop is one element of rise, not the row of its name");
  const mid = await f.evaluate(() => {
    const el = [...document.querySelectorAll(".hero h2, .hero p")].find((x) => getComputedStyle(x).visibility === "visible"), r = el.getBoundingClientRect();
    return { dx: r.left + r.width / 2 - document.documentElement.clientWidth / 2, dy: r.top + r.height / 2 - document.documentElement.clientHeight / 2, spinner: getComputedStyle(document.querySelector(".spinner")).visibility };
  });
  // (rise moves it up 18px: the middle is the middle of the whole motion)
  assert.ok(Math.abs(mid.dx) <= 2 && Math.abs(mid.dy) <= 12, JSON.stringify(mid));
  assert.equal(mid.spinner, "hidden");
  await act(page, { type: "go", by: -1 });
  await view(page, "v.open && v.open.name === 'spin'");
  b = await box();
  assert.ok(Math.abs(b.cx - b.vw / 2) <= 2 && Math.abs(b.cy - b.vh / 2) <= 2, JSON.stringify(b));
  // round at the ends: the one before the first is the last, and it is not keyframes nothing plays
  await act(page, { type: "go", by: -1 });
  const last = await view(page, "v.open && v.open.name !== 'spin'");
  assert.notEqual(last.open.name, "wiggle");
  // off: the page as it was, where it was
  await act(page, { type: "isolate", on: false });
  await view(page, "!v.isolate");
  assert.doesNotMatch(await adopted(f), /transform|overflow|visibility/);
  await act(page, { type: "row", id: rowId(v, "spin") });
  await view(page, "v.open && v.open.name === 'spin'");
  b = await box();
  assert.deepEqual([Math.round(b.cx), Math.round(b.cy), b.s, b.y], [Math.round(was.cx), Math.round(was.cy), 1, was.y]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: Only this shows an element the page has faded out with its parent, and says so; off, it is faded again", async () => {
  const { page, f, errors, v } = await open({ before: `document.querySelector(".sync").style.opacity = "0"` });
  const sync = () => f.evaluate(() => getComputedStyle(document.querySelector(".sync")).opacity);
  await act(page, { type: "row", id: rowId(v, "spin") });
  await view(page, "v.open && v.open.name === 'spin'");
  await act(page, { type: "isolate", on: true });
  assert.match((await view(page, "v.isolate && v.msg !== ''")).msg, /hidden \(a parent at opacity 0\): shown here/);
  assert.equal(await sync(), "1");
  // the view resized: staged again, and what was shown stays shown (read again it is not faded: our doing)
  await page.setViewportSize({ width: 1300, height: 900 });
  await frames(f, 4);
  assert.equal(await sync(), "1");
  assert.equal(await f.evaluate(() => new DOMMatrix(getComputedStyle(document.body).transform).a), 4);
  await act(page, { type: "isolate", on: false });
  await view(page, "!v.isolate");
  assert.equal(await sync(), "0");
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: on the stage the backdrop is the page's until a light or dark one is chosen, and the list's rows outline nothing", async () => {
  const { page, f, errors, v } = await open();
  const bg = () => f.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const own = await bg();
  await act(page, { type: "row", id: rowId(v, "spin") });
  await act(page, { type: "isolate", on: true });
  assert.equal((await view(page, "v.isolate")).backdrop, "light");
  await act(page, { type: "backdrop", value: "dark" });
  await view(page, "v.backdrop === 'dark'");
  assert.equal(await bg(), "rgb(20, 20, 20)");
  // the pointer over another row: its elements are hidden, and are not outlined
  await act(page, { type: "hover", id: rowId(v, "rise") });
  await frames(f, 3);
  assert.equal(await f.evaluate(() => document.querySelector("b42-review").shadowRoot.querySelectorAll(".box.mrow").length), 0);
  await act(page, { type: "backdrop", value: "light" });
  await view(page, "v.backdrop === 'light'");
  assert.equal(await bg(), "rgb(250, 250, 250)");
  // review off (Preview): the page is whole and where it was; back, so is the stage, as it was chosen
  await f.evaluate(() => window.__b42.receive({ type: "enabled", enabled: false }));
  assert.deepEqual(await f.evaluate(() => [getComputedStyle(document.body).backgroundColor, getComputedStyle(document.body).transform, getComputedStyle(document.querySelector(".hero")).visibility]), [own, "none", "visible"]);
  await f.evaluate(() => window.__b42.receive({ type: "enabled", enabled: true }));
  await view(page, "v.on && v.isolate");
  assert.equal(await f.evaluate(() => getComputedStyle(document.querySelector(".hero")).visibility), "hidden");
  // off: the page's own again, and the next time it is the page's until chosen
  await act(page, { type: "isolate", on: false });
  await view(page, "!v.isolate");
  assert.equal(await bg(), own);
  await frames(f, 3);
  assert.equal(await f.evaluate(() => document.querySelector("b42-review").shadowRoot.querySelectorAll(".box.mrow").length), 2);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: where the keyframes do not say how a property starts, its lane has the element's own value as an implied key", async () => {
  const { page, errors, v } = await open();
  await act(page, { type: "row", id: rowId(v, "spin") });
  const o = (await view(page, "v.open && v.open.name === 'spin'")).open;
  // @keyframes spin { to { rotate: 360deg } }
  assert.deepEqual(o.lanes.map((l) => [l.prop, l.keys.map((k) => [k.at, !!k.implied])]), [["rotate", [[0, true], [100, false]]]]);
  assert.match(o.lanes[0].keys[0].value, /none|0deg/);
  assert.equal(o.lanes[0].eases.length, 1);
  assert.deepEqual(o.frames, [100]);
  assert.doesNotMatch(o.css, /\s0%/);
  // a keyframe added there is one of the keyframes: no longer implied
  await act(page, { type: "addKey", prop: "rotate", at: 0 });
  const w = (await view(page, "v.open.frames.length === 2")).open;
  assert.deepEqual(w.lanes[0].keys.map((k) => [k.at, !!k.implied]), [[0, false], [100, false]]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: keyframes a rule plays in a state are not unused; a scroll-driven animation is sought without an error; a transition nothing explains says so", async () => {
  const { page, f, errors, v } = await open({ before: `
    const s = document.createElement("style");
    s.textContent = ":root { --shake: wiggle 1s infinite; } .cards:hover .card h3 { animation: var(--shake); } @keyframes grow { from { scale: 0.5 } to { scale: 1 } } .ghost { animation: grow linear both; animation-timeline: view(); } nav { transition: opacity 300ms; }";
    document.head.appendChild(s);
    document.querySelector(".ghost").classList.add("ghost");
  ` });
  const names = v.rows.map((r) => (r.group ? `#${r.group}` : `${r.text}|${r.aside}`));
  assert.ok(names.includes("#Not playing now") && names.includes("wiggle|.cards:hover .card h3"), names.join(" "));
  assert.ok(!names.includes("#Unused"), names.join(" "));
  await act(page, { type: "row", id: rowId(v, "grow") });
  await view(page, "v.open && v.open.name === 'grow'");
  await act(page, { type: "seek", p: 0.5 });
  await frames(f, 3);
  assert.ok(Math.abs(await f.evaluate(() => +getComputedStyle(document.querySelector(".ghost")).scale) - 0.75) < 0.02);
  // the nav's opacity transition: no rule of the page says what changes it
  await act(page, { type: "row", id: v.rows.find((r) => r.kind === "transition" && r.aside === "opacity").id });
  await view(page, "v.open && v.open.kind === 'transition'");
  await act(page, { type: "play" });
  assert.match((await view(page, "v.msg !== ''")).msg, /Nothing in the page’s CSS says what changes this/);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: elements that change the same way are one row of the list, named by the rule that says so, with the elements under it", async () => {
  const { page, errors, v } = await open({ before: `
    const s = document.createElement("style");
    s.textContent = ".card h3, .card p { transition: color 200ms linear; } .card:hover h3 { color: red; }";
    document.head.appendChild(s);
  ` });
  const i = v.rows.findIndex((r) => r.text === ".card h3, .card p");
  assert.ok(i > 0, v.rows.map((r) => r.group || r.text).join(" | "));
  assert.equal(v.rows[i].aside, "6 elements · color");
  assert.equal(v.rows[i].duration, 200);
  assert.deepEqual(v.rows.slice(i + 1, i + 7).map((r) => [r.kind, r.sub]), Array(6).fill(["transition", true]));
  assert.equal(v.rows[i + 6].last, true);
  // the row of the rule opens its first element; the row of that element is the one that is on
  await act(page, { type: "row", id: v.rows[i].id });
  const w = await view(page, "v.open && v.open.kind === 'transition'");
  assert.deepEqual(w.rows.filter((r) => r.on).map((r) => r.id), [v.rows[i + 1].id]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a transition's states are found in the page's rules (a class a script adds, hover, a rule inside another), and its timing is changed, sent and undone", async () => {
  const { page, f, errors, v } = await open({ before: `
    const s = document.createElement("style");
    s.textContent = ".hero { transition: opacity 300ms ease 50ms, translate 300ms ease 50ms; } .hero.away { opacity: 0.2; translate: 0 40px; }"
      + " .cta { transition: scale 200ms linear; &:hover { @media (min-width: 1px) { scale: 1.1; } } &:active { scale: 0.9; } }";
    document.head.appendChild(s);
  ` });
  // a class the page's script would add: both ends are read, though nothing switches it here
  await act(page, { type: "row", id: v.rows.find((r) => r.kind === "transition" && r.aside === "opacity, translate").id });
  let o = (await view(page, "v.open && v.open.kind === 'transition'")).open;
  assert.deepEqual(o.states, [".away"]);
  assert.equal(o.state, ".away");
  assert.equal(o.readOnly, true);
  assert.equal(o.timed, true);
  assert.deepEqual(o.timing, { duration: 300, delay: 50, easing: "ease", count: "1", direction: "normal", fill: "none" });
  assert.equal(o.T, 350);
  const op = o.lanes.find((l) => l.prop === "opacity");
  assert.deepEqual(op.keys.map((k) => k.value), ["1", "0.2"]);
  // Play switches the state on: the page goes there
  await act(page, { type: "play" });
  await f.waitForFunction(() => +getComputedStyle(document.querySelector(".hero")).opacity < 0.25);
  await act(page, { type: "play" });
  // slower, for every property: the page's rule is written over, the row says it is changed, undo takes it back
  await act(page, { type: "timing", what: "duration", value: "900", done: true });
  let w = await view(page, "v.open.timing.duration === 900 && v.open.dirty");
  assert.equal(w.open.T, 950);
  assert.equal(w.undo, true);
  assert.match(await adopted(f), /transition: opacity 900ms( ease)? 50ms, translate 900ms( ease)? 50ms/);
  assert.match(w.open.css, /opacity 900ms ease 50ms/);
  await act(page, { type: "undo" });
  w = await view(page, "v.open.timing.duration === 300 && !v.open.dirty");
  assert.doesNotMatch(await adopted(f), /transition:/);
  await act(page, { type: "redo" });
  await view(page, "v.open.timing.duration === 900");
  // sent: the note says what it was, what it is, and what switches it; the rule stays as a preview
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const note = await page.evaluate(() => window.__harness.notes[0]);
  assert.equal(note.motion.kind, "transition");
  assert.match(note.prompt, /Transition edit on .*Make it real in the code[\s\S]*transition: opacity 900ms ease 50ms, translate 900ms ease 50ms;[\s\S]*It was: transition: opacity 300ms/);
  assert.equal(note.motion.current, "transition: opacity 300ms ease 50ms, translate 300ms ease 50ms");
  assert.equal(note.motion.next, "transition: opacity 900ms ease 50ms, translate 900ms ease 50ms");
  assert.match(note.motion.state, /^\.away: opacity 1 → 0\.2; translate /);
  w = await view(page, "v.open && !v.open.dirty && v.open.timing.duration === 900");
  assert.match(await adopted(f), /transition: opacity 900ms/);
  // hover and active, each in a rule written inside the element's own: two states, hover first
  await act(page, { type: "row", id: v.rows.find((r) => r.kind === "transition" && r.aside === "scale").id });
  o = (await view(page, "v.open && v.open.states.length === 2")).open;
  assert.deepEqual(o.states, ["hover", "active"]);
  assert.deepEqual(o.lanes.find((l) => l.prop === "scale").keys.map((k) => k.value), ["none", "1.1"]);
  await act(page, { type: "state", value: "active" });
  o = (await view(page, "v.open.state === 'active'")).open;
  assert.deepEqual(o.lanes.find((l) => l.prop === "scale").keys.map((k) => k.value), ["none", "0.9"]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: what moves beside the open animation is its score, each with its delay; together starts them all again; a script's animation is written out as its call", async () => {
  const { page, f, errors, v } = await open();
  // the three cards come in one after another: 300, 390 and 480ms late
  const cards = v.rows.findIndex((r) => r.text === "card-in");
  await act(page, { type: "row", id: v.rows[cards + 2].id });
  let o = (await view(page, "v.open && v.open.name === 'card-in'")).open;
  assert.deepEqual(o.score.map((s) => [s.name, s.delay, s.duration, s.on]), [["card-in", 300, 500, false], ["card-in", 390, 500, true], ["card-in", 480, 500, false]]);
  assert.deepEqual(o.score.map((s) => s.id), v.rows.slice(cards + 1, cards + 4).map((r) => r.id));
  // its delay changed here is its bar's
  await act(page, { type: "timing", what: "delay", value: "900", done: true });
  o = (await view(page, "v.open.timing.delay === 900")).open;
  assert.deepEqual(o.score.map((s) => s.delay), [300, 900, 480]);
  // together: all three run again from the start
  await frames(f, 2);
  await act(page, { type: "together" });
  await f.waitForFunction(() => [...document.querySelectorAll(".card")].every((c) => c.getAnimations().some((a) => a.animationName === "card-in" && a.playState === "running" && a.currentTime < 400)));
  // the spinner moves alone in its parent
  await act(page, { type: "row", id: rowId(v, "spin") });
  assert.deepEqual((await view(page, "v.open && v.open.name === 'spin'")).open.score, []);
  // a script's animation, as code
  await act(page, { type: "row", id: rowId(v, "bob") });
  o = (await view(page, "v.open && v.open.kind === 'script'")).open;
  assert.match(o.css, /element\.animate\(\[\n  \{ offset: 0, translate: "0px" \},\n  \{ offset: 1, translate: "0px -3px" \}\n\], \{ duration: 800, easing: "ease-in-out", iterations: Infinity, direction: "alternate" \}\)$/);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a script's animation is slowed in the animation itself, undone, put back when left unsent, and sent with what it was and is", async () => {
  const { page, f, errors, v } = await open();
  const dur = () => f.evaluate(() => document.querySelector(".badge").getAnimations().find((a) => a.id === "bob").effect.getTiming().duration);
  await act(page, { type: "row", id: rowId(v, "bob") });
  let o = (await view(page, "v.open && v.open.kind === 'script'")).open;
  assert.equal(o.timed, true);
  assert.equal(o.readOnly, false);
  await act(page, { type: "timing", what: "duration", value: "1600", done: true });
  let w = await view(page, "v.open.timing.duration === 1600 && v.open.dirty && v.undo");
  assert.equal(await dur(), 1600);
  assert.match(w.open.css, /duration: 1600/);
  await act(page, { type: "undo" });
  await view(page, "v.open.timing.duration === 800 && !v.open.dirty");
  assert.equal(await dur(), 800);
  // changed and left for something else: the page's script's again
  await act(page, { type: "timing", what: "duration", value: "1600", done: true });
  await view(page, "v.open.timing.duration === 1600");
  await act(page, { type: "row", id: rowId(v, "spin") });
  await view(page, "v.open && v.open.name === 'spin'");
  assert.equal(await dur(), 800);
  // changed and sent
  await act(page, { type: "row", id: rowId(v, "bob") });
  await view(page, "v.open && v.open.kind === 'script'");
  await act(page, { type: "timing", what: "duration", value: "1200", done: true });
  await view(page, "v.open.dirty");
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const note = await page.evaluate(() => window.__harness.notes[0]);
  assert.equal(note.motion.current, "animate(): 800ms ease-in-out, forever, alternate");
  assert.equal(note.motion.next, "animate(): 1200ms ease-in-out, forever, alternate");
  assert.match(note.prompt, /Edit of the script's animation .*find the script that makes it/s);
  assert.equal((await view(page, "v.open && !v.open.dirty")).open.timing.duration, 1200);
  assert.equal(await dur(), 1200);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a delay dragged is a delay typed: every step on the page, one undo step; a transition's properties keep how much later they are; paused in its wait, the clock says where", async () => {
  const { page, f, errors, v } = await open({ before: `
    const s = document.createElement("style");
    s.textContent = ".hero { transition: opacity 300ms ease 50ms, translate 400ms ease 120ms; } .hero.away { opacity: 0.2; translate: 0 40px; }";
    document.head.appendChild(s);
  ` });
  const delay = (sel) => f.evaluate((x) => getComputedStyle(document.querySelector(x)).animationDelay, sel);
  // the paragraph's rise, 120ms late
  await act(page, { type: "row", id: v.rows[v.rows.findIndex((r) => r.text === "rise") + 2].id });
  const o = (await view(page, "v.open && v.open.name === 'rise'")).open;
  assert.equal(o.timing.delay, 120);
  assert.equal(o.T, 700);
  for (const value of ["200", "310", "400"]) {
    await act(page, { type: "timing", what: "delay", value, done: false });
    await view(page, `v.open.timing.delay === ${value}`);
    assert.equal(await delay(".hero p"), `${+value / 1000}s`);
  }
  await act(page, { type: "timing", what: "delay", value: "400", done: true });
  let w = await view(page, "v.undo && v.open.dirty");
  assert.equal(w.open.T, 700, "the timeline is the duration's; the delay comes before it");
  await act(page, { type: "undo" });
  w = await view(page, "v.open.timing.delay === 120 && !v.open.dirty");
  assert.equal(w.undo, false, "the whole drag is one step");
  assert.equal(await delay(".hero p"), "0.12s");
  // paused while it waits: the playhead has a place, in the wait
  await act(page, { type: "timing", what: "delay", value: "2000", done: true });
  await view(page, "v.open.timing.delay === 2000");
  await f.evaluate(() => {
    const a = document.querySelector(".hero p").getAnimations()[0];
    a.currentTime = 500;
    a.pause();
  });
  w = await view(page, "v.clock.wait !== null && !v.clock.playing");
  assert.ok(Math.abs(w.clock.wait - 0.25) < 0.01, String(w.clock.wait));
  await act(page, { type: "discard" });
  // a transition: its delay is the earliest property's, and the others stay as much later
  await act(page, { type: "row", id: v.rows.find((r) => r.kind === "transition" && r.aside === "opacity, translate").id });
  w = await view(page, "v.open && v.open.kind === 'transition'");
  assert.deepEqual([w.open.timing.delay, w.open.T], [50, 520]);
  await act(page, { type: "timing", what: "delay", value: "100", done: false });
  await act(page, { type: "timing", what: "delay", value: "200", done: true });
  w = await view(page, "v.open.timing.delay === 200");
  assert.equal(w.open.T, 670);
  assert.match(await adopted(f), /transition: opacity 300ms( ease)? 200ms, translate 400ms( ease)? 270ms/);
  await act(page, { type: "discard" });
  await view(page, "v.open.timing.delay === 50 && !v.open.dirty");
  // a script's
  await act(page, { type: "row", id: rowId(v, "bob") });
  await view(page, "v.open && v.open.kind === 'script'");
  await act(page, { type: "timing", what: "delay", value: "150", done: true });
  await view(page, "v.open.timing.delay === 150 && v.open.dirty");
  assert.equal(await f.evaluate(() => document.querySelector(".badge").getAnimations().find((a) => a.id === "bob").effect.getTiming().delay), 150);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a bar of the score dragged is that element's delay, though another is open: its row is unsent, one undo step, and opened it is sent as changed", async () => {
  const { page, f, errors, v } = await open();
  const delays = () => f.evaluate(() => [...document.querySelectorAll(".card")].map((c) => getComputedStyle(c).animationDelay).join());
  const cards = v.rows.findIndex((r) => r.text === "card-in");
  const third = v.rows[cards + 3].id;
  await act(page, { type: "row", id: v.rows[cards + 2].id });
  await view(page, "v.open && v.open.name === 'card-in' && v.open.score.length === 3");
  await act(page, { type: "stagger", id: third, value: 550, done: false });
  await view(page, "v.open.score[2].delay === 550");
  await act(page, { type: "stagger", id: third, value: 700, done: false });
  await act(page, { type: "stagger", id: third, value: 700, done: true });
  let w = await view(page, "v.open.score[2].delay === 700 && v.undo");
  assert.equal(await delays(), "0.3s,0.39s,0.7s");
  assert.equal(w.open.dirty, false, "what is open is as it was");
  assert.deepEqual(w.rows.filter((r) => r.dirty).map((r) => r.id), [third]);
  // the open one's own bar is its Delay
  await act(page, { type: "stagger", id: v.rows[cards + 2].id, value: 500, done: true });
  w = await view(page, "v.open.timing.delay === 500 && v.open.dirty");
  await act(page, { type: "undo" });
  await view(page, "v.open.timing.delay === 390 && v.open.score[2].delay === 700");
  await act(page, { type: "undo" });
  w = await view(page, "v.open.score[2].delay === 480");
  assert.equal(w.undo, false);
  assert.equal(await delays(), "0.3s,0.39s,0.48s");
  // what is not one of them changes nothing
  await act(page, { type: "stagger", id: rowId(v, "spin"), value: 999, done: true });
  await act(page, { type: "redo" });
  await view(page, "v.open.score[2].delay === 700");
  // opened, it is sent with what it was and is
  await act(page, { type: "row", id: third });
  await view(page, "v.open.timing.delay === 700 && v.open.dirty");
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  assert.deepEqual((await page.evaluate(() => window.__harness.notes[0])).motion.changes, [{ prop: "delay", from: "480ms", to: "700ms" }]);
  assert.deepEqual(errors, []);
  await page.close();
});

// Caught 2026-11-25: a round of 628 ms was read as 200.
test("hosted: what a script moves frame by frame opens: it is watched while it is open, said in words, and sent with what was seen", async () => {
  const { page, f, errors } = await open({ before: `(() => {
    const el = document.createElement("div");
    el.className = "orbit";
    el.textContent = "Orbit";
    document.body.append(el);
    (function step(t) {
      el.style.transform = "translate3d(" + 20 * Math.sin(t / 100) + "px, 3px, 0px)";
      el.style.setProperty("--turn", String(Math.floor(t / 50) % 4));
      requestAnimationFrame(step);
    })(0);
  })()` });
  let v = await view(page, "v.rows.filter((r) => r.kind === 'frames').length === 2", 5000);
  const orbit = v.rows.find((r) => r.kind === "frames" && r.text === "Orbit");
  assert.equal(orbit.off, false);
  // Each time the element's inline style is read, and each computed style, is counted.
  await f.evaluate(() => {
    const el = document.querySelector(".orbit"), style = el.style, real = window.getComputedStyle;
    window.__reads = window.__styles = 0;
    const get = CSSStyleDeclaration.prototype.getPropertyValue;
    CSSStyleDeclaration.prototype.getPropertyValue = function (p) {
      if (this === style) window.__reads++;
      return get.call(this, p);
    };
    window.getComputedStyle = function (...a) {
      window.__styles++;
      return real.apply(this, a);
    };
  });
  await act(page, { type: "row", id: orbit.id });
  v = await view(page, "v.open && v.open.kind === 'frames'");
  assert.equal(v.open.readOnly, true);
  assert.deepEqual(v.open.lanes, []);
  assert.equal(v.open.seen.watching, true);
  assert.equal(v.rows.find((r) => r.id === orbit.id).on, true);
  // Watched for a second and as long as it takes: what changes, from where to where, and its round.
  await f.evaluate(() => (window.__styles = 0));
  await act(page, { type: "note", text: "slower" });
  v = await view(page, "v.open && v.open.seen.cycle !== null && !v.open.seen.watching", 11000);
  assert.equal(await f.evaluate(() => window.__styles), 0, "watching it and typing read no computed style");
  const seen = Object.fromEntries(v.open.seen.props.map((p) => [p.prop, p.range]));
  assert.deepEqual(Object.keys(seen).sort(), ["--turn", "transform"]);
  const m = /^translate3d\((-?[\d.]+)…([\d.]+)px, 3px, 0px\)$/.exec(seen.transform);
  assert.ok(m && +m[1] < -18 && +m[2] > 18, seen.transform);
  assert.equal(seen["--turn"], "0…3");
  assert.ok(v.open.seen.cycle >= 590 && v.open.seen.cycle <= 670, `a round of 628ms was read as ${v.open.seen.cycle}`);
  assert.ok(v.open.seen.over >= 1000);
  // It is over: nothing more is read. Asked again, and left in the middle of it: nothing either.
  const reads = () => f.evaluate(() => window.__reads);
  let n = await reads();
  await frames(f, 6);
  assert.equal(await reads(), n);
  await act(page, { type: "play" });
  await view(page, "v.open.seen.watching && v.open.seen.over === 0");
  await frames(f, 6);
  assert.ok((await reads()) > n);
  await act(page, { type: "row", id: rowId(v, "spin") });
  await view(page, "v.open && v.open.name === 'spin'");
  assert.equal((await view(page)).open.seen, null);
  await frames(f, 2);
  n = await reads();
  await frames(f, 6);
  assert.equal(await reads(), n);
  // Sent: the words, and what was seen. The agent is told what to look for.
  await act(page, { type: "row", id: orbit.id });
  await view(page, "v.open && v.open.kind === 'frames' && v.open.seen.cycle !== null", 11000);
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const note = await page.evaluate(() => window.__harness.notes[0]);
  assert.equal(note.text, "slower");
  assert.equal(note.motion.kind, "frames");
  assert.deepEqual(note.motion.seen.map((s) => s.prop).sort(), ["--turn", "transform"]);
  assert.ok(note.motion.cycle > 0 && note.motion.over >= 1000);
  assert.match(note.prompt, /a script writes this element's inline style every frame. No CSS rule, keyframes or animation object holds it, so the code to change is in a script/);
  assert.match(note.prompt, /  transform translate3d\(-[\d.]+…[\d.]+px, 3px, 0px\)/);
  assert.match(note.prompt, /One round of it takes about \d+ms\./);
  assert.deepEqual(errors, []);
  await page.close();
});

// Caught 2026-11-25: an import cycle kept the overlay from starting.
test("hosted: the list starts with what is in view, the rest after it as elsewhere; scrolled, it is put in order once the scroll is over, and not on the stage", async () => {
  const { page, f, errors, v } = await open({ before: `
    document.querySelector(".cards").style.marginTop = "3000px";
    document.querySelector("nav").after(Object.assign(document.createElement("p"), { className: "far", textContent: "Far", style: "animation: rise 700ms both; position: absolute; top: 1500px" }));
  ` });
  const said = (w) => w.rows.map((r) => (r.group ? `#${r.group}` : r.sub ? `>${r.text}` : r.text));
  const kinds = (w, from, to) => said(w).slice(said(w).indexOf(from) + 1, to ? said(w).indexOf(to) : undefined);
  // what moves in the view, of every kind; a "rise" far down (the first of the page's) stays with its name, after the two in view
  assert.equal(said(v)[0], "#In view", said(v).join(" "));
  assert.deepEqual(kinds(v, "#In view", "#Animations elsewhere"), ["spin", "rise", ">Ship calmer interfaces", ">Acme helps small teams revi…", ">Far", "pulse", "Start free trial", "Book a demo"]);
  assert.deepEqual(v.rows.filter((r) => r.sub).map((r) => r.last).slice(0, 3), [false, false, true]);
  assert.deepEqual(kinds(v, "#Animations elsewhere", "#Scripts elsewhere").filter((x) => x[0] !== ">"), ["card-in"]);
  assert.ok(!said(v).some((x) => /Transitions/.test(x)), said(v).join(" "));
  assert.deepEqual(kinds(v, "#Unused"), ["wiggle"]);
  const ids = v.rows.map((r) => r.id).filter(Boolean).sort();
  // scrolled to the cards: the list is in order once the scroll is over, not while it goes on
  let n = await views(page);
  await f.evaluate(async () => {
    for (let i = 0; i < 12; i++) {
      scrollTo(0, 260 * (i + 1));
      await new Promise((r) => setTimeout(r, 30));
    }
    scrollTo(0, 1e6);
  });
  const during = await page.evaluate((k) => window.__harness.panel.filter((m) => m.panel === "motion" && m.view).slice(k).filter((m) => !m.part || m.part.rows).map((m) => m.view.rows.map((r) => r.group || r.text)), n);
  let w = await view(page, "v.rows[1].text !== 'spin'");
  assert.ok(during.every((r) => r[1] === "spin"), JSON.stringify(during));
  assert.deepEqual(kinds(w, "#In view", "#Animations elsewhere").filter((x) => x[0] !== ">").slice(0, 2), ["card-in", "bob"], said(w).join(" "));
  assert.ok(kinds(w, "#Animations elsewhere").includes("spin"), said(w).join(" "));
  assert.deepEqual(w.rows.map((r) => r.id).filter(Boolean).filter((x) => !/^frames/.test(x)).sort(), ids.filter((x) => !/^frames/.test(x)), "the same rows, with the same ids");
  // a row opened brings the page to it: that scroll is the list's own, and it stays as it is
  await act(page, { type: "row", id: rowId(w, "spin") });
  await view(page, "v.open && v.open.name === 'spin'");
  await f.waitForFunction(() => scrollY < 50);
  await page.waitForTimeout(500);
  w = await view(page);
  assert.equal(said(w)[1], "card-in", said(w).join(" "));
  // an edit (the page looked at again) keeps it too; what is open closed, it is put in order
  await act(page, { type: "timing", what: "duration", value: "800", done: true });
  w = await view(page, "v.open.timing.duration === 800 && v.undo");
  assert.equal(said(w)[1], "card-in");
  // on the stage nothing is put in order, wherever the page is
  await act(page, { type: "isolate", on: true });
  await view(page, "v.isolate");
  await f.evaluate(() => scrollTo(0, 1500));
  await page.waitForTimeout(400);
  assert.equal(said(await view(page))[1], "card-in");
  await f.evaluate(() => scrollTo(0, 0));
  await act(page, { type: "isolate", on: false });
  w = await view(page, "!v.isolate && v.rows[1].text === 'spin'");
  // all of it in view (or none): one list, under its own groups
  await act(page, { type: "back" });
  await f.evaluate(() => {
    document.querySelector(".cards").style.marginTop = "";
    document.querySelector(".far").remove();
    dispatchEvent(new Event("resize"));
  });
  w = await view(page, "v.rows[0].group === 'Animations'");
  assert.ok(said(w).includes("#Transitions") && !said(w).some((x) => /elsewhere/.test(x)), said(w).join(" "));
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a script's keyframes are changed as a rule's are, in the animation itself: a value, a move, one added, one deleted; undone, put back when left unsent, and sent as they were and are", async () => {
  const { page, f, errors, v } = await open();
  /** The badge's keyframes as the browser has them now: [where, translate, easing]. */
  const keys = () => f.evaluate(() => document.querySelector(".badge").getAnimations().find((a) => a.id === "bob").effect.getKeyframes().map((k) => [k.computedOffset, k.translate, k.easing]));
  const page0 = await keys();
  assert.equal(page0.length, 2);
  await act(page, { type: "row", id: rowId(v, "bob") });
  let w = await view(page, "v.open && v.open.kind === 'script'");
  const lane = (x) => x.open.lanes.find((l) => l.prop === "translate").keys;
  assert.deepEqual(lane(w).map((k) => k.at), [0, 100]);
  // a keyframe's value, live and then as one undo step
  await act(page, { type: "select", key: { at: 100, prop: "translate" }, grab: false });
  w = await view(page, "v.open.key && v.open.key.at === 100");
  assert.equal(w.open.key.dflt, "linear"); // (between a script's keyframes; the easing of the whole is its own)
  await act(page, { type: "key", what: "val", value: "0px -9", done: false });
  await act(page, { type: "key", what: "val", value: "0px -9px", done: false });
  await view(page, "v.open.css.includes('0px -9px')");
  assert.deepEqual((await keys())[1].slice(0, 2), [1, "0px -9px"]);
  await act(page, { type: "key", what: "val", value: "0px -9px", done: true });
  w = await view(page, "v.undo && v.open.dirty && v.rows.some((r) => r.text === 'bob' && r.dirty)");
  // its place, dragged and let go: a step of the drag, or a key of the note, reads no computed style
  await act(page, { type: "select", key: { at: 100, prop: "translate" }, grab: true });
  // (The page's meter, which a script moves, is in the list by now: found later, it would have the list read again.)
  await view(page, "v.open.key && v.open.key.at === 100 && v.rows.some((r) => r.kind === 'frames')", 5000);
  await frames(f, 3);
  await f.evaluate(() => {
    const real = window.getComputedStyle;
    window.__styles = 0;
    window.getComputedStyle = function (...a) {
      window.__styles++;
      return real.apply(this, a);
    };
  });
  await act(page, { type: "drag", to: 80 });
  await act(page, { type: "note", text: "higher" });
  await act(page, { type: "drag", to: 60 });
  await act(page, { type: "note", text: "" });
  await view(page, "v.open.key && v.open.key.at === 60 && v.note === ''");
  await frames(f, 2);
  assert.equal(await f.evaluate(() => window.__styles), 0);
  assert.deepEqual((await keys()).map((k) => k[0]), [0, 0.6]);
  await act(page, { type: "drop" });
  // one added where the lane is pressed twice: it takes the value there, so nothing changes yet.
  // (The animation eases the whole of its run: half way between the two keyframes is not half of
  // the time.)
  await act(page, { type: "addKey", prop: "translate", at: 30 });
  w = await view(page, "v.open.lanes[0].keys.length === 3");
  const mid = (await keys())[1];
  assert.equal(mid[0], 0.3);
  assert.ok(Math.abs(parseFloat(mid[1].split(" ")[1]) + 4.5) < 0.1, `half way to -9px is ${mid[1]}`);
  assert.ok(Math.abs((await view(page, "v.clock.pos !== null")).clock.pos - 0.3) < 0.005, "the page shows that keyframe");
  // an easing of its own to the next, and another lane
  await act(page, { type: "key", what: "ease", value: "ease-in", done: true });
  await view(page, "v.open.key && v.open.key.ease === 'ease-in'");
  assert.equal((await keys())[1][2], "ease-in");
  await act(page, { type: "addLane", prop: "opacity" });
  await view(page, "v.open.lanes.length === 2");
  await act(page, { type: "removeLane", prop: "opacity" });
  await view(page, "v.open.lanes.length === 1");
  // deleted; and all of it undone, step by step, to what the page's script made, then done again
  await act(page, { type: "select", key: { at: 30, prop: "translate" } });
  await act(page, { type: "removeKey" });
  await view(page, "v.open.lanes[0].keys.length === 2");
  assert.deepEqual((await keys()).map((k) => k[0]), [0, 0.6]);
  for (let i = 0; i < 20 && (await view(page)).undo; i++) {
    const n = await views(page);
    await act(page, { type: "undo" });
    await page.waitForFunction((k) => window.__harness.panel.filter((m) => m.panel === "motion" && m.view).length > k, n);
  }
  await view(page, "!v.undo && !v.open.dirty");
  assert.deepEqual(await keys(), page0);
  await act(page, { type: "redo" });
  await view(page, "v.open.dirty && v.open.css.includes('0px -9px')");
  assert.deepEqual((await keys())[1].slice(0, 2), [1, "0px -9px"]);
  // Reset
  await act(page, { type: "discard" });
  await view(page, "!v.open.dirty");
  assert.deepEqual(await keys(), page0);
  // changed and left for something else: the page's again, and no undo step of it stays behind
  await act(page, { type: "select", key: { at: 100, prop: "translate" } });
  await act(page, { type: "key", what: "val", value: "0px -20px", done: true });
  await view(page, "v.open.dirty");
  await act(page, { type: "row", id: rowId(v, "bob") }); // (pressed again, it stays as changed)
  await frames(f, 3);
  assert.equal((await view(page)).open.dirty, true);
  await act(page, { type: "row", id: rowId(v, "spin") });
  w = await view(page, "v.open && v.open.name === 'spin'");
  assert.deepEqual(await keys(), page0);
  assert.deepEqual([w.undo, w.redo], [false, false]);
  // refused, it comes back unsent; taken, the note has the keyframes as they were and are
  await act(page, { type: "row", id: rowId(v, "bob") });
  await view(page, "v.open && v.open.kind === 'script'");
  await act(page, { type: "select", key: { at: 100, prop: "translate" } });
  await act(page, { type: "key", what: "val", value: "0px -12px", done: true });
  await view(page, "v.open.dirty");
  await page.evaluate(() => (window.__harness.refuse = "the server is offline"));
  await act(page, { type: "send", background: false });
  w = await view(page, "/Not sent/.test(v.msg)");
  assert.deepEqual([w.open.kind, w.open.dirty, w.undo], ["script", true, true]);
  await f.waitForFunction(() => document.querySelector(".badge").getAnimations().find((a) => a.id === "bob").effect.getKeyframes()[1].translate === "0px -12px");
  await page.evaluate(() => (window.__harness.refuse = ""));
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const note = await page.evaluate(() => window.__harness.notes[0]);
  assert.equal(note.motion.next, undefined);
  assert.deepEqual(note.motion.keyframes, { from: '[\n  { offset: 0, translate: "0px" },\n  { offset: 1, translate: "0px -3px" }\n]', to: '[\n  { offset: 0, translate: "0px" },\n  { offset: 1, translate: "0px -12px" }\n]' });
  assert.match(note.prompt, /Motion: script on ".*": keyframes/);
  assert.match(note.prompt, /Its keyframes, now:\n```js\n\[\n  \{ offset: 0, translate: "0px" \},\n  \{ offset: 1, translate: "0px -12px" \}\n\]\n```\nThey were:/);
  assert.equal((await view(page, "v.open && !v.open.dirty")).open.kind, "script");
  assert.equal((await keys())[1][1], "0px -12px");
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a script's keyframes that add to what is under them go on adding, custom properties keep their names, and keyframes not changed are put back exactly", async () => {
  const { page, f, errors } = await open({ before: `(() => {
    const el = document.createElement("p");
    el.textContent = "Drift";
    document.body.append(el);
    el.animate([{ translate: "0px", "--Hue": "10" }, { translate: "10px", offset: 1 / 3, composite: "add" }, { translate: "30px", "--Hue": "20" }], { duration: 900, iterations: Infinity, id: "drift" });
  })()` });
  const keys = () => f.evaluate(() => [...document.querySelectorAll("p")].find((p) => p.textContent === "Drift").getAnimations()[0].effect.getKeyframes().map((k) => ({ ...k })));
  const was = await keys();
  const v = await view(page, "v.rows.some((r) => r.text === 'drift')");
  await act(page, { type: "row", id: rowId(v, "drift") });
  await view(page, "v.open && v.open.name === 'drift'");
  await act(page, { type: "select", key: { at: 100, prop: "translate" } });
  await act(page, { type: "key", what: "val", value: "40px", done: true });
  await view(page, "v.open.dirty");
  let now = await keys();
  assert.deepEqual(now.map((k) => k.composite), was.map((k) => k.composite));
  assert.deepEqual(now.map((k) => k["--Hue"]), was.map((k) => k["--Hue"]));
  assert.equal(now[2].translate, "40px");
  await act(page, { type: "undo" });
  await view(page, "!v.open.dirty");
  assert.deepEqual(await keys(), was); // (a third, not 33.3%)
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a sent script edit is put back when its note is done: the animation is as the page's script made it, one sent after it stays on top, and what is unsent stays unsent", async () => {
  const { page, f, errors, v } = await open({ delay: 600 });
  const bob = () => f.evaluate(() => {
    const e = document.querySelector(".badge").getAnimations().find((a) => a.id === "bob").effect;
    return [e.getTiming().duration, e.getKeyframes().at(-1).translate];
  });
  const raw = () => f.evaluate(() => {
    const e = document.querySelector(".badge").getAnimations().find((a) => a.id === "bob").effect;
    return JSON.stringify([e.getTiming(), e.getKeyframes()]);
  });
  const page0 = await raw();
  const done = (n) => page.waitForFunction((k) => window.__harness.notes[k]?.status === "done", n, { timeout: 8000 });
  const value = async (x) => {
    await act(page, { type: "select", key: { at: 100, prop: "translate" } });
    await act(page, { type: "key", what: "val", value: x, done: true });
    await view(page, `v.open.dirty && v.open.css.includes(${JSON.stringify(x)})`);
  };
  const sendIt = async (n) => {
    await act(page, { type: "send", background: false });
    await page.waitForFunction((k) => window.__harness.notes.length === k, n);
    await view(page, "v.open && !v.open.dirty");
  };
  await act(page, { type: "row", id: rowId(v, "bob") });
  await view(page, "v.open && v.open.kind === 'script'");
  await act(page, { type: "timing", what: "duration", value: "1600", done: true });
  await value("0px -9px");
  await sendIt(1);
  // sent, it plays as sent, and the line says how long
  assert.equal((await view(page, "v.status !== ''")).status, "Sent · preview stays until note 1 is done");
  assert.deepEqual(await bob(), [1600, "0px -9px"]);
  // done: as the page's script made it, and what is open says so
  await done(0);
  const w = await view(page, "v.open && v.open.timing.duration === 800");
  assert.equal(await raw(), page0);
  assert.equal(w.open.dirty, false);
  assert.equal(w.undo, false);
  assert.match(w.status, /^Note 1 done · preview removed$/);
  // two notes of it, the first done while the second is not: the second's stays, and goes with it
  await act(page, { type: "timing", what: "duration", value: "1000", done: true });
  await view(page, "v.open.dirty");
  await sendIt(2);
  await value("0px -6px");
  await sendIt(3);
  await done(1);
  assert.deepEqual(await bob(), [1000, "0px -6px"]);
  await done(2);
  await view(page, "v.open && v.open.timing.duration === 800");
  assert.equal(await raw(), page0);
  // changed again after it was sent: what was sent goes, what is unsent stays and is undone to the page's
  await act(page, { type: "timing", what: "duration", value: "1200", done: true });
  await view(page, "v.open.dirty");
  await sendIt(4);
  await value("0px -5px");
  await done(3);
  const x = await view(page, "v.open && v.open.timing.duration === 800");
  assert.equal(x.open.dirty, true);
  assert.deepEqual(await bob(), [800, "0px -5px"]);
  await act(page, { type: "discard" });
  await view(page, "!v.open.dirty");
  assert.equal(await raw(), page0);
  // not open any more, and its element gone by then: nothing to put back, and nothing breaks
  await act(page, { type: "timing", what: "duration", value: "1500", done: true });
  await view(page, "v.open.dirty");
  await sendIt(5);
  await act(page, { type: "row", id: rowId(v, "spin") });
  await view(page, "v.open && v.open.name === 'spin'");
  assert.equal((await bob())[0], 1500, "sent, it is not put back when it is left");
  await f.evaluate(() => document.querySelector(".badge").remove());
  await done(4);
  await frames(f, 3);
  assert.equal((await view(page)).open.name, "spin");
  assert.deepEqual(errors, []);
  await page.close();
});

/** The motion page with a transition no rule of it explains: the button row fades with a property
 *  a class on the body sets, and (`more`) whatever else the test writes. */
const dimming = (more = "") => open({ before: `
  const s = document.createElement("style");
  s.textContent = ".cta { opacity: var(--o, 1); transition: opacity 300ms linear; } body.dim { --o: 0.3; } ${more}";
  document.head.appendChild(s);
` });
const transitionRow = (v, aside) => v.rows.find((r) => r.kind === "transition" && r.aside === aside).id;

// Caught 2026-12-01: a transition moved to the sent ones was not opened again.
test("hosted: a trigger the reviewer names (a class on a parent) is a state: it is worn while it is played, and taken off whatever ends it; undone, redone, removed, sent", async () => {
  const { page, f, errors, v } = await dimming();
  const dim = () => f.evaluate(() => document.body.classList.contains("dim"));
  await act(page, { type: "row", id: transitionRow(v, "opacity") });
  let o = (await view(page, "v.open && v.open.kind === 'transition'")).open;
  assert.deepEqual([o.states, o.state, o.triggers], [[], null, []]);
  // the parents it may be on, nearest first, then the body and the root
  assert.deepEqual(o.above.map((a) => a.aside), ["section.hero", "body", "html"]);
  // what is no trigger says so, and is none
  for (const [text, why] of [["open", /A trigger is/], ["[onclick=x]", /not a state/], [":nth-child(2)", /A trigger is/], [":hoover", /not a state known/]]) {
    await act(page, { type: "trigger", text, on: "" });
    await view(page, `${why}.test(v.msg)`);
  }
  await act(page, { type: "trigger", text: ".dim", on: "body" });
  o = (await view(page, "v.open.state !== null")).open;
  assert.deepEqual([o.states, o.state, o.triggers], [[".dim on body"], ".dim on body", [".dim on body"]]);
  assert.deepEqual(o.lanes.find((l) => l.prop === "opacity").keys.map((k) => k.value), ["1", "0.3"]);
  // looked at only: the body has no class (and no empty class attribute) left, and nothing moves
  assert.equal(await f.evaluate(() => document.body.hasAttribute("class")), false);
  assert.equal(await f.evaluate(() => document.querySelector(".cta").getAnimations().filter((a) => a instanceof CSSTransition).length), 0);
  // played: the page's own class, for real; played again, off
  await act(page, { type: "flip" });
  await f.waitForFunction(() => document.body.classList.contains("dim") && +getComputedStyle(document.querySelector(".cta")).opacity < 0.31);
  await act(page, { type: "flip" });
  await f.waitForFunction(() => !document.body.classList.contains("dim") && +getComputedStyle(document.querySelector(".cta")).opacity > 0.99);
  // undo takes the trigger away (and off), redo brings it back
  await act(page, { type: "flip" });
  await act(page, { type: "undo" });
  o = (await view(page, "v.open.states.length === 0")).open;
  assert.equal(o.state, null);
  assert.equal(await dim(), false);
  await act(page, { type: "redo" });
  await view(page, "v.open.state === '.dim on body'");
  // another thing opened, the mode switched, review off: it is taken off
  await act(page, { type: "flip" });
  assert.equal(await dim(), true);
  await act(page, { type: "row", id: rowId(v, "spin") });
  await view(page, "v.open.name === 'spin'");
  assert.equal(await dim(), false);
  await act(page, { type: "row", id: transitionRow(v, "opacity") });
  await view(page, "v.open.state === '.dim on body'"); // (it is kept with the element)
  await act(page, { type: "flip" });
  assert.equal(await dim(), true);
  await f.evaluate(() => window.__b42.receive({ type: "enabled", enabled: false }));
  assert.deepEqual(await f.evaluate(() => [document.body.classList.contains("dim"), getComputedStyle(document.querySelector(".cta")).opacity]), [false, "1"]);
  await f.evaluate(() => window.__b42.receive({ type: "enabled", enabled: true }));
  await act(page, { type: "flip" });
  assert.equal(await dim(), true);
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "notes" }));
  assert.equal(await dim(), false);
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "motion" }));
  await view(page, "v.on && v.open && v.open.state === '.dim on body'");
  // sent while it is on: the screenshot is of the page as it is, at rest; the note says whose the trigger is
  await act(page, { type: "timing", what: "duration", value: "500", done: true });
  await act(page, { type: "flip" });
  await f.waitForFunction(() => +getComputedStyle(document.querySelector(".cta")).opacity < 0.9);
  await act(page, { type: "send", background: false });
  assert.deepEqual(await f.evaluate(() => [document.body.classList.contains("dim"), getComputedStyle(document.querySelector(".cta")).opacity]), [false, "1"]);
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const note = await page.evaluate(() => window.__harness.notes[0]);
  assert.equal(note.motion.state, ".dim on body: opacity 1 → 0.3");
  assert.equal(note.motion.stateBy, "named");
  assert.match(note.prompt, /\.dim on body: opacity 1 → 0\.3"\. The reviewer named this trigger themselves/);
  // removed
  await act(page, { type: "untrigger", value: ".dim on body" });
  await view(page, "v.open.states.length === 0");
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a named attribute, with what transition: all then changes; a class that is on already is taken off; a named :hover is the rules' own; one that changes nothing says so", async () => {
  const { page, f, errors, v } = await open({ before: `
    const s = document.createElement("style");
    s.textContent = ".hero { transition: all 200ms ease; --x: 0px; translate: var(--x); } .hero[data-state=open] { --x: 40px; } .wide { --p: 30px; } .hero { padding-left: var(--p, 0px); }"
      + " nav { transition: opacity 100ms linear; } nav:hover { opacity: 0.5; }";
    document.head.appendChild(s);
    document.querySelector(".hero").classList.add("wide");
  ` });
  await act(page, { type: "row", id: transitionRow(v, "all") });
  await view(page, "v.open && v.open.kind === 'transition'");
  await act(page, { type: "trigger", text: "[data-state='open']", on: "" });
  let o = (await view(page, "v.open.state === '[data-state=open]'")).open;
  assert.deepEqual(o.lanes.map((l) => [l.prop, ...l.keys.map((k) => k.value)]), [["translate", "0px", "40px"]]);
  await act(page, { type: "flip" });
  assert.equal(await f.evaluate(() => document.querySelector(".hero").getAttribute("data-state")), "open");
  // another trigger chosen while it is on: the first is taken off, and its ends are read at rest
  await act(page, { type: "trigger", text: ".wide", on: "" });
  o = (await view(page, "v.open.state === '.wide'")).open;
  assert.equal(await f.evaluate(() => document.querySelector(".hero").hasAttribute("data-state")), false);
  assert.deepEqual(o.lanes.map((l) => [l.prop, ...l.keys.map((k) => k.value)]).find((l) => l[0] === "padding-left"), ["padding-left", "30px", "0px"]);
  assert.ok(!o.lanes.some((l) => l.prop === "translate"));
  await act(page, { type: "flip" });
  assert.equal(await f.evaluate(() => document.querySelector(".hero").className), "hero");
  await act(page, { type: "flip" });
  assert.equal(await f.evaluate(() => document.querySelector(".hero").className), "hero wide");
  // the states found are beside it: hover, found, and :hover, named
  await act(page, { type: "row", id: transitionRow(v, "opacity") });
  o = (await view(page, "v.open && v.open.states.includes('hover')")).open;
  assert.deepEqual(o.triggers, []);
  await act(page, { type: "trigger", text: ":hover", on: "" });
  o = (await view(page, "v.open.state === ':hover'")).open;
  assert.deepEqual([o.states, o.triggers], [["hover", ":hover"], [":hover"]]);
  assert.deepEqual(o.lanes.find((l) => l.prop === "opacity").keys.map((k) => k.value), ["1", "0.5"]);
  await act(page, { type: "flip" });
  await f.waitForFunction(() => +getComputedStyle(document.querySelector("nav")).opacity < 0.51);
  // no rule says anything of it: it is named all the same
  await act(page, { type: "trigger", text: ".nowhere", on: "" });
  const w = await view(page, "v.open.state === '.nowhere' && v.msg !== ''");
  assert.match(w.msg, /\.nowhere changes nothing here/);
  await act(page, { type: "note", text: "fade on this" });
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const m = await page.evaluate(() => window.__harness.notes[0].motion);
  assert.deepEqual([m.state, m.stateBy], [".nowhere: nothing changes on the page yet", "named"]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: named triggers are kept across a reload, and building a view reads no computed style", async () => {
  const { page, f, errors, v } = await dimming();
  await act(page, { type: "row", id: transitionRow(v, "opacity") });
  await act(page, { type: "trigger", text: ".dim", on: "body" });
  // (The page's bar that a script moves is listed once it has been seen to move: the list is read then.)
  await view(page, "v.open && v.open.state === '.dim on body' && v.rows.some((r) => r.kind === 'frames')", 5000);
  await frames(f, 3);
  await f.evaluate(() => {
    const real = window.getComputedStyle;
    window.__styles = 0;
    window.getComputedStyle = function (...a) {
      window.__styles++;
      return real.apply(this, a);
    };
  });
  for (const text of ["f", "fa"]) {
    await act(page, { type: "note", text });
    await view(page, `v.note === ${JSON.stringify(text)}`);
  }
  assert.equal(await f.evaluate(() => window.__styles), 0);
  // (a transition the page has from its own file, so that it is there after a reload)
  const ghost = transitionRow(v, "background-color");
  await act(page, { type: "row", id: ghost });
  await act(page, { type: "trigger", text: "[aria-pressed=true]", on: "" });
  await view(page, "v.open && v.open.state === '[aria-pressed=true]'");
  await page.waitForFunction(() => window.__harness.draft?.motion?.trig?.length === 2 && window.__harness.draft.motion.note === "fa");
  await page.evaluate(() => (window.__harness.panel.length = 0));
  await page.evaluate(() => document.getElementById("page").contentWindow.location.reload());
  await pageFrame(page);
  const w = await view(page, "v.on && v.note === 'fa' && v.rows.some((r) => r.aside === 'background-color')", 5000);
  await act(page, { type: "row", id: transitionRow(w, "background-color") });
  const o = (await view(page, "v.open && v.open.kind === 'transition'")).open;
  assert.deepEqual([o.states, o.triggers], [["hover", "[aria-pressed=true]"], ["[aria-pressed=true]"]]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: recording, the page is used as it is, and the class a script changed to start the transition becomes a trigger; stopped, the page's pointer is kept from it again", async () => {
  const { page, f, errors, v } = await open({ before: `
    const s = document.createElement("style");
    s.textContent = ".cta { opacity: var(--o, 1); transition: opacity 120ms linear; } body.dim { --o: 0.3; } nav { transition: color 100ms linear; } .o0 { opacity: 0.2; } .o1 { opacity: 1; } .hero p { animation: none; transition: opacity 110ms linear; }";
    document.head.appendChild(s);
    window.clicks = 0;
    document.querySelector(".ghost").addEventListener("click", () => {
      window.clicks++;
      document.querySelector(".ghost").setAttribute("aria-expanded", String(document.body.classList.toggle("dim"))); // (a change beside it that starts nothing)
    });
    const p = document.querySelector(".hero p");
    p.className = "o1";
    document.querySelector("nav").addEventListener("click", () => p.classList.contains("o1") ? p.classList.replace("o1", "o0") : p.classList.replace("o0", "o1"));
    document.querySelector(".card p").style.transition = "opacity 130ms linear";
    document.querySelector(".card h3").addEventListener("click", () => document.querySelector(".card p").style.opacity = "0.4");
    document.addEventListener("keydown", (e) => e.key === "Escape" && (window.escaped = true));
  ` });
  const rows = (await view(page)).rows;
  const open_ = async (aside, ms) => {
    await act(page, { type: "row", id: rows.find((r) => r.kind === "transition" && r.aside === aside && r.duration === ms).id });
    return (await view(page, `v.open && v.open.kind === 'transition' && v.open.timing.duration === ${ms}`)).open;
  };
  const settled = (sel, n) => f.waitForFunction(([s, o]) => Math.abs(+getComputedStyle(document.querySelector(s)).opacity - o) < 0.001 && !document.querySelector(s).getAnimations().length, [sel, n]);
  assert.equal((await open_("opacity", 120)).recording, false);
  // not recording, a click is a selection
  await f.click(".cards .badge", { force: true });
  assert.equal(await f.evaluate(() => window.clicks), 0);
  await open_("opacity", 120);
  await act(page, { type: "record", on: true });
  await view(page, "v.open.recording");
  await f.click(".ghost");
  await settled(".cta", 0.3);
  assert.equal(await f.evaluate(() => window.clicks), 1);
  await page.keyboard.press("Escape");
  assert.equal(await f.evaluate(() => window.escaped), true);
  assert.equal((await view(page)).open.recording, true);
  // (Play waits for the recording to end.)
  await act(page, { type: "flip" });
  await view(page, "/Recording/.test(v.msg)");
  await act(page, { type: "record", on: false });
  let w = await view(page, "!v.open.recording && v.open.state !== null");
  assert.deepEqual([w.open.states, w.open.triggers, w.open.state], [[".dim on body"], [".dim on body"], ".dim on body"]);
  await view(page, "/Recorded .dim on body/.test(v.msg)");
  // the class is on now: the state is without it, and the page is as the reviewer left it
  assert.deepEqual(w.open.lanes[0].keys.map((k) => k.value), ["0.3", "1"]);
  assert.equal(await f.evaluate(() => document.body.className), "dim");
  await act(page, { type: "flip" });
  await settled(".cta", 1);
  await act(page, { type: "flip" });
  await settled(".cta", 0.3);
  // stopped, the page's pointer and cursor are the review's again
  await f.click(".ghost", { force: true });
  assert.equal(await f.evaluate(() => window.clicks), 1);
  assert.equal(await f.evaluate(() => document.documentElement.hasAttribute("data-b42-using")), false);
  // recorded again, the other way: the trigger it is already
  await open_("opacity", 120);
  await act(page, { type: "record", on: true });
  await view(page, "v.open.recording");
  await f.click(".ghost");
  await settled(".cta", 1);
  await act(page, { type: "record", on: false });
  w = await view(page, "!v.open.recording && /Recorded/.test(v.msg)");
  assert.deepEqual(w.open.states, [".dim on body"]);
  assert.deepEqual(w.open.lanes[0].keys.map((k) => k.value), ["1", "0.3"]);
  await act(page, { type: "timing", what: "duration", value: "400", done: true });
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const note = await page.evaluate(() => window.__harness.notes[0]);
  assert.deepEqual([note.motion.state, note.motion.stateBy], [".dim on body: opacity 1 → 0.3", "recorded"]);
  assert.match(note.prompt, /recorded while the reviewer used the page/);
  await f.waitForFunction(() => !window.__b42.busy());
  // a class swapped for another: neither alone changes anything, the two together do
  await open_("opacity", 110);
  await act(page, { type: "record", on: true });
  await view(page, "v.open.recording");
  await f.click("nav", { position: { x: 5, y: 5 } });
  await settled(".hero p", 0.2);
  await f.click("nav", { position: { x: 5, y: 5 } });
  await settled(".hero p", 1);
  await act(page, { type: "record", on: false });
  w = await view(page, "!v.open.recording && v.open.state !== null");
  assert.equal(w.open.states.length, 1);
  assert.match(w.open.state, /^\.o[01] \.o[01]$/);
  assert.deepEqual(w.open.lanes[0].keys.map((k) => k.value), ["1", "0.2"]);
  await act(page, { type: "flip" });
  await settled(".hero p", 0.2);
  assert.equal(await f.evaluate(() => document.querySelector(".hero p").className), "o0");
  await act(page, { type: "undo" });
  await view(page, "v.open.states.length === 0");
  assert.equal(await f.evaluate(() => document.querySelector(".hero p").className), "o1");
  // a style a script writes by hand: played as the two values it went between
  await open_("opacity", 130);
  await act(page, { type: "record", on: true });
  await view(page, "v.open.recording");
  await f.click(".card h3");
  await settled(".card p", 0.4);
  await act(page, { type: "record", on: false });
  w = await view(page, "!v.open.recording && v.open.state !== null");
  assert.equal(w.open.state, "style");
  assert.deepEqual(w.open.lanes[0].keys.map((k) => k.value), ["0.4", "1"]);
  await act(page, { type: "flip" });
  await settled(".card p", 1);
  await act(page, { type: "flip" });
  await settled(".card p", 0.4);
  // nothing ran: it says so; the mode left while it records, it is over
  await act(page, { type: "record", on: true });
  await view(page, "v.open.recording");
  await act(page, { type: "record", on: false });
  await view(page, "/did not run/.test(v.msg)");
  await act(page, { type: "record", on: true });
  await view(page, "v.open.recording");
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "notes" }));
  assert.equal(await f.evaluate(() => document.documentElement.hasAttribute("data-b42-using")), false);
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "motion" }));
  await view(page, "v.on && v.open && !v.open.recording");
  assert.deepEqual(errors, []);
  await page.close();
});

// Caught 2026-11-25: a sent note, done, opened the transition again and cut Play off.
test("hosted: what a state changes a property to is changed: a rule where the page says the state, undone, reset and sent with what it was and is; a named trigger's too", async () => {
  const { page, f, errors, v } = await open({ before: `
    const s = document.createElement("style");
    s.textContent = ".hero { transition: opacity 100ms linear, translate 100ms linear; } .hero.away { opacity: 0.2; translate: 0 40px; }"
      + " .cta { opacity: var(--o, 1); transition: opacity 120ms linear; } body.dim { --o: 0.3; }";
    document.head.appendChild(s);
  ` });
  await act(page, { type: "row", id: transitionRow(v, "opacity, translate") });
  await view(page, "v.open && v.open.state === '.away'");
  // where it starts is the element's own, and is not changed here; where the state ends is
  await act(page, { type: "select", key: { at: 0, prop: "opacity" } });
  assert.equal((await view(page, "v.open.key && v.open.key.at === 0")).open.key.editable, false);
  await act(page, { type: "key", what: "val", value: "0.9", done: true });
  await act(page, { type: "select", key: { at: 100, prop: "opacity" } });
  let w = await view(page, "v.open.key && v.open.key.at === 100");
  assert.deepEqual([w.open.key.editable, w.open.key.value, w.open.dirty, w.undo], [true, "0.2", false, false]);
  await act(page, { type: "key", what: "val", value: "nonsense", done: true });
  await act(page, { type: "key", what: "val", value: "0.6", done: true });
  w = await view(page, "v.open.dirty && v.undo");
  assert.deepEqual(w.open.lanes.find((l) => l.prop === "opacity").keys.map((k) => k.value), ["1", "0.6"]);
  assert.ok(w.rows.find((r) => r.on).dirty);
  // a rule of the state's own selector: the page in that state has it, whoever puts it there
  const away = (on) => f.evaluate((x) => {
    const h = document.querySelector(".hero");
    // (Under the preview of ours that is on it: the page's own rules are read.)
    const mine = h.getAnimations().filter((a) => !(a instanceof CSSTransition)), fx = mine.map((a) => a.effect);
    mine.forEach((a) => (a.effect = null));
    h.style.transition = "none";
    h.classList.toggle("away", x);
    const out = getComputedStyle(h).opacity;
    h.style.transition = "";
    mine.forEach((a, i) => (a.effect = fx[i]));
    return out;
  }, on);
  assert.deepEqual([await away(true), await away(false)], ["0.6", "1"]);
  await act(page, { type: "flip" });
  await f.waitForFunction(() => getComputedStyle(document.querySelector(".hero")).opacity === "0.6" && getComputedStyle(document.querySelector(".hero")).translate === "0px 40px");
  await act(page, { type: "undo" });
  w = await view(page, "!v.open.dirty");
  assert.deepEqual(w.open.lanes.find((l) => l.prop === "opacity").keys.map((k) => k.value), ["1", "0.2"]);
  assert.equal(await away(true), "0.2");
  await away(false);
  await act(page, { type: "redo" });
  await view(page, "v.open.dirty");
  await act(page, { type: "discard" });
  w = await view(page, "!v.open.dirty");
  assert.deepEqual(w.open.lanes.find((l) => l.prop === "opacity").keys.map((k) => k.value), ["1", "0.2"]);
  await act(page, { type: "undo" });
  await view(page, "v.open.dirty");
  // sent with nothing else: the note says what it was and is, the rule stays a preview, and the page reads so
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  let note = await page.evaluate(() => window.__harness.notes[0]);
  assert.deepEqual(note.motion.values, [{ state: ".away", prop: "opacity", from: "0.2", to: "0.6" }]);
  assert.match(note.motion.state, /^\.away: opacity 1 → 0\.2; translate /);
  assert.equal(note.motion.next, undefined);
  assert.match(note.prompt, /Transition edit on [\s\S]*What it changes to on "\.away", was and is now: opacity 0\.2 → 0\.6\./);
  w = await view(page, "v.open && !v.open.dirty");
  assert.deepEqual(w.open.lanes.find((l) => l.prop === "opacity").keys.map((k) => k.value), ["1", "0.6"]);
  assert.equal(await away(true), "0.6");
  await away(false);
  await f.waitForFunction(() => !window.__b42.busy());
  // (Its note is done, and its preview gone with it: what is open then is read again.)
  await f.waitForFunction(() => !document.adoptedStyleSheets.some((s) => [...s.cssRules].some((r) => r.cssText.includes("opacity: 0.6"))));
  // a trigger the reviewer named: a class on the body, and the value with it on
  await act(page, { type: "row", id: transitionRow(v, "opacity") });
  await act(page, { type: "trigger", text: ".dim", on: "body" });
  await view(page, "v.open && v.open.state === '.dim on body'");
  await act(page, { type: "select", key: { at: 100, prop: "opacity" } });
  await act(page, { type: "key", what: "val", value: "0.5", done: true });
  await view(page, "v.open.dirty");
  await act(page, { type: "flip" });
  await f.waitForFunction(() => document.body.classList.contains("dim") && getComputedStyle(document.querySelector(".cta")).opacity === "0.5");
  await act(page, { type: "flip" });
  await f.waitForFunction(() => !document.body.classList.contains("dim") && getComputedStyle(document.querySelector(".cta")).opacity === "1");
  // opened again, the page's own value is not mistaken for what it was changed to
  await act(page, { type: "row", id: rowId(v, "spin") });
  await act(page, { type: "row", id: transitionRow(v, "opacity") });
  w = await view(page, "v.open && v.open.state === '.dim on body' && v.open.dirty");
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 2);
  note = await page.evaluate(() => window.__harness.notes[1]);
  assert.equal(note.motion.state, ".dim on body: opacity 1 → 0.3");
  assert.deepEqual(note.motion.values, [{ state: ".dim on body", prop: "opacity", from: "0.3", to: "0.5" }]);
  // the trigger taken away takes what was changed with it
  await f.waitForFunction(() => !window.__b42.busy() && document.adoptedStyleSheets.every((s) => [...s.cssRules].every((r) => !r.cssText.includes("opacity: 0.5"))));
  await act(page, { type: "select", key: { at: 100, prop: "opacity" } });
  await act(page, { type: "key", what: "val", value: "0.7", done: true });
  await view(page, "v.open.dirty");
  await act(page, { type: "untrigger", value: ".dim on body" });
  await view(page, "!v.open.dirty && v.open.states.length === 0");
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a trigger recorded after a scroll says so: in its chip's view, in the message and in the note", async () => {
  const { page, f, errors } = await open({ before: `
    const s = document.createElement("style");
    s.textContent = "nav { transition: opacity 140ms linear; } nav.stuck { opacity: 0.5; } body { min-height: 3000px; }";
    document.head.appendChild(s);
    addEventListener("scroll", () => document.querySelector("nav").classList.toggle("stuck", scrollY > 50));
  ` });
  const rows = (await view(page)).rows;
  await act(page, { type: "row", id: rows.find((r) => r.kind === "transition" && r.duration === 140).id });
  await view(page, "v.open && v.open.kind === 'transition' && v.open.timing.duration === 140");
  await act(page, { type: "record", on: true });
  await view(page, "v.open.recording");
  await f.evaluate(() => scrollTo(0, 400));
  await f.waitForFunction(() => Math.abs(+getComputedStyle(document.querySelector("nav")).opacity - 0.5) < 0.001 && !document.querySelector("nav").getAnimations().length);
  await act(page, { type: "record", on: false });
  const w = await view(page, "!v.open.recording && v.open.state !== null");
  assert.deepEqual([w.open.states, w.open.after], [[".stuck"], { ".stuck": "scroll" }]);
  await view(page, "/Recorded .stuck, set on scroll/.test(v.msg)");
  await act(page, { type: "timing", what: "duration", value: "400", done: true });
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const note = await page.evaluate(() => window.__harness.notes[0]);
  assert.deepEqual([note.motion.stateBy, note.motion.stateAfter], ["recorded", "scroll"]);
  assert.match(note.prompt, /a script makes the change, right after they scrolled the page/);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: an element put into the page before an edited one leaves the edit, its undo and what was sent with their element", async () => {
  const { page, f, errors } = await open({ before: `
    const s = document.createElement("style");
    s.textContent = ".cards .card:nth-of-type(2) { transition: opacity 170ms linear; } .cards .card:nth-of-type(2):hover { opacity: 0.5; }";
    document.head.appendChild(s);
    window.__second = document.querySelector(".cards .card:nth-of-type(2)");
    window.__second.style.transition = "opacity 170ms linear";
  ` });
  const rows = (await view(page)).rows;
  await act(page, { type: "row", id: rows.find((r) => r.kind === "transition" && r.duration === 170).id });
  await view(page, "v.open && v.open.kind === 'transition' && v.open.timing.duration === 170");
  await act(page, { type: "timing", what: "duration", value: "500", done: true });
  await act(page, { type: "timing", what: "duration", value: "900", done: true });
  await view(page, "v.open.timing.duration === 900 && v.open.dirty");
  /** Which cards the preview's rules are said of, and which the second card of the start is now. */
  const said = () => f.evaluate(() => {
    const cards = [...document.querySelectorAll(".cards .card")], out = [];
    for (const sheet of document.adoptedStyleSheets) for (const r of sheet.cssRules) if (/transition: opacity/.test(r.cssText)) out.push(cards.findIndex((c) => c.matches(r.selectorText)));
    return [out, cards.indexOf(window.__second)];
  });
  assert.deepEqual(await said(), [[1], 1]);
  // a card is put in before it: the rule is said of where it is now, not of the card that took its place
  await f.evaluate(() => document.querySelector(".cards").prepend(document.querySelector(".cards .card").cloneNode(true)));
  await frames(f, 4);
  assert.deepEqual(await said(), [[2], 2]);
  assert.equal((await view(page, "v.open && v.open.dirty")).open.timing.duration, 900);
  // a step back is the same element's
  await act(page, { type: "undo" });
  await view(page, "v.open.timing.duration === 500");
  assert.deepEqual(await said(), [[2], 2]);
  // sent, the preview that stays is its own too, when another is put in
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  await f.evaluate(() => document.querySelector(".cards").prepend(document.querySelector(".cards .card").cloneNode(true)));
  await frames(f, 4);
  assert.deepEqual(await said(), [[3], 3]);
  assert.deepEqual(errors, []);
  await page.close();
});

/** harness/sky.js in the page, started: a canvas drawn every frame, and an animation a script
 *  makes; its source map says both are in src/sky.ts. */
const SKY = `new Promise((done) => {
  const s = document.createElement("script");
  s.src = "./sky.js";
  s.onload = () => (window.startSky(), done());
  document.head.append(s);
})`;

test("hosted: a canvas a script draws to is listed and opened says how often, with what and from which line; the note tells the agent", async () => {
  const { page, errors } = await open({ before: SKY });
  let v = await view(page, "v.rows.some((r) => r.aside === 'canvas')");
  const row = v.rows.find((r) => r.aside === "canvas");
  assert.equal(row.kind, "frames");
  await act(page, { type: "row", id: row.id });
  v = await view(page, "v.open && v.open.kind === 'frames' && v.open.seen && !v.open.seen.watching && v.open.source && /sky/.test(v.open.source[0].at)");
  assert.equal(v.open.name, "canvas");
  const seen = Object.fromEntries(v.open.seen.props.map((p) => [p.prop, p.range]));
  assert.match(seen.redrawn, /^\d+ times a second$/);
  assert.equal(seen["drawing-calls"], "about 2 each time");
  assert.equal(seen.context, "2d");
  assert.equal(seen.size, "100 × 50px, drawn at 200 × 100");
  // the built file's line 6 is line 16 of what it was written in, by its source map
  assert.deepEqual(v.open.source[0], { at: "src/sky.ts:16", fn: "paint" });
  await act(page, { type: "note", text: "calmer" });
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const note = await page.evaluate(() => window.__harness.notes[0]);
  assert.equal(note.motion.kind, "frames");
  assert.equal(note.motion.name, "canvas");
  assert.match(note.prompt, /a script draws it in this <canvas>\. No CSS rule, keyframes or animation object holds it/);
  assert.match(note.prompt, /  redrawn \d+ times a second/);
  assert.match(note.prompt, /Where the drawing comes from, as the running page's stack and source maps say it[^\n]*\n  src\/sky\.ts:16 \(in paint\)/);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a script's animation says where animate() was called: the written file's line by a source map, the built place without one", async () => {
  const { page, errors, v } = await open({ before: SKY });
  await act(page, { type: "row", id: rowId(v, "glow") });
  let w = await view(page, "v.open && v.open.name === 'glow' && v.open.source && /sky\\.ts/.test(v.open.source[0].at)");
  assert.equal(w.open.source[0].at, "src/sky.ts:17");
  assert.match(w.open.css, /\/\/ Called at src\/sky\.ts:17 \(in (?:window\.)?startSky\)\n/);
  await act(page, { type: "note", text: "slower" });
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  const note = await page.evaluate(() => window.__harness.notes[0]);
  assert.match(note.prompt, /Where animate\(\) was called for it[^\n]*\n  src\/sky\.ts:17/);
  // the page's own inline script has no source map: its line in the page as served
  await act(page, { type: "row", id: rowId(v, "bob") });
  w = await view(page, "v.open && v.open.name === 'bob' && v.open.source");
  assert.match(w.open.source[0].at, /^harness\/motion-page\.html:\d+:\d+$/);
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: Only this draws the gradient the element lies on over the whole view, and Dark puts a flat colour in its place", async () => {
  const { page, f, errors, v } = await open({ before: `(() => {
    const h = document.querySelector(".hero");
    h.style.background = "linear-gradient(rgb(10, 10, 30), rgb(40, 20, 60))";
    h.querySelector("h2").style.color = "#fff";
  })()` });
  const rise = v.rows.findIndex((r) => r.text === "rise");
  await act(page, { type: "row", id: v.rows[rise + 1].id });
  await view(page, "v.open && v.open.name === 'rise'");
  await act(page, { type: "isolate", on: true });
  const w = await view(page, "v.isolate");
  assert.equal(w.backdrop, "dark");
  const root = () => f.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    return [cs.backgroundImage, cs.backgroundAttachment, getComputedStyle(document.body).backgroundColor];
  });
  assert.deepEqual(await root(), ["linear-gradient(rgb(10, 10, 30), rgb(40, 20, 60))", "fixed", "rgba(0, 0, 0, 0)"]);
  await act(page, { type: "backdrop", value: "light" });
  await view(page, "v.backdrop === 'light'");
  assert.equal((await root())[0], "none");
  await act(page, { type: "isolate", on: false });
  await view(page, "!v.isolate");
  assert.equal((await root())[0], "none");
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: a transition opens while a script's sent edit is still being worked on", async () => {
  const { page, errors, v } = await open({ delay: 3000 });
  const status = () => page.evaluate(() => window.__harness.notes[0]?.status);
  const ghost = v.rows.find((r) => r.kind === "transition" && r.aside === "background-color");
  await act(page, { type: "row", id: rowId(v, "bob") });
  await view(page, "v.open && v.open.kind === 'script'");
  await act(page, { type: "timing", what: "duration", value: "1600", done: true });
  await view(page, "v.open.dirty");
  await act(page, { type: "send", background: false });
  await page.waitForFunction(() => window.__harness.notes.length === 1);
  // (a script's sent edit is kept with no sheet of its own, until its note is done)
  assert.notEqual(await status(), "done");
  await act(page, { type: "row", id: ghost.id });
  const w = await view(page, "v.open && v.open.kind === 'transition'");
  assert.equal(w.open.name, "transition");
  assert.match(w.sel, /Book a demo/);
  assert.notEqual(await status(), "done", "the note is still being worked on: what it sent is still kept");
  assert.deepEqual(errors, []);
  await page.close();
});

test("hosted: undo and redo take the selection with the animation they open, and nothing opens on an element that is gone", async () => {
  const { page, f, errors, v } = await open();
  const shown = () => f.evaluate(() => [".hero h2", ".spinner"].map((s) => getComputedStyle(document.querySelector(s)).visibility).join());
  const rise = v.rows.findIndex((r) => r.text === "rise");
  await act(page, { type: "row", id: v.rows[rise + 1].id });
  await view(page, "v.open && v.open.name === 'rise'");
  await act(page, { type: "timing", what: "duration", value: "900", done: true });
  await view(page, "v.open.dirty && v.open.timing.duration === 900");
  // another element's animation, changed too
  await act(page, { type: "row", id: rowId(v, "spin") });
  await view(page, "v.open && v.open.name === 'spin'");
  await act(page, { type: "timing", what: "duration", value: "1200", done: true });
  await view(page, "v.open.dirty && v.open.timing.duration === 1200");
  // (Only this: everything but the selection is hidden, so where it is cannot be missed)
  await act(page, { type: "isolate", on: true });
  await view(page, "v.isolate");
  assert.equal(await shown(), "hidden,visible");
  await act(page, { type: "undo" });
  await view(page, "v.open && v.open.timing.duration === 900");
  // the step before it is the other element's animation: it is selected with it
  await act(page, { type: "undo" });
  const w = await view(page, "v.open && v.open.name === 'rise'");
  assert.equal(w.open.timing.duration, 700);
  assert.match(w.sel, /Ship calmer interfaces/);
  assert.equal(await shown(), "visible,hidden");
  // and forward again, to the animation of the element that was the selection before
  await act(page, { type: "redo" });
  const r = await view(page, "v.open && v.open.name === 'spin'");
  assert.match(r.sel, /\.spinner/);
  assert.equal(await shown(), "hidden,visible");
  // its element is taken out of the page: the step it belongs to opens nothing
  await f.evaluate(() => document.querySelector(".spinner").remove());
  await act(page, { type: "undo" });
  await view(page, "v.open && v.open.name === 'rise'");
  await act(page, { type: "redo" });
  const x = await view(page, "v.open === null");
  assert.match(x.sel, /Ship calmer interfaces/);
  assert.deepEqual(errors, []);
  await page.close();
});
