// End-to-end tests for the host's view of the page's variables (src/tokens/host.js): what the view
// says of a page's stylesheets, and what a value set does to the page, rule by rule. The harness
// plays the host (__harness.hostDocks, act, view); the page is written here, a test at a time,
// and served in place of the harness's facts page.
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

const PAGE = `
  :root {
    --theme: #111; --ld: light-dark(#fff, #000); --half: rgb(255 0 0 / 0.5); --p3: color(display-p3 1 0 0);
    --color-x: 15, 23, 42; --background: 0 0% 100%; --p: 0.5 0.2 240; --daisy: 49.12% 0.3096 275.75;
    --fg: #222; --bg: #eee; --font-size-3: 20px; --offset-1: 4px; --space-2: 8px; --ref: var(--theme);
  }
  .dark { --theme: #eee; }
  .card { color: var(--fg); background: var(--bg); @media (min-width: 1px) { --nested: 6px; } }
  .btn { color: var(--fg); background-color: var(--bg, white); border-color: rgba(var(--color-x), 0.5); fill: oklch(var(--daisy) / 0.5); }
  .link { color: var(--fg); background: var(--bg); padding: 8px; }
  .a { padding: 8px; } .b { padding: 8px; }
  @layer base { :root { --layered: red !important; } }
  @layer { :root { --anon: red !important; } }
  @property --reg { syntax: "<length>"; inherits: true; initial-value: 4px; }
  @scope (.card) { :scope { --scoped: 1px; } }
`;

/** A page with this stylesheet (and body), the tokens pane the host's and asked for. */
async function open(css, { html = "", body = "" } = {}) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/harness/facts.html", (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html lang="en" ${html}><head><meta charset="utf-8"><title>Tokens test page</title><style>${css}</style></head><body><div class="card">Card</div>${body}</body></html>`,
  }));
  await page.goto(`${base}/?delay=150&page=facts`);
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/facts.html"));
  await f.waitForFunction(() => document.querySelector("b42-review"));
  await page.evaluate(() => window.__harness.hostDocks(["tokens"]));
  await page.waitForFunction(() => window.__harness.view("tokens") === null);
  await act(page, { type: "view" });
  await page.waitForFunction(() => window.__harness.view("tokens")?.tokens);
  return { page, f, errors };
}

const act = (page, a) => page.evaluate((x) => window.__harness.act("tokens", x), a);
const view = (page) => page.evaluate(() => window.__harness.view("tokens"));
const token = async (page, name) => (await view(page)).tokens.find((t) => t.name === name);
const computed = (f, name) => f.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const near = (a, b, eps = 0.01) => Math.abs(a - b) <= eps;

test("a value set is one rule's: the other theme keeps its own, and a value put back is gone", async () => {
  const { page, f, errors } = await open(PAGE, { html: 'class="dark"' });
  let t = await token(page, "--theme");
  assert.deepEqual(t.where.map((w) => [w.scope, w.value, !!w.on]), [[":root", "#111", false], [".dark", "#eee", true]]);

  // No rule named: the one in effect, the dark theme's.
  await act(page, { type: "set", name: "--theme", value: "#0f0" });
  t = await token(page, "--theme");
  assert.equal(t.value, "#0f0");
  assert.deepEqual([t.where[1].set, t.where[1].was, t.where[0].set, t.set, t.held], ["#0f0", "#eee", undefined, undefined, undefined]);
  // (A variable that refers to it follows, without the rules being read again.)
  assert.equal((await token(page, "--ref")).value, "#0f0");
  await f.evaluate(() => document.documentElement.classList.remove("dark"));
  assert.equal(await computed(f, "--theme"), "#111");
  await f.evaluate(() => document.documentElement.classList.add("dark"));

  // The light theme's rule, named, while the dark one is in effect: the dark one still wins there.
  await act(page, { type: "set", name: "--theme", value: "#00f", scope: 0 });
  assert.equal(await computed(f, "--theme"), "#0f0");
  await f.evaluate(() => document.documentElement.classList.remove("dark"));
  assert.equal(await computed(f, "--theme"), "#00f");
  await f.evaluate(() => document.documentElement.classList.add("dark"));
  t = await token(page, "--theme");
  assert.deepEqual(t.where.map((w) => w.set), ["#00f", "#0f0"]);

  // One put back, then the other.
  await act(page, { type: "set", name: "--theme", value: "", scope: 0 });
  await f.evaluate(() => document.documentElement.classList.remove("dark"));
  assert.equal(await computed(f, "--theme"), "#111");
  await f.evaluate(() => document.documentElement.classList.add("dark"));
  assert.equal(await computed(f, "--theme"), "#0f0");
  await act(page, { type: "set", name: "--theme", value: "" });
  assert.equal(await computed(f, "--theme"), "#eee");
  t = await token(page, "--theme");
  assert.ok(t.where.every((w) => w.set === undefined && w.was === undefined));
  assert.equal(await f.evaluate(() => document.adoptedStyleSheets.length), 0);

  // "reset" puts back every one.
  await act(page, { type: "set", name: "--theme", value: "#abc" });
  await act(page, { type: "set", name: "--fg", value: "#abc" });
  await act(page, { type: "reset" });
  assert.equal(await computed(f, "--theme"), "#eee");
  assert.equal(await computed(f, "--fg"), "#222");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a set sends the tokens only, and only the changed ones are new", async () => {
  const { page, errors } = await open(PAGE);
  const before = await page.evaluate(() => window.__harness.panel.length);
  await act(page, { type: "set", name: "--fg", value: "#333" });
  const sent = await page.evaluate((n) => window.__harness.panel.slice(n).filter((m) => m.panel === "tokens").map((m) => Object.keys(m.part || { whole: 1 })), before);
  assert.deepEqual(sent, [["tokens"]]);
  const t = await token(page, "--fg");
  assert.deepEqual([t.value, t.where[0].set, t.where[0].was], ["#333", "#333", "#222"]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a colour is what the engine reads: light-dark() its own, an alpha kept, numbers alone wrapped as their uses wrap them", async () => {
  const { page, errors } = await open(PAGE);
  const v = await view(page);
  const by = Object.fromEntries(v.tokens.map((t) => [t.name, t]));
  // (Read after --half and before --p3, both red: white, in a light page.)
  assert.equal(by["--ld"].kind, "colour");
  assert.ok(near(by["--ld"].lch[0], 1) && by["--ld"].lch[1] === 0 && by["--ld"].lch[3] === 1, JSON.stringify(by["--ld"].lch));
  assert.ok(near(by["--half"].lch[0], 0.628) && near(by["--half"].lch[1], 0.2577) && near(by["--half"].lch[2], 29.23, 0.1) && by["--half"].lch[3] === 0.5, JSON.stringify(by["--half"].lch));
  // Wide gamut is not cut to sRGB: more chroma than sRGB's red.
  assert.ok(by["--p3"].lch[1] > 0.28, JSON.stringify(by["--p3"].lch));
  assert.ok(by["--theme"].where[0].lch && near(by["--theme"].where[0].lch[0], 0.178, 0.02));

  assert.deepEqual([by["--color-x"].kind, by["--color-x"].css, by["--color-x"].bare], ["colour", "rgb(15, 23, 42)", { fn: "rgb", commas: true }]);
  assert.ok(near(by["--color-x"].lch[0], 0.208, 0.01), JSON.stringify(by["--color-x"].lch));
  assert.deepEqual([by["--background"].css, by["--background"].bare], ["hsl(0 0% 100%)", { fn: "hsl" }]);
  // No use wraps --p and its name says nothing: three numbers, not a colour. --daisy is wrapped.
  assert.equal(by["--p"].kind, "other");
  assert.deepEqual([by["--daisy"].css, by["--daisy"].bare], ["oklch(49.12% 0.3096 275.75)", { fn: "oklch" }]);
  assert.ok(near(by["--daisy"].lch[0], 0.4912) && near(by["--daisy"].lch[2], 275.75));
  assert.deepEqual(errors, []);
  await page.close();
});

test("a dark page's light-dark() is its dark colour", async () => {
  const { page, errors } = await open(`:root { color-scheme: dark; --ld: light-dark(#fff, #000); }`);
  const t = await token(page, "--ld");
  assert.ok(t.lch[0] === 0 && t.lch[1] === 0, JSON.stringify(t.lch));
  assert.deepEqual(errors, []);
  await page.close();
});

test("rules found where they are: nested in an at-rule, in a layer, a scope, a shadow root, the root's own style; @property", async () => {
  const { page, f, errors } = await open(PAGE, {
    html: 'style="--inline: 3px"',
    body: `<my-card><template shadowrootmode="open"><style>:host { --in-shadow: 2px; }</style><slot></slot></template></my-card><p style="margin: var(--inline)">p</p>`,
  });
  const v = await view(page);
  const by = Object.fromEntries(v.tokens.map((t) => [t.name, t]));
  assert.deepEqual(by["--nested"].where, [{ scope: "@media (min-width: 1px) .card", value: "6px" }]);
  assert.equal(by["--nested"].local, true);
  assert.equal(by["--layered"].where[0].scope, "@layer base :root");
  assert.equal(by["--anon"].where[0].scope, "@layer :root");
  assert.equal(by["--scoped"].where[0].scope, "@scope (.card) :scope");
  assert.equal(by["--in-shadow"].where[0].scope, "<my-card> :host");
  assert.deepEqual(by["--inline"].where, [{ scope: "<html style>", value: "3px", on: true }]);
  assert.equal(by["--inline"].uses, 1);
  assert.deepEqual(by["--reg"].registered, { syntax: "<length>", inherits: true, initial: "4px" });
  assert.deepEqual(by["--reg"].where, []);

  // A rule's value set where it is: the nested one inside its media query, on the card only.
  await act(page, { type: "set", name: "--nested", value: "9px", scope: 0 });
  assert.equal(await f.evaluate(() => getComputedStyle(document.querySelector(".card")).getPropertyValue("--nested").trim()), "9px");
  assert.equal(await computed(f, "--nested"), "");
  // The shadow root's, from outside, on the host.
  await act(page, { type: "set", name: "--in-shadow", value: "5px", scope: 0 });
  assert.equal(await f.evaluate(() => getComputedStyle(document.querySelector("my-card")).getPropertyValue("--in-shadow").trim()), "5px");
  // The root element's own style, and back.
  await act(page, { type: "set", name: "--inline", value: "7px" });
  assert.equal(await computed(f, "--inline"), "7px");
  assert.deepEqual((await token(page, "--inline")).where, [{ scope: "<html style>", value: "3px", on: true, set: "7px", was: "3px" }]);
  await act(page, { type: "refresh" });
  assert.deepEqual((await token(page, "--inline")).where, [{ scope: "<html style>", value: "3px", on: true, set: "7px", was: "3px" }]);
  await act(page, { type: "reset" });
  assert.equal(await f.evaluate(() => document.documentElement.getAttribute("style")), "--inline: 3px;");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a value the page's own declaration holds: written into the layer it is in, then on the root element, and said when neither holds", async () => {
  const { page, f, errors } = await open(PAGE);
  // An important one in a named layer: the same layer, after it.
  await act(page, { type: "set", name: "--layered", value: "blue" });
  assert.equal(await computed(f, "--layered"), "blue");
  assert.equal((await token(page, "--layered")).held, undefined);
  assert.equal(await f.evaluate(() => document.documentElement.style.getPropertyValue("--layered")), "");
  // In a layer of no name: on the root element itself; gone when put back.
  await act(page, { type: "set", name: "--anon", value: "blue" });
  assert.equal(await computed(f, "--anon"), "blue");
  assert.equal((await token(page, "--anon")).held, undefined);
  assert.equal(await f.evaluate(() => document.documentElement.style.getPropertyValue("--anon")), "blue");
  await act(page, { type: "set", name: "--anon", value: "" });
  assert.equal(await computed(f, "--anon"), "red");
  assert.equal(await f.evaluate(() => document.documentElement.hasAttribute("style") && document.documentElement.getAttribute("style") !== ""), false);
  // A registered length will not be a colour.
  await act(page, { type: "set", name: "--reg", value: "red" });
  let t = await token(page, "--reg");
  assert.deepEqual([t.set, t.was, t.held, t.value], ["red", "4px", true, "4px"]);
  await act(page, { type: "set", name: "--reg", value: "12px" });
  t = await token(page, "--reg");
  assert.deepEqual([t.set, t.held, t.value], ["12px", undefined, "12px"]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("pairs of colours a rule uses together; a size's kind from its name's words; a literal's variables", async () => {
  const { page, errors } = await open(PAGE);
  const v = await view(page);
  assert.deepEqual(v.pairs, [{ fg: "--fg", bg: "--bg", rules: 3, where: [".card", ".btn", ".link"] }]);
  // 8px is written three times: --space-2 says it; --offset-1 and --font-size-3 are no spacing.
  const eight = v.loose.find((l) => l.kind === "space" && l.value === "8px");
  assert.deepEqual([eight.rules, eight.tokens], [3, ["--space-2"]]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("of more variables than are listed, the ones the page uses are kept, in the order of their names", async () => {
  let css = ":root {";
  for (let i = 0; i < 2100; i++) css += `--a${String(i).padStart(4, "0")}: ${i}px;`;
  css += "--zz-used: 1px; --zz-unused: 2px; } .x { margin: var(--zz-used); } .y { padding: var(--zz-used); }";
  const { page, errors } = await open(css);
  const v = await view(page);
  const names = v.tokens.map((t) => t.name);
  assert.equal(v.partial, true);
  assert.equal(names.length, 2000);
  assert.ok(names.includes("--zz-used") && !names.includes("--zz-unused"));
  assert.equal(names.at(-1), "--zz-used");
  assert.equal(names[0], "--a0000");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a value the code now says itself is no longer set", async () => {
  const { page, f, errors } = await open(`:root { --x: 1px; }`);
  await act(page, { type: "set", name: "--x", value: "2px" });
  assert.equal((await token(page, "--x")).where[0].set, "2px");
  await f.evaluate(() => (document.querySelector("style").textContent = ":root { --x: 2px; }"));
  await act(page, { type: "refresh" });
  const t = await token(page, "--x");
  assert.deepEqual(t.where, [{ scope: ":root", value: "2px", on: true }]);
  assert.equal(await f.evaluate(() => document.adoptedStyleSheets.length), 0);
  assert.deepEqual(errors, []);
  await page.close();
});
