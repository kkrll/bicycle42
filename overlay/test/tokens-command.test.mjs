// The host's commands on the page's design tokens (tokenCommand in src/tokens/command.js), in the
// harness, by the door the host uses: window.__b42.variantCommand. The page is written here, a
// test at a time, and served in place of the harness's facts page.
// CHROMIUM=/path/to/chrome overrides the browser. Run: node --test test/tokens-command.test.mjs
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
    --brand: #c00; --link: var(--brand); --space: 8px; --radius: 0; --lead: 1.5; --quick: 200ms; --out: ease-out;
    --shadow-sm: 0 1px 2px rgb(0 0 0 / 0.2); --font-body: Georgia, serif; --background: 0 0% 100%;
    --hero: url(hero.png); --spin: turn-round; --say: "Hello";
  }
  .dark { --brand: #f88; }
  .card { background: var(--brand); padding: var(--space); --card-gap: 6px; }
  .card p { color: hsl(var(--background)); }
`;

/** The page; the tokens pane is the host's, and is not shown until asked (view). */
async function open(css = PAGE, { html = "" } = {}) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/harness/facts.html", (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><html lang="en" ${html}><head><meta charset="utf-8"><title>Tokens</title><style id="css">${css}</style></head><body><div class="card"><p>Card</p></div></body></html>`,
  }));
  await page.goto(`${base}/?delay=150&page=facts`);
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/facts.html"));
  await f.waitForFunction(() => document.querySelector("b42-review"));
  await page.evaluate(() => window.__harness.hostDocks(["tokens"]));
  return { page, f, errors };
}
/** A command's result, or { error }. */
const cmd = (f, op, key, value) => f.evaluate((c) => {
  try {
    return window.__b42.variantCommand(c);
  } catch (err) {
    return { error: err.message };
  }
}, { op: `tokens.${op}`, ...(key === undefined ? {} : { key }), ...(value === undefined ? {} : { value }) });
const act = (page, a) => page.evaluate((x) => window.__harness.act("tokens", x), a);
const show = async (page) => {
  await act(page, { type: "view" });
  await page.waitForFunction(() => window.__harness.view("tokens")?.tokens);
};
const token = (page, name) => page.evaluate((n) => window.__harness.view("tokens").tokens.find((t) => t.name === n), name);
const at = (f, name, sel = "html") => f.evaluate(([n, s]) => getComputedStyle(document.querySelector(s)).getPropertyValue(n).trim(), [name, sel]);
const css = (f) => f.evaluate(() => [...document.styleSheets].map((s) => [...s.cssRules].map((r) => r.cssText).join("\n")).join("\n"));
const NONE = { changes: [], partial: false, reviewer: 0 };

test("list gives the visual tokens; set shows on the whole page; diff says it; reset puts the rules back as they were", async () => {
  const { page, f, errors } = await open();
  const was = await css(f);
  const all = await cmd(f, "list");
  const by = Object.fromEntries(all.tokens.map((t) => [t.name, t]));
  assert.deepEqual(Object.fromEntries(all.tokens.map((t) => [t.name, t.kind])), {
    "--background": "color", "--brand": "color", "--card-gap": "size", "--font-body": "font", "--lead": "number", "--link": "color",
    "--out": "ease", "--quick": "time", "--radius": "number", "--shadow-sm": "shadow", "--space": "size",
  });
  assert.deepEqual([all.total, all.partial, all.unread], [11, false, 0]);
  assert.deepEqual(by["--link"], { name: "--link", kind: "color", value: "#c00", uses: 0, scope: ":root", written: "var(--brand)" });
  assert.equal(by["--background"].wrap, "hsl");
  assert.equal(by["--card-gap"].local, true);
  assert.deepEqual((await cmd(f, "list", "SPACE")).tokens.map((t) => t.name), ["--space"]);

  assert.deepEqual(await cmd(f, "set", "--brand", "oklch(0.7 0.2 150)"), { name: "--brand", value: "oklch(0.7 0.2 150)", was: "#c00", shown: "oklch(0.7 0.2 150)", scope: ":root", changed: true });
  assert.equal(await at(f, "--link"), "oklch(0.7 0.2 150)");
  assert.equal(await at(f, "background-color", ".card"), "oklch(0.7 0.2 150)");
  assert.deepEqual((await cmd(f, "set", "--space", "20px")).was, "8px");
  assert.equal(await at(f, "padding-top", ".card"), "20px");
  const diff = await cmd(f, "diff");
  assert.deepEqual(diff.changes.map((c) => [c.name, c.was, c.value]), [["--brand", "#c00", "oklch(0.7 0.2 150)"], ["--space", "8px", "20px"]]);
  assert.equal((await cmd(f, "list", "--brand")).tokens[0].preview, true);

  assert.deepEqual(await cmd(f, "reset", "--brand"), { reset: ["--brand"], reviewer: 0 });
  assert.equal(await at(f, "--brand"), "#c00");
  assert.equal(await at(f, "--space"), "20px"); // (another of the script's, still there)
  assert.deepEqual(await cmd(f, "reset"), { reset: ["--space"], reviewer: 0 });
  assert.deepEqual(await cmd(f, "reset"), { reset: [], reviewer: 0 });
  assert.deepEqual(await cmd(f, "diff"), NONE);
  assert.equal(await css(f), was);
  assert.equal(await f.evaluate(() => document.adoptedStyleSheets.length), 0);
  // Nothing was sent for it: no note, no view.
  assert.equal(await page.evaluate(() => window.__harness.view("tokens") ?? null), null);
  assert.deepEqual(errors, []);
  await page.close();
});

test("each kind takes its own values and nothing else", async () => {
  const { page, f, errors } = await open();
  const was = await css(f);
  for (const [name, value] of [
    ["--brand", "var(--link-none)"], ["--brand", "url(x.png)"], ["--brand", "red; color: blue"], ["--brand", "red } * { color: red"], ["--brand", "red !important"],
    ["--brand", "red /* x"], ["--brand", "rgb(1 2 3"], ["--brand", "inherit"], ["--brand", "12px"], ["--brand", "attr(title)"], ["--brand", "env(x)"], ["--brand", "\\72 ed"],
    ["--brand", "var(--link)"], ["--brand", "var(--brand)"], ["--brand", "var(--space, red)"], ["--brand", "a".repeat(201)], ["--brand", ""], ["--brand", 5],
    ["--space", "red"], ["--space", "auto"], ["--space", "20000px"], ["--space", "calc(infinity * 1px)"], ["--space", "8px 8px"],
    ["--lead", "2px"], ["--quick", "2"], ["--out", "ease-ish"], ["--shadow-sm", "red"], ["--font-body", '"Inter"'],
    ["--background", "#fff"], ["--background", "0, 0%, 50%"], ["--background", "0 0% 50% / 0.5"],
    ["--hero", "red"], ["--spin", "other"], ["--say", "x"], ["--nope", "red"], ["brand", "red"], ["--brand{", "red"],
  ]) assert.ok((await cmd(f, "set", name, value)).error, `${name}: ${value}`);
  assert.match((await cmd(f, "set", "--brand", "var(--link)")).error, /made of itself/);
  assert.match((await cmd(f, "set", "--space", "red")).error, /length with its unit/);
  assert.match((await cmd(f, "set")).error, /token's name/);
  assert.match((await cmd(f, "nope")).error, /Unknown tokens command/);
  assert.equal(await css(f), was);
  assert.deepEqual(await cmd(f, "diff"), NONE);

  for (const [name, value] of [
    ["--link", "color-mix(in oklch, var(--brand) 80%, white)"], ["--space", "clamp(4px, 2vw, 1.5rem)"], ["--radius", "12px"], ["--lead", "1.25"], ["--quick", "0.4s"],
    ["--out", "cubic-bezier(0.2, 0, 0, 1)"], ["--shadow-sm", "none"], ["--shadow-sm", "inset 0 2px 8px var(--brand)"], ["--font-body", "Inter, sans-serif"], ["--background", "210 40% 98%"], ["--card-gap", "10px"],
  ]) {
    const got = await cmd(f, "set", name, value);
    assert.deepEqual([got.error, got.value, got.changed, got.held], [undefined, value, true, undefined], name);
  }
  assert.equal(await at(f, "--card-gap", ".card"), "10px");
  // What the code says is no change.
  assert.equal((await cmd(f, "set", "--lead", "1.5")).changed, false);
  assert.ok(!(await cmd(f, "diff")).changes.some((c) => c.name === "--lead"));
  await cmd(f, "reset");
  assert.equal(await css(f), was);
  assert.deepEqual(errors, []);
  await page.close();
});

test("the reviewer's values are theirs: not written over, not put back; theirs over a script's is theirs too", async () => {
  const { page, f, errors } = await open();
  await show(page);
  await act(page, { type: "set", name: "--space", value: "11px" });
  assert.match((await cmd(f, "set", "--space", "30px")).error, /reviewer has changed --space/);
  await cmd(f, "set", "--brand", "#00f");
  // It is in the view as a change, with what it was.
  let t = await token(page, "--brand");
  assert.deepEqual([t.value, t.where[0].set, t.where[0].was], ["#00f", "#00f", "#c00"]);
  assert.equal((await cmd(f, "diff")).reviewer, 1);

  // Put back by the reviewer in the view: the script has none.
  await act(page, { type: "set", name: "--brand", value: "", scope: 0 });
  assert.equal(await at(f, "--brand"), "#c00");
  assert.deepEqual((await cmd(f, "diff")).changes, []);

  // Changed by the reviewer: a reset leaves it, the view up or down.
  await cmd(f, "set", "--brand", "#00f");
  await act(page, { type: "set", name: "--brand", value: "#0f0", scope: 0 });
  await cmd(f, "set", "--lead", "2");
  await act(page, { type: "stop" });
  assert.deepEqual(await cmd(f, "reset", "--brand"), { reset: [], reviewer: 2 });
  assert.deepEqual(await cmd(f, "reset"), { reset: ["--lead"], reviewer: 2 });
  assert.deepEqual([await at(f, "--brand"), await at(f, "--space"), await at(f, "--lead")], ["#0f0", "11px", "1.5"]);

  // The view's own "reset" takes a script's too.
  await cmd(f, "set", "--lead", "2");
  await show(page);
  await act(page, { type: "reset" });
  assert.equal(await at(f, "--lead"), "1.5");
  assert.deepEqual(await cmd(f, "diff"), NONE);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a value is the theme's in effect; it stays a script's through a hot reload, and goes where the code takes it", async () => {
  const { page, f, errors } = await open(PAGE, { html: 'class="dark"' });
  const set = await cmd(f, "set", "--brand", "#0ff");
  assert.deepEqual([set.scope, set.was], [".dark", "#f88"]);
  await f.evaluate(() => document.documentElement.classList.remove("dark"));
  assert.equal(await at(f, "--brand"), "#c00");
  await cmd(f, "set", "--brand", "#00f");
  assert.deepEqual((await cmd(f, "diff")).changes.map((c) => [c.scope, c.value]), [[".dark", "#0ff"], [":root", "#00f"]]);

  const swap = (text) => f.evaluate((x) => {
    const s = document.createElement("style");
    s.textContent = x;
    document.getElementById("css")?.replaceWith(s);
    s.id = "css";
  }, text);
  await swap(PAGE);
  await f.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--brand").trim() === "#00f");
  assert.equal((await cmd(f, "diff")).changes.length, 2);
  await swap(PAGE.replace("--brand: #c00", "--brand: #00f"));
  await f.waitForFunction(() => window.__b42.variantCommand({ op: "tokens.diff" }).changes.length === 1);
  assert.deepEqual((await cmd(f, "reset")).reset, ["--brand"]);
  assert.equal(await at(f, "--brand"), "#00f");
  await f.evaluate(() => document.documentElement.classList.add("dark"));
  assert.equal(await at(f, "--brand"), "#f88");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a reply is bounded, and so is how many are set; the rest is found by name", async () => {
  const many = Array.from({ length: 1500 }, (_, i) => `--shadow-with-a-long-name-${i}: 0 1px 2px rgb(0 0 0 / 0.2), 0 4px 8px rgb(0 0 0 / 0.1);`).join("\n");
  const { page, f, errors } = await open(`:root { ${many} --one-more: 1px; } .a { margin: var(--one-more); }`);
  const all = await cmd(f, "list");
  assert.ok(JSON.stringify(all).length < 60 * 1024);
  assert.deepEqual([all.total, all.partial], [1501, true]);
  assert.ok(all.tokens.some((t) => t.name === "--one-more")); // (the ones in use come first)
  assert.equal((await cmd(f, "list", "name-1499")).tokens.length, 1);
  const said = await f.evaluate(() => {
    for (let i = 0; i < 40; i++) window.__b42.variantCommand({ op: "tokens.set", key: `--shadow-with-a-long-name-${i}`, value: "none" });
    try {
      window.__b42.variantCommand({ op: "tokens.set", key: "--one-more", value: "2px" });
    } catch (err) {
      return err.message;
    }
  });
  assert.match(said, /40 token previews/);
  assert.equal((await cmd(f, "diff")).changes.length, 40);
  assert.equal((await cmd(f, "reset")).reset.length, 40);
  assert.deepEqual(errors, []);
  await page.close();
});
