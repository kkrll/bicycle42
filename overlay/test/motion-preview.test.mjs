// A transition opened in motion mode plays as an animation does: run once on the page for real,
// read every few ms and copied into a paused animation of ours (open.js, preview), which is
// scrubbed. These check that what is shown is the browser's own motion (a turn past 180°, the
// way in timed by the state's rules, a delayed visibility step, @starting-style), that the copy is
// never listed as the page's, and that the page hears nothing of the scrubbing. Same set-up as
// motion.test.mjs. Run: node --test test/motion-preview.test.mjs
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { serve } from "../scripts/serve.mjs";

const CANDIDATES = [process.env.CHROMIUM, "/usr/bin/chromium", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"].filter(Boolean);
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

const CSS = `
  .pv { width: 80px; height: 30px; margin: 8px; background: #888; }
  .pv-rot { transition: transform 400ms linear; } .pv-rot.on { transform: rotate(270deg); }
  .pv-in { transition: translate 600ms ease-in; } .pv-in.on { translate: 100px 0; transition: translate 150ms linear; }
  .pv-vis { opacity: 0.2; visibility: hidden; transition: opacity 300ms linear, visibility 0s 300ms; } .pv-vis.on { opacity: 1; visibility: visible; }
  .pv-pop { display: none; transition: opacity 300ms linear, display 300ms allow-discrete; } .pv-pop.on { display: block; }
  @starting-style { .pv-pop.on { opacity: 0; } }
  .pv-none { transition: opacity 200ms; }
  .pv-jump { display: none; transition: opacity 200ms; } .pv-jump.on { display: block; opacity: 1; }
  .pv-busy { transition: opacity 5s linear; } .pv-busy.go { opacity: 0; }
  .pv-ghost { opacity: 0; animation: pv-turn 1s linear infinite; } @keyframes pv-turn { to { rotate: 1turn; } }`;
const ELS = ["rot", "in", "vis", "pop", "none", "jump", "busy", "ghost"];

async function open() {
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/?delay=150&page=motion`);
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/motion-page.html"));
  await f.waitForFunction(() => document.querySelector("b42-review") && document.documentElement.hasAttribute("data-b42-review"));
  await f.evaluate(([css, els]) => {
    const s = document.createElement("style");
    s.textContent = css;
    document.head.appendChild(s);
    const box = document.createElement("section");
    box.style.cssText = "position: absolute; top: 0; left: 0; z-index: 5; background: white";
    for (const k of els) {
      const d = document.createElement("div");
      d.className = `pv pv-${k}`;
      d.textContent = `Preview ${k}`;
      box.appendChild(d);
    }
    document.body.prepend(box);
    window.__heard = [];
    for (const t of ["transitionrun", "transitionstart", "transitionend", "transitioncancel"])
      document.addEventListener(t, (e) => e.target.classList.contains("pv") && window.__heard.push(`${t} ${e.target.className}`), true);
  }, [CSS, ELS]);
  await page.evaluate(() => window.__harness.hostDocks(["motion"]));
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "motion" }));
  const v = await view(page, "v.on && v.rows.length > 0");
  return { page, f, errors, v };
}
async function view(page, fn = "true", timeout = 3000) {
  await page.waitForFunction((src) => {
    const v = window.__harness.view("motion");
    return !!v && new Function("v", `return (${src})`)(v);
  }, fn, { timeout });
  return page.evaluate(() => window.__harness.view("motion"));
}
const act = (page, a) => page.evaluate((x) => window.__harness.act("motion", x), a);
const frames = (f, n = 2) => f.evaluate((k) => new Promise((done) => {
  const step = () => (k-- > 0 ? requestAnimationFrame(step) : done());
  step();
}), n);
/** Opens the transition of `.pv-<k>`, by its row. */
async function openPv(page, v, k) {
  const row = v.rows.find((r) => r.kind === "transition" && r.text.includes(`Preview ${k}`)) || v.rows.find((r) => r.kind === "transition" && r.text === `.pv-${k}`);
  assert.ok(row, v.rows.map((r) => `${r.kind}:${r.text}`).join(" | "));
  await act(page, { type: "row", id: row.id });
  return (await view(page, `v.open && v.open.kind === 'transition' && v.rows.some((r) => r.id === ${JSON.stringify(row.id)} && r.on)`)).open;
}
const style = (f, k, prop) => f.evaluate(([k, p]) => getComputedStyle(document.querySelector(`.pv-${k}`)).getPropertyValue(p), [k, prop]);
const angle = (m) => {
  const [a, b] = m.match(/matrix\(([^)]*)\)/)[1].split(",").map(Number);
  return (Math.round((Math.atan2(b, a) * 180) / Math.PI) + 360) % 360;
};

test("a transition opens on its visible end and is scrubbed: half way is half way, a turn of 270° goes through 135°, not the short way", async () => {
  const { page, f, errors, v } = await open();
  const o = await openPv(page, v, "rot");
  assert.equal(o.state, ".on");
  assert.equal(o.still, false);
  // parked at the end (the state on), and the class it is put on with is not left on the page
  await frames(f);
  assert.equal(angle(await style(f, "rot", "transform")), 270);
  assert.equal(await f.evaluate(() => document.querySelector(".pv-rot").className), "pv pv-rot");
  await act(page, { type: "seek", p: 0.5 });
  await frames(f);
  assert.equal(angle(await style(f, "rot", "transform")), 135);
  await act(page, { type: "seek", p: 0.25 });
  await frames(f);
  assert.equal(angle(await style(f, "rot", "transform")), 68); // (67.5)
  // the playhead says where it is; Play plays it from there, as an animation, and it ends at the state
  assert.equal((await view(page, "v.clock.pos !== null && Math.abs(v.clock.pos - 0.25) < 0.01")).clock.on, false);
  await act(page, { type: "play" });
  await view(page, "v.clock.playing");
  await view(page, "!v.clock.playing && v.clock.pos > 0.99");
  assert.equal(angle(await style(f, "rot", "transform")), 270);
  assert.deepEqual(errors, []);
  await page.close();
});

test("the way in is timed as the state's rules say (not the element's own way back), and a lane that only waits is a step", async () => {
  const { page, f, errors, v } = await open();
  let o = await openPv(page, v, "in");
  assert.deepEqual([o.T, o.timing.duration, o.timing.easing], [150, 150, "linear"]);
  await act(page, { type: "seek", p: 0.5 });
  await frames(f);
  assert.equal(await style(f, "in", "translate"), "50px");
  o = await openPv(page, v, "vis");
  const vis = o.lanes.find((l) => l.prop === "visibility");
  assert.ok(vis, o.lanes.map((l) => l.prop).join(" "));
  assert.deepEqual(vis.keys.map((k) => [k.at, k.value]), [[0, "hidden"], [100, "visible"]]);
  assert.equal(vis.eases[0], "steps(1, end)");
  // hidden while it waits, seen at its end
  await act(page, { type: "seek", p: 0.5 });
  await frames(f);
  assert.deepEqual([await style(f, "vis", "opacity"), await style(f, "vis", "visibility")], ["0.6", "hidden"]);
  await act(page, { type: "seek", p: 1 });
  await frames(f);
  assert.equal(await style(f, "vis", "visibility"), "visible");
  assert.deepEqual(errors, []);
  await page.close();
});

test("what enters from display:none moves from its @starting-style; with no state that changes it, no end is made up", async () => {
  const { page, f, errors, v } = await open();
  const o = await openPv(page, v, "pop");
  assert.equal(o.state, ".on");
  assert.deepEqual(o.lanes.find((l) => l.prop === "opacity").keys.map((k) => k.value), ["0", "1"]);
  await act(page, { type: "seek", p: 0 });
  await frames(f);
  assert.deepEqual([await style(f, "pop", "display"), await style(f, "pop", "opacity")], ["block", "0"]);
  await act(page, { type: "seek", p: 0.5 });
  await frames(f);
  assert.ok(Math.abs(+(await style(f, "pop", "opacity")) - 0.5) < 0.05);
  // let go of (another thing opened): as the page has it, hidden
  const n = await openPv(page, v, "none");
  assert.deepEqual([n.still, n.lanes.length, n.timing.duration], [true, 0, 200]);
  assert.equal(await style(f, "pop", "display"), "none");
  assert.deepEqual(errors, []);
  await page.close();
});

test("the copy is ours: the page's list never has it, the page hears the transition once per open and nothing of the scrubbing, and leaving takes it off", async () => {
  const { page, f, errors, v } = await open();
  const scripts = (w) => w.rows.filter((r) => r.kind === "script").length;
  const had = scripts(v);
  await openPv(page, v, "rot");
  await frames(f);
  const heard = await f.evaluate(() => window.__heard.splice(0));
  assert.deepEqual(heard, ["transitionrun pv pv-rot", "transitionstart pv pv-rot", "transitioncancel pv pv-rot"]);
  for (const p of [0, 0.3, 0.7, 1, 0.5, 0.1]) await act(page, { type: "seek", p });
  await act(page, { type: "play" });
  await view(page, "!v.clock.playing && v.clock.pos > 0.99");
  await frames(f, 3);
  assert.deepEqual(await f.evaluate(() => window.__heard.splice(0)), []);
  // an edit makes it again, from the page with the edit (the page hears that run once), and a scan (undo) lists nothing new
  await act(page, { type: "timing", what: "duration", value: "800", done: true });
  let w = await view(page, "v.open.T === 800");
  assert.equal(await f.evaluate(() => document.querySelector(".pv-rot").getAnimations().filter((a) => !(a instanceof CSSTransition)).length), 1);
  await act(page, { type: "seek", p: 0.5 });
  await frames(f);
  assert.equal(angle(await style(f, "rot", "transform")), 135);
  await act(page, { type: "undo" });
  w = await view(page, "v.open.T === 400");
  assert.equal(scripts(w), had);
  // played on the page: the real class, and our copy gone meanwhile
  await act(page, { type: "flip" });
  await view(page, "v.clock.on");
  assert.equal(await f.evaluate(() => document.querySelector(".pv-rot").classList.contains("on")), true);
  assert.equal(await f.evaluate(() => document.querySelector(".pv-rot").getAnimations().filter((a) => !(a instanceof CSSTransition)).length), 0);
  await act(page, { type: "flip" });
  // motion mode off: nothing of ours is left, the element as the page has it
  await act(page, { type: "seek", p: 0.5 });
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "notes" }));
  await frames(f);
  assert.equal(await f.evaluate(() => document.querySelector(".pv-rot").getAnimations().filter((a) => !(a instanceof CSSTransition)).length), 0);
  assert.equal(await style(f, "rot", "transform"), "none");
  assert.deepEqual(errors, []);
  await page.close();
});

test("the page's own transition running elsewhere goes on while one is opened and closed", async () => {
  const { page, f, errors, v } = await open();
  await f.evaluate(() => document.querySelector(".pv-busy").classList.add("go"));
  await frames(f, 6);
  const before = await f.evaluate(() => document.querySelector(".pv-busy").getAnimations()[0]?.currentTime ?? null);
  assert.ok(before !== null, "the page's transition runs");
  await openPv(page, v, "rot");
  await act(page, { type: "seek", p: 0.5 });
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "preview" }));
  await frames(f, 4);
  const after = await f.evaluate(() => {
    const el = document.querySelector(".pv-busy"), a = el.getAnimations()[0];
    return { t: a ? a.currentTime : null, op: +getComputedStyle(el).opacity };
  });
  assert.ok(after.t !== null && after.t > before && after.op > 0.5, JSON.stringify({ before, after }));
  assert.ok(!(await f.evaluate(() => window.__heard.join(" "))).includes("transitioncancel pv pv-busy"));
  assert.deepEqual(errors, []);
  await page.close();
});

test("a state that only jumps (display:none, no @starting-style) changes something: Play on page stays, its lane is at its end from the start", async () => {
  const { page, errors, v } = await open();
  const o = await openPv(page, v, "jump");
  assert.equal(o.still, false);
  const w = await view(page, "v.open && v.msg !== ''");
  assert.match(w.msg, /jumps in/);
  const op = o.lanes.find((l) => l.prop === "opacity");
  assert.ok(op && op.keys.length === 1 && op.keys[0].at === 0 && op.keys[0].value === "1", `at its end from the start: ${JSON.stringify(o.lanes)}`);
  assert.deepEqual(errors, []);
  await page.close();
});

test("an element at opacity 0 that only turns is not in view", async () => {
  const { page, errors } = await open();
  const v = await view(page, "v.rows.some((r) => r.text === 'pv-turn' || /Preview ghost/.test(r.text))");
  const rows = v.rows.map((r) => ("group" in r ? `#${r.group}` : r.text));
  const here = rows.indexOf("#In view") < 0 ? [] : rows.slice(1, rows.findIndex((x, i) => i > 0 && x.startsWith("#")));
  assert.ok(!here.some((t) => /Preview ghost/.test(t)), rows.join(" | "));
  assert.deepEqual(errors, []);
  await page.close();
});
