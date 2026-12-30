// End-to-end tests for the host's view of the page's variables (src/tokens/host.js): what the view
// says of a page's stylesheets, and what a value set does to the page, rule by rule. The harness
// plays the host (__harness.hostDocks, act, view); the page is written here, a test at a time,
// and served in place of the harness's facts page.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { build } from "../scripts/build.mjs";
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
async function open(css, { html = "", body = "", routes = {}, scheme = "light" } = {}) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, colorScheme: scheme });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  for (const [file, text] of Object.entries(routes)) await page.route(`**/${file}`, (route) => route.fulfill({ contentType: "text/css", body: text }));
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
/** What `name` comes to on the first element `sel` finds (">>" steps into a shadow root). */
const at = (f, name, sel) => f.evaluate(([n, s]) => {
  let el = document;
  for (const part of s.split(" >> ")) el = (el.shadowRoot || el).querySelector(part);
  return getComputedStyle(el).getPropertyValue(n).trim();
}, [name, sel]);
const rootStyle = (f) => f.evaluate(() => document.documentElement.getAttribute("style") || "");
const wheres = (t) => t.where.map((w) => `${w.scope} = ${w.value}${w.on ? " [on]" : ""}${w.set !== undefined ? ` [set ${w.set}]` : ""}`);
const until = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 3000 });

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

test("a set among many variables sends the one that changed, in its place", async () => {
  const many = Array.from({ length: 80 }, (_, i) => `--v${i}: ${i}px;`).join(" ");
  const { page, errors } = await open(`:root { ${many} }`);
  const was = await view(page);
  const before = await page.evaluate(() => window.__harness.panel.length);
  await act(page, { type: "set", name: "--v40", value: "7px" });
  const sent = await page.evaluate((n) => window.__harness.panel.slice(n).filter((m) => m.panel === "tokens").map((m) => ({ part: Object.keys(m.part), items: m.items?.tokens.map(([at, t]) => `${at} ${t.name} ${t.value}`) })), before);
  const at = was.tokens.findIndex((t) => t.name === "--v40");
  assert.deepEqual(sent, [{ part: [], items: [`${at} --v40 7px`] }]);
  // …and the host's list is the one it had, with that one new.
  const now = await view(page);
  assert.equal(now.tokens.length, was.tokens.length);
  assert.deepEqual(now.tokens.filter((t, i) => JSON.stringify(t) !== JSON.stringify(was.tokens[i])).map((t) => t.name), ["--v40"]);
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
  assert.equal(await f.evaluate(() => document.documentElement.getAttribute("style")), "--inline: 3px");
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
  // In a layer of no name: in the rule itself, as any; gone when put back.
  await act(page, { type: "set", name: "--anon", value: "blue" });
  assert.equal(await computed(f, "--anon"), "blue");
  assert.equal((await token(page, "--anon")).held, undefined);
  assert.equal(await rootStyle(f), "");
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
  // A value the engine reads its own way (a backslash at the end) is on the root element while
  // it is tried, and nothing of it is left there after.
  await act(page, { type: "set", name: "--reg", value: "a\\" });
  assert.equal((await token(page, "--reg")).held, true);
  assert.notEqual(await rootStyle(f), "");
  await act(page, { type: "reset" });
  assert.equal(await rootStyle(f), "");
  assert.equal(await computed(f, "--reg"), "4px");
  assert.equal(await f.evaluate(() => document.adoptedStyleSheets.length), 0);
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
  assert.ok(names.includes("--zz-used") && !names.includes("--zz-unused"));
  assert.equal(names.at(-1), "--zz-used");
  assert.equal(names[0], "--a0000");
  assert.deepEqual(errors, []);
  await page.close();
});

// ── a value set is written in its own rule: the cascade is the page's ────────────────────────
test("a stylesheet's own conditions are weighed: its media, whether it is on, an import's media and layer", async () => {
  // <style media> that does not hold, after the rule that does.
  {
    const { page, f, errors } = await open(`:root { --x: light; }`, { body: `<style media="(prefers-color-scheme: dark)">:root { --x: dark-sheet; }</style>` });
    assert.deepEqual(wheres(await token(page, "--x")), [":root = light [on]", "@media (prefers-color-scheme: dark) :root = dark-sheet"]);
    await act(page, { type: "set", name: "--x", value: "EDIT" });
    assert.equal(await computed(f, "--x"), "EDIT");
    let t = await token(page, "--x");
    assert.deepEqual([wheres(t)[0], t.held, await rootStyle(f)], [":root = light [on] [set EDIT]", undefined, ""]);
    // The system turns dark: the other sheet's rule is in effect, and marked, with its own value.
    await page.emulateMedia({ colorScheme: "dark" });
    assert.equal(await computed(f, "--x"), "dark-sheet");
    await until(page, () => window.__harness.view("tokens").tokens.find((x) => x.name === "--x").where[1].on);
    await page.emulateMedia({ colorScheme: "light" });
    await until(page, () => window.__harness.view("tokens").tokens.find((x) => x.name === "--x").where[0].on);
    assert.equal(await computed(f, "--x"), "EDIT");
    await act(page, { type: "set", name: "--x", value: "" });
    assert.equal(await computed(f, "--x"), "light");
    await page.emulateMedia({ colorScheme: "dark" });
    assert.equal(await computed(f, "--x"), "dark-sheet");
    assert.deepEqual(errors, []);
    await page.close();
  }
  // A stylesheet that is off (an alternate theme).
  {
    const { page, f, errors } = await open(`:root { --x: light; }`, { body: `<style id="alt">:root { --x: alt-theme; }</style><script>document.getElementById("alt").sheet.disabled = true</script>` });
    assert.deepEqual(wheres(await token(page, "--x")), [":root = light [on]", ":root = alt-theme"]);
    await act(page, { type: "set", name: "--x", value: "EDIT" });
    assert.equal(await computed(f, "--x"), "EDIT");
    assert.deepEqual([(await token(page, "--x")).where.map((w) => w.set), await rootStyle(f)], [["EDIT", undefined], ""]);
    await f.evaluate(() => (document.getElementById("alt").sheet.disabled = false));
    assert.equal(await computed(f, "--x"), "alt-theme");
    await f.evaluate(() => (document.getElementById("alt").sheet.disabled = true));
    await act(page, { type: "set", name: "--x", value: "" });
    assert.equal(await computed(f, "--x"), "light");
    assert.deepEqual(errors, []);
    await page.close();
  }
  // An import for print, and one into a layer (whose rule, of more weight, loses to an unlayered one).
  {
    const { page, f, errors } = await open(`:root { --x: screen; --z: unlayered; } .card { --z: card; }`, {
      body: `<style>@import url("imp.css") print; @import url("base.css") layer(base);</style>`,
      routes: { "imp.css": ":root { --x: print; }", "base.css": "html:root { --z: from-layer; }" },
    });
    assert.deepEqual(wheres(await token(page, "--x")), [":root = screen [on]", "@media print :root = print"]);
    assert.deepEqual(wheres(await token(page, "--z")), [":root = unlayered [on]", ".card = card", "@layer base html:root = from-layer"]);
    await act(page, { type: "set", name: "--x", value: "EDIT" });
    assert.deepEqual([await computed(f, "--x"), (await token(page, "--x")).where.map((w) => w.set)], ["EDIT", ["EDIT", undefined]]);
    await page.emulateMedia({ media: "print" });
    assert.equal(await computed(f, "--x"), "print");
    await page.emulateMedia({ media: "screen" });
    await act(page, { type: "set", name: "--z", value: "EDIT", scope: 1 });
    assert.deepEqual([await computed(f, "--z"), await at(f, "--z", ".card"), (await token(page, "--z")).held], ["unlayered", "EDIT", undefined]);
    await act(page, { type: "reset" });
    assert.deepEqual([await computed(f, "--x"), await computed(f, "--z"), await at(f, "--z", ".card")], ["screen", "unlayered", "card"]);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test("what is in effect is what the root element shows: a selector of more weight, a later layer, an important one in an earlier layer", async () => {
  const css = `
    html.dark { --x: dark; } :root { --x: light; }
    :root { --a: 1px; --b: 2px; } html.dark { --v: var(--a); } :root { --v: var(--b); }
    @layer { :root { --l: anon; } } @layer theme { :root { --l: theme; } }
    @layer one, two; @layer one { :root { --i: one !important; } } @layer two { :root { --i: two !important; } }
  `;
  const { page, f, errors } = await open(css, { html: 'class="dark"' });
  const flip = (dark) => f.evaluate((d) => document.documentElement.classList.toggle("dark", d), dark);
  assert.deepEqual(wheres(await token(page, "--x")), ["html.dark = dark [on]", ":root = light"]);
  assert.deepEqual(wheres(await token(page, "--l")), ["@layer :root = anon", "@layer theme :root = theme [on]"]);
  assert.deepEqual(wheres(await token(page, "--i")), ["@layer one :root = one [on]", "@layer two :root = two"]);
  assert.deepEqual([await computed(f, "--x"), await computed(f, "--v"), await computed(f, "--l"), await computed(f, "--i")], ["dark", "1px", "theme", "one"]);

  // No rule named: the dark theme's, though `:root` is written after it. The light theme keeps its own.
  await act(page, { type: "set", name: "--x", value: "EDIT" });
  let t = await token(page, "--x");
  assert.deepEqual([wheres(t), t.held, await rootStyle(f), await computed(f, "--x")], [["html.dark = dark [on] [set EDIT]", ":root = light"], undefined, "", "EDIT"]);
  await flip(false);
  assert.equal(await computed(f, "--x"), "light");
  // (…and the page's switch is seen: `:root` is the one in effect now.)
  await until(page, () => window.__harness.view("tokens").tokens.find((x) => x.name === "--x").where[1].on);
  await flip(true);
  await until(page, () => window.__harness.view("tokens").tokens.find((x) => x.name === "--x").where[0].on);

  // Both are var()s: the one in effect is the one that comes to what the root element has, though
  // `:root` is written after it.
  assert.deepEqual(wheres(await token(page, "--v")), ["html.dark = var(--a) [on]", ":root = var(--b)"]);
  await act(page, { type: "set", name: "--v", value: "9px" });
  t = await token(page, "--v");
  assert.deepEqual([wheres(t), t.held, t.value, await rootStyle(f)], [["html.dark = var(--a) [on] [set 9px]", ":root = var(--b)"], undefined, "9px", ""]);
  await flip(false);
  assert.equal(await computed(f, "--v"), "2px");
  await flip(true);

  // A layer of no name stays a layer: its rule does not come to beat the named one after it.
  await act(page, { type: "set", name: "--l", value: "EDIT", scope: 0 });
  assert.deepEqual([await computed(f, "--l"), (await token(page, "--l")).held], ["theme", undefined]);
  await act(page, { type: "set", name: "--l", value: "EDIT2" });
  assert.deepEqual([await computed(f, "--l"), (await token(page, "--l")).where.map((w) => w.set)], ["EDIT2", ["EDIT", "EDIT2"]]);
  // Important in two layers: the earlier one's.
  await act(page, { type: "set", name: "--i", value: "EDIT" });
  t = await token(page, "--i");
  assert.deepEqual([await computed(f, "--i"), t.where.map((w) => w.set), t.held, await rootStyle(f)], ["EDIT", ["EDIT", undefined], undefined, ""]);

  // Put back, one by one: as before, in both themes.
  for (const name of ["--x", "--v", "--i"]) await act(page, { type: "set", name, value: "" });
  await act(page, { type: "set", name: "--l", value: "", scope: 0 });
  await act(page, { type: "set", name: "--l", value: "" });
  assert.deepEqual([await computed(f, "--x"), await computed(f, "--v"), await computed(f, "--l"), await computed(f, "--i")], ["dark", "1px", "theme", "one"]);
  await flip(false);
  assert.deepEqual([await computed(f, "--x"), await computed(f, "--v")], ["light", "2px"]);
  assert.equal((await view(page)).tokens.some((x) => x.set !== undefined || x.where.some((w) => w.set !== undefined)), false);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a variable of many rules: each keeps its place, past the ones listed", async () => {
  let css = "";
  for (let i = 0; i < 26; i++) css += `.c${i} { --x: v${i}; } `;
  const { page, f, errors } = await open(css, { body: `<p id="both" class="c0 c25">p</p><i class="c3">i</i>` });
  assert.deepEqual([await at(f, "--x", "#both"), await at(f, "--x", "i.c3")], ["v25", "v3"]);
  const t = await token(page, "--x");
  assert.deepEqual([t.local, t.where[3].scope], [true, ".c3"]);
  assert.ok(t.where.length < 26);
  await act(page, { type: "set", name: "--x", value: "EDIT", scope: 3 });
  assert.deepEqual([await at(f, "--x", "#both"), await at(f, "--x", "i.c3"), (await token(page, "--x")).held], ["v25", "EDIT", undefined]);
  await act(page, { type: "set", name: "--x", value: "", scope: 3 });
  assert.deepEqual([await at(f, "--x", "#both"), await at(f, "--x", "i.c3")], ["v25", "v3"]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a shadow root's rules and a scope's are written where they are: the host's document rule still wins, the scope keeps its limit", async () => {
  const css = `my-card { --x: doc; } @scope (.box) to (.stop) { p { --s: scoped; } } .p2 { --s: p2; }`;
  const body = `<my-card><template shadowrootmode="open"><style>:host { --x: shadow-default; } .inner { --in: 1px; }</style><b class="inner">b</b></template></my-card>
    <div class="box"><p id="a">a</p><p id="b" class="p2">b</p><div class="stop"><p id="c">c</p></div></div>`;
  const { page, f, errors } = await open(css, { body });
  const all = async () => [await at(f, "--x", "my-card"), await at(f, "--in", "my-card >> .inner"), await at(f, "--s", "#a"), await at(f, "--s", "#b"), await at(f, "--s", "#c")];
  const before = await all();
  assert.deepEqual(before, ["doc", "1px", "scoped", "p2", ""]);
  assert.deepEqual(wheres(await token(page, "--x")), ["my-card = doc", "<my-card> :host = shadow-default"]);
  assert.deepEqual(wheres(await token(page, "--s")), ["@scope (.box) to (.stop) p = scoped", ".p2 = p2"]);

  await act(page, { type: "set", name: "--x", value: "EDIT", scope: 0 });
  assert.equal(await at(f, "--x", "my-card"), "EDIT");
  // The host's own default, set: the document's rule still wins on the host, and that is said.
  await act(page, { type: "set", name: "--x", value: "", scope: 0 });
  await act(page, { type: "set", name: "--x", value: "EDIT", scope: 1 });
  assert.deepEqual([await at(f, "--x", "my-card"), (await token(page, "--x")).held], ["doc", true]);
  // A rule inside the shadow root.
  await act(page, { type: "set", name: "--in", value: "5px", scope: 0 });
  assert.deepEqual([await at(f, "--in", "my-card >> .inner"), (await token(page, "--in")).where[0].set, (await token(page, "--in")).held], ["5px", "5px", undefined]);
  // The scope's rule: of no more weight than it had, and not past the limit.
  await act(page, { type: "set", name: "--s", value: "EDIT", scope: 0 });
  assert.deepEqual([await at(f, "--s", "#a"), await at(f, "--s", "#b"), await at(f, "--s", "#c")], ["EDIT", "p2", ""]);
  await act(page, { type: "reset" });
  assert.deepEqual(await all(), before);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a rule's value that does not show on the rule's own elements is said to be held", async () => {
  const { page, f, errors } = await open(`@layer { .card { --x: imp !important; } } .card { --x: plain; } body { --y: 1px; }`, { body: "" });
  assert.equal(await at(f, "--x", ".card"), "imp");
  await act(page, { type: "set", name: "--x", value: "EDIT", scope: 1 });
  let t = await token(page, "--x");
  assert.deepEqual([await at(f, "--x", ".card"), t.where[1].set, t.held], ["imp", "EDIT", true]);
  await act(page, { type: "set", name: "--x", value: "", scope: 1 });
  await act(page, { type: "set", name: "--x", value: "EDIT", scope: 0 });
  t = await token(page, "--x");
  assert.deepEqual([await at(f, "--x", ".card"), t.where[0].set, t.held], ["EDIT", "EDIT", undefined]);
  // No rule named, of a variable the root element has none of: the first rule listed, not `:root`.
  await act(page, { type: "set", name: "--x", value: "" });
  assert.equal(await at(f, "--x", ".card"), "imp");
  await act(page, { type: "set", name: "--y", value: "2px" });
  t = await token(page, "--y");
  assert.deepEqual([t.where[0].set, t.set, await computed(f, "--y"), await at(f, "--y", "body"), await f.evaluate(() => document.adoptedStyleSheets.length)], ["2px", undefined, "", "2px", 0]);
  await act(page, { type: "set", name: "--y", value: "" });
  assert.equal(await at(f, "--y", "body"), "1px");
  assert.deepEqual(errors, []);
  await page.close();
});

test("the page switches its theme while the view is up: what is in effect and light-dark() are told again, with no look asked", async () => {
  const { page, f, errors } = await open(`:root { color-scheme: light; --c: light-dark(#fff, #000); --t: a; --u: a2; } .dark { color-scheme: dark; --t: b; --u: b2; }`);
  let t = await token(page, "--c");
  assert.ok(near(t.lch[0], 1), JSON.stringify(t.lch));
  assert.deepEqual(wheres(await token(page, "--t")), [":root = a [on]", ".dark = b"]);
  const sent = await page.evaluate(() => window.__harness.panel.length);
  await f.evaluate(() => document.documentElement.classList.add("dark"));
  await until(page, () => {
    const ts = window.__harness.view("tokens").tokens;
    return ts.find((x) => x.name === "--c").lch[0] === 0 && ts.find((x) => x.name === "--t").where[1].on;
  });
  assert.deepEqual(wheres(await token(page, "--t")), [":root = a", ".dark = b [on]"]);
  // (Only the tokens went, not the whole view.)
  assert.deepEqual(await page.evaluate((n) => window.__harness.panel.slice(n).filter((m) => m.panel === "tokens").map((m) => Object.keys(m.part ? { ...m.part, ...m.items } : { whole: 1 })), sent), [["tokens"]]);
  // A value set now is the dark theme's, in its rule: nothing on the root element, the light theme as it was.
  await act(page, { type: "set", name: "--t", value: "EDIT" });
  t = await token(page, "--t");
  assert.deepEqual([wheres(t), t.held, await rootStyle(f), await computed(f, "--t")], [[":root = a", ".dark = b [on] [set EDIT]"], undefined, "", "EDIT"]);
  await f.evaluate(() => document.documentElement.classList.remove("dark"));
  assert.equal(await computed(f, "--t"), "a");
  await until(page, () => window.__harness.view("tokens").tokens.find((x) => x.name === "--t").where[0].on);
  // A value set the moment after the switch, before it is told: the theme's now in effect all the same.
  await f.evaluate(() => document.documentElement.classList.add("dark"));
  await act(page, { type: "set", name: "--u", value: "EDIT" });
  t = await token(page, "--u");
  assert.deepEqual([wheres(t), t.held, await rootStyle(f), await computed(f, "--u")], [[":root = a2", ".dark = b2 [on] [set EDIT]"], undefined, "", "EDIT"]);
  await f.evaluate(() => document.documentElement.classList.remove("dark"));
  assert.equal(await computed(f, "--u"), "a2");
  // Not after "stop".
  await act(page, { type: "stop" });
  await f.evaluate(() => document.documentElement.classList.add("dark"));
  await page.waitForTimeout(250);
  assert.equal(await view(page), null);
  assert.deepEqual(errors, []);
  await page.close();
});

test("the rules read again while a value is set: what the page writes is the value, what was set is set, and it stays with its rule", async () => {
  const { page, f, errors } = await open(`:root { --x: 1px; --o: 4px; } :root { --x: 2px; } .u { margin: var(--o); }`, { html: 'style="--h: 1px"', body: `<script>document.body.style.setProperty("--bodyv", "3px")</script><p style="--el: 4px">p</p>` });
  const uses = (await token(page, "--o")).uses;
  await act(page, { type: "set", name: "--x", value: "var(--o)" });
  await act(page, { type: "refresh" });
  let t = await token(page, "--x");
  assert.deepEqual([wheres(t), t.where[1].was, t.value], [[":root = 1px", ":root = 2px [on] [set var(--o)]"], "2px", "4px"]);
  // (The value set is not read as a use of the page's.)
  assert.equal((await token(page, "--o")).uses, uses);
  // The body's own style is listed, and written there; another element's is not.
  const v = await view(page);
  assert.deepEqual(v.tokens.find((x) => x.name === "--bodyv").where, [{ scope: "<body style>", value: "3px" }]);
  assert.equal(v.tokens.some((x) => x.name === "--el"), false);
  await act(page, { type: "set", name: "--bodyv", value: "5px" });
  assert.equal(await at(f, "--bodyv", "body"), "5px");
  await act(page, { type: "set", name: "--bodyv", value: "" });
  assert.equal(await f.evaluate(() => document.body.getAttribute("style")), "--bodyv: 3px;");

  // A rule put in before: the value set is still the same rule's, though it is now the third.
  await f.evaluate(() => document.querySelector("style").sheet.insertRule(":root { --x: 0px; }", 0));
  await act(page, { type: "refresh" });
  t = await token(page, "--x");
  assert.deepEqual([wheres(t), await computed(f, "--x")], [[":root = 0px", ":root = 1px", ":root = 2px [on] [set var(--o)]"], "4px"]);
  // The stylesheet replaced (a hot reload), another rule of the same scope before: the rule that
  // writes what the edited one wrote.
  await act(page, { type: "set", name: "--x", value: "7px" });
  // (Read in the same step: the overlay may set the value again by itself right after.)
  assert.equal(await f.evaluate(() => {
    document.querySelector("style").textContent = ":root { --x: 9px; } :root { --x: 0px; --o: 4px; } :root { --x: 1px; } :root { --x: 2px; }";
    return getComputedStyle(document.documentElement).getPropertyValue("--x").trim();
  }), "2px");
  await act(page, { type: "refresh" });
  t = await token(page, "--x");
  assert.deepEqual([wheres(t), await computed(f, "--x")], [[":root = 9px", ":root = 0px", ":root = 1px", ":root = 2px [on] [set 7px]"], "7px"]);
  // …and where none writes that any more, the one as far down among the rules of its scope.
  await f.evaluate(() => (document.querySelector("style").textContent = ":root { --x: 10px; --o: 4px; } :root { --x: 11px; } :root { --x: 12px; } :root { --x: 13px; }"));
  await act(page, { type: "refresh" });
  assert.deepEqual(wheres(await token(page, "--x")), [":root = 10px", ":root = 11px", ":root = 12px", ":root = 13px [on] [set 7px]"]);
  await act(page, { type: "reset" });
  assert.deepEqual([await computed(f, "--x"), await rootStyle(f)], ["13px", "--h: 1px"]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a colour's numbers with an alpha of their own are left as text", async () => {
  const { page, errors } = await open(`:root { --glass: 240 10% 4% / 0.5; --solid: 240 10% 4%; } .g { color: hsl(var(--glass)); background: hsl(var(--solid)); }`);
  const g = await token(page, "--glass"), s = await token(page, "--solid");
  assert.deepEqual([g.kind, g.bare, g.css], ["other", undefined, undefined]);
  assert.deepEqual([s.kind, s.bare], ["colour", { fn: "hsl" }]);
  assert.deepEqual(errors, []);
  await page.close();
});

// ── the page's stylesheets replaced under a value set (a hot reload) ─────────────────────────
const X = () => window.__harness.view("tokens").tokens.find((t) => t.name === "--x");
/** The view's `--x`, once it says `where[i]` is set to `value` (told without being asked). */
const setAt = (page, i, value) => until(page, ([i, v]) => window.__harness.view("tokens").tokens.find((t) => t.name === "--x")?.where[i]?.set === v, [i, value]);
const swapLink = (f, href) => f.evaluate((href) => new Promise((done) => {
  const n = document.createElement("link");
  n.rel = "stylesheet";
  n.href = href;
  n.onload = () => {
    document.getElementById("l").remove();
    n.id = "l";
    done();
  };
  document.head.append(n);
}), href);

test("a rule taken out and put in again by script: the value set is in the new rule, with nothing asked", async () => {
  const { page, f, errors } = await open(`:root { --x: orig; --k: 1; } .dark { --x: d; }`);
  await act(page, { type: "set", name: "--x", value: "EDIT" });
  // (CSS in JS: no element changes, nothing is told.)
  await f.evaluate(() => {
    const s = document.querySelector("style").sheet;
    s.deleteRule(0);
    s.insertRule(":root { --x: orig; --k: 1; }", 0);
  });
  assert.equal(await computed(f, "--x"), "orig");
  await f.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--x").trim() === "EDIT", null, { timeout: 2000 });
  let t = await token(page, "--x");
  assert.deepEqual([wheres(t), t.held, t.value], [[":root = orig [on] [set EDIT]", ".dark = d"], undefined, "EDIT"]);
  // …and a value set the moment it is put in, before that is seen: in the new rule, not held.
  await f.evaluate(() => {
    const s = document.querySelector("style").sheet;
    s.deleteRule(0);
    s.insertRule(":root { --x: orig; --k: 1; }", 0);
  });
  await act(page, { type: "set", name: "--x", value: "EDIT2" });
  t = await token(page, "--x");
  assert.deepEqual([await computed(f, "--x"), wheres(t), t.held], ["EDIT2", [":root = orig [on] [set EDIT2]", ".dark = d"], undefined]);
  await act(page, { type: "reset" });
  assert.equal(await f.evaluate(() => document.querySelector("style").sheet.cssRules[0].cssText), ":root { --x: orig; --k: 1; }");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a <link> replaced by a new one: the value set is in its rule; one the new stylesheet writes itself is no longer set", async () => {
  const routes = { "a.css": `:root { --x: orig; --z: 1px; } .dark { --x: d; }`, "c.css": `:root { --x: orig; --z: 2px; } .dark { --x: d; }`, "b.css": `:root { --x: EDIT; --z: 2px; } .dark { --x: d; }` };
  const { page, f, errors } = await open(``, { body: `<script>document.head.insertAdjacentHTML("beforeend", '<link rel="stylesheet" href="a.css" id="l">')</script>`, routes });
  await until(page, () => window.__harness.view("tokens").tokens.some((t) => t.name === "--x"));
  await act(page, { type: "set", name: "--x", value: "EDIT" });
  assert.equal(await computed(f, "--x"), "EDIT");
  // Another line of the file changed: the edit shows again, and the view has the file's new value.
  await swapLink(f, "c.css");
  await until(page, () => window.__harness.view("tokens").tokens.find((t) => t.name === "--z")?.value === "2px");
  let t = await token(page, "--x");
  assert.deepEqual([await computed(f, "--x"), wheres(t), t.held], ["EDIT", [":root = orig [on] [set EDIT]", ".dark = d"], undefined]);
  // The agent wrote the value into the file: the page shows its code, and nothing is set.
  await swapLink(f, "b.css");
  await until(page, () => window.__harness.view("tokens").tokens.find((t) => t.name === "--x")?.where[0].value === "EDIT");
  t = await token(page, "--x");
  assert.deepEqual([await computed(f, "--x"), wheres(t)], ["EDIT", [":root = EDIT [on]", ".dark = d"]]);
  assert.equal(await f.evaluate(() => document.getElementById("l").sheet.cssRules[0].cssText), ":root { --x: EDIT; --z: 2px; }");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a <style> replaced after a route change, in the head or with a part of the body: the value set is in its rule", async () => {
  const { page, f, errors } = await open(`:root { --x: one; --only1: 1px; }`);
  await act(page, { type: "set", name: "--x", value: "EDIT" });
  await f.evaluate(() => {
    history.pushState({}, "", "?two");
    document.querySelector("style").remove();
    const s = document.createElement("style");
    s.textContent = ":root { --x: one; --only2: 2px; }";
    document.head.append(s);
  });
  await until(page, () => window.__harness.view("tokens").tokens.some((t) => t.name === "--only2"));
  let v = await view(page);
  let t = v.tokens.find((x) => x.name === "--x");
  assert.deepEqual([await computed(f, "--x"), wheres(t), t.held, v.tokens.some((x) => x.name === "--only1")], ["EDIT", [":root = one [on] [set EDIT]"], undefined, false]);
  // The slider goes on: no "held", nothing on the root element.
  await act(page, { type: "set", name: "--x", value: "EDIT2" });
  t = await token(page, "--x");
  assert.deepEqual([await computed(f, "--x"), t.where[0].set, t.held, await rootStyle(f)], ["EDIT2", "EDIT2", undefined, ""]);
  // A stylesheet that comes inside a part of the body is seen too.
  await f.evaluate(() => {
    const d = document.createElement("section");
    d.innerHTML = "<div><style>:root { --late: 3px; }</style></div>";
    document.body.append(d);
  });
  await until(page, () => window.__harness.view("tokens").tokens.some((t) => t.name === "--late"));
  assert.equal(await computed(f, "--x"), "EDIT2");
  // Not after "stop": nothing is read, and the value set stays where it is.
  await act(page, { type: "stop" });
  await f.evaluate(() => document.head.append(Object.assign(document.createElement("style"), { textContent: ":root { --after: 1px; }" })));
  await page.waitForTimeout(400);
  assert.deepEqual([await view(page), await computed(f, "--x")], [null, "EDIT2"]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a rule deleted under a value set: the value goes with it, not to the rule next to it", async () => {
  const { page, f, errors } = await open(`.card { --x: 1; } .card { --x: 2; } .card { --x: 3; }`);
  await act(page, { type: "set", name: "--x", value: "E", scope: 1 });
  assert.equal((await token(page, "--x")).where[1].set, "E");
  await f.evaluate(() => (document.querySelector("style").textContent = ".card { --x: 1; } .card { --x: 3; }"));
  await until(page, () => window.__harness.view("tokens").tokens.find((t) => t.name === "--x")?.where.length === 2);
  const t = await token(page, "--x");
  assert.deepEqual([wheres(t), t.held, await at(f, "--x", ".card")], [[".card = 1", ".card = 3"], undefined, "3"]);
  assert.equal(await f.evaluate(() => document.querySelector("style").sheet.cssRules[1].cssText), ".card { --x: 3; }");
  // (A rule put in before it is another matter: the value stays with the rule that wrote the same.)
  await act(page, { type: "set", name: "--x", value: "E", scope: 0 });
  await f.evaluate(() => (document.querySelector("style").textContent = ".card { --x: 0; } .card { --x: 1; } .card { --x: 3; }"));
  await setAt(page, 1, "E");
  assert.deepEqual(wheres(await token(page, "--x")), [".card = 0", ".card = 1 [set E]", ".card = 3"]);
  assert.deepEqual(errors, []);
  await page.close();
});

// ── which declaration is in effect, where the values do not say ──────────────────────────────
test("in effect where two rules write the same: by weight and by the layers' order, not by which is written last", async () => {
  const cases = [
    [`html.dark { --x: var(--b); } :root { --x: var(--a); --a: white; --b: black; }`, 0],
    [`:root { --x: var(--a); --a: white; --b: black; } :where(.dark) { --x: var(--b); }`, 0],
    [`@layer a, b; @layer b { :root { --x: var(--bb); --bb: 1px; --aa: 2px; } } @layer a { :root { --x: var(--aa); } }`, 0],
    [`html.dark { --x: red; } :root { --x: red; }`, 0],
    [`html.dark { --x: var(--b); } :root { --x: var(--a); --a: 0 0% 100%; --b: 0 0% 100%; }`, 0],
    [`html.dark { --x: var(--b); } :root { --x: var(--a); --a: #000; --b: #000; }`, 0],
    [`:root { --x: var(--a); --a: white; --b: white; } html.dark { --x: var(--b); }`, 1],
  ];
  for (const [css, on] of cases) {
    const { page, f, errors } = await open(`${css} .card { color: var(--x); transition: color 1s; }`, { html: 'class="dark"' });
    await act(page, { type: "refresh" });
    let t = await token(page, "--x");
    assert.deepEqual(t.where.map((w) => !!w.on), [on === 0, on === 1], css);
    const text = await f.evaluate(() => [...document.styleSheets[0].cssRules].map((r) => r.cssText).join(""));
    // The row said to be in effect, named: the page changes, in that rule, and nothing is held.
    await act(page, { type: "set", name: "--x", value: "EDIT", scope: on });
    t = await token(page, "--x");
    assert.deepEqual([await computed(f, "--x"), t.where.map((w) => w.set), t.where.map((w) => !!w.on), t.held, await rootStyle(f)], ["EDIT", on ? [undefined, "EDIT"] : ["EDIT", undefined], [on === 0, on === 1], undefined, ""], css);
    await act(page, { type: "reset" });
    assert.equal(await f.evaluate(() => [...document.styleSheets[0].cssRules].map((r) => r.cssText).join("")), text, css);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

// ── a page that changes under the view, and one that only seems to ──────────────────────────
test("a breakpoint crossed as the window is resized: the rule inside the media query is in effect, with no look asked", async () => {
  const { page, f, errors } = await open(`:root { --gap: 8px; } @media (max-width: 800px) { :root { --gap: 4px; } }`);
  const G = (i) => until(page, (i) => window.__harness.view("tokens").tokens.find((t) => t.name === "--gap").where[i].on, i);
  assert.deepEqual(wheres(await token(page, "--gap")), [":root = 8px [on]", "@media (max-width: 800px) :root = 4px"]);
  await page.setViewportSize({ width: 500, height: 900 });
  await G(1);
  assert.equal((await token(page, "--gap")).value, "4px");
  // A value set now, and one set the moment the window is back, before that is told: each in the rule in effect.
  await act(page, { type: "set", name: "--gap", value: "2px" });
  assert.deepEqual([await computed(f, "--gap"), wheres(await token(page, "--gap")), await rootStyle(f)], ["2px", [":root = 8px", "@media (max-width: 800px) :root = 4px [on] [set 2px]"], ""]);
  await page.setViewportSize({ width: 1200, height: 900 });
  await f.waitForFunction(() => !matchMedia("(max-width: 800px)").matches);
  await act(page, { type: "set", name: "--gap", value: "9px" });
  assert.deepEqual([await computed(f, "--gap"), wheres(await token(page, "--gap"))], ["9px", [":root = 8px [on] [set 9px]", "@media (max-width: 800px) :root = 4px [set 2px]"]]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a root element whose attributes change for no theme's sake: nothing is sent; its own style changing sends the tokens that changed", async () => {
  const { page, f, errors } = await open(`:root { --a: 1px; --b: 2px; --c: var(--h, 3px); } .dark { --a: 9px; }`);
  const sends = (n) => page.evaluate((n) => window.__harness.panel.slice(n).filter((m) => m.panel === "tokens").length, n);
  const tick = (what) => f.evaluate((what) => new Promise((done) => {
    let i = 0;
    const id = setInterval(() => {
      if (what === "data") document.documentElement.setAttribute("data-scroll", String(i));
      else document.documentElement.style.setProperty("--h", `${i}px`);
      if (++i === 60) {
        clearInterval(id);
        done();
      }
    }, 16);
  }), what);
  let n = await page.evaluate(() => window.__harness.panel.length);
  const before = await page.evaluate(() => window.__harness.view("tokens").tokens);
  await tick("data");
  await page.waitForTimeout(300);
  assert.equal(await sends(n), 0);
  // The root element's own style: the variable that follows it is told, and only that one made anew.
  n = await page.evaluate(() => window.__harness.panel.length);
  await tick("style");
  await until(page, () => window.__harness.view("tokens").tokens.find((t) => t.name === "--c").value === "59px");
  const sent = await sends(n);
  assert.ok(sent >= 1 && sent <= 12, `sends: ${sent}`);
  const after = await view(page);
  assert.deepEqual(after.tokens.filter((t) => t.name !== "--c"), before.filter((t) => t.name !== "--c"));
  // …and a theme's class is still seen.
  await f.evaluate(() => document.documentElement.classList.add("dark"));
  await until(page, () => window.__harness.view("tokens").tokens.find((t) => t.name === "--a").where[1].on);
  assert.deepEqual(errors, []);
  await page.close();
});

test("asking which of two rules is in effect starts nothing on the page: no transition, no animation again, for a name, a whole number, a hex colour of digits, a string", async () => {
  const cases = [
    ["foo", `@keyframes foo { from { opacity: 0.2; } to { opacity: 1; } } .card { animation-name: var(--x); animation-duration: 30s; animation-iteration-count: infinite; }`],
    ["fadeIn", `@keyframes fadeIn { from { opacity: 0.2; } to { opacity: 1; } } .card { animation: var(--x) 30s linear infinite; }`],
    ["10", `.card { position: relative; z-index: var(--x); order: var(--x); transition: all 1s allow-discrete; }`],
    ["#111", `.card { color: var(--x); transition: color 1s; }`],
    [`"→"`, `.card::before { content: var(--x); transition: all 1s allow-discrete; }`],
    [`"Inter Var", monospace`, `.card { font-family: var(--x); width: 10ch; transition: all 1s; }`],
    ["-2", `.card { position: relative; z-index: var(--x); transition: all 1s allow-discrete; }`],
    ["url(data:image/gif;base64,R0lGODlhAQABAAAAACw=)", `.card { background-image: var(--x); transition: all 1s allow-discrete; }`],
  ];
  for (const [value, css] of cases) {
    const { page, f, errors } = await open(`html.dark { --x: ${value}; } :root { --x: ${value}; } ${css}`, { html: 'class="dark"' });
    const shown = () => f.evaluate(() => {
      const c = document.querySelector(".card"), s = getComputedStyle(c);
      return [s.animationName, s.zIndex, s.order, s.color, s.fontFamily, s.backgroundImage, getComputedStyle(c, "::before").content].join(" | ");
    });
    await page.waitForTimeout(300);
    const before = await shown();
    await f.evaluate(() => {
      window.__ev = [];
      for (const k of ["transitionrun", "transitionstart", "transitioncancel", "transitionend", "animationstart", "animationcancel", "animationend"]) document.addEventListener(k, (e) => window.__ev.push(`${k}:${e.propertyName || e.animationName}`), true);
      window.__anim = document.getAnimations()[0] || null;
      window.__at = window.__anim?.currentTime ?? 0;
    });
    // Asked on every look, and when the theme goes and comes back.
    for (let i = 0; i < 3; i++) await act(page, { type: "refresh" });
    await f.evaluate(() => document.documentElement.classList.remove("dark"));
    await until(page, () => window.__harness.view("tokens").tokens.find((t) => t.name === "--x").where[1].on);
    await f.evaluate(() => document.documentElement.classList.add("dark"));
    await until(page, () => window.__harness.view("tokens").tokens.find((t) => t.name === "--x").where[0].on);
    await page.waitForTimeout(100);
    const t = await token(page, "--x");
    assert.deepEqual(t.where.map((w) => !!w.on), [true, false], value);
    const after = await f.evaluate(() => ({ ev: window.__ev, same: (document.getAnimations()[0] || null) === window.__anim, on: !window.__anim || window.__anim.currentTime >= window.__at + 100 }));
    assert.deepEqual(after, { ev: [], same: true, on: true }, value);
    assert.equal(await shown(), before, value);
    assert.equal(await computed(f, "--x"), value);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test("a value set outlasts the view: its stylesheet written again with the view not up, the value is in the new rule and nothing is sent; put back, nothing is watched", async () => {
  const { page, f, errors } = await open(`:root { --x: orig; --z: 1px; }`);
  await act(page, { type: "set", name: "--x", value: "EDIT" });
  await act(page, { type: "stop" });
  assert.equal(await page.evaluate(() => window.__harness.view("tokens")), null);
  const n = await page.evaluate(() => window.__harness.panel.length);
  const sends = () => page.evaluate((n) => window.__harness.panel.slice(n).filter((m) => m.panel === "tokens").length, n);
  // (What the layer asks of the page from here on is counted: a look asks the root element's style.)
  await f.evaluate(() => {
    window.__asks = 0;
    const real = window.getComputedStyle;
    window.getComputedStyle = function (...a) {
      window.__asks++;
      return real.apply(this, a);
    };
    window.__off = 0;
    const off = MutationObserver.prototype.disconnect;
    MutationObserver.prototype.disconnect = function () {
      window.__off++;
      return off.call(this);
    };
  });
  const rewrite = (css) => f.evaluate((css) => (document.querySelector("style").textContent = css), css);
  // The page writes its one <style> again (Tailwind on a class change, a hot reload).
  await rewrite(`:root { --x: orig; --z: 2px; }`);
  assert.equal(await computed(f, "--x"), "orig");
  await f.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--x").trim() === "EDIT", null, { timeout: 1000 });
  // …and again, and a rule taken out and put in by script, which no one is told of.
  await rewrite(`:root { --x: orig; --z: 3px; }`);
  await f.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--x").trim() === "EDIT", null, { timeout: 1000 });
  await f.evaluate(() => {
    const sheet = document.querySelector("style").sheet;
    sheet.deleteRule(0);
    sheet.insertRule(":root { --x: orig; --z: 4px; }", 0);
  });
  await f.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue("--x").trim() === "EDIT", null, { timeout: 1000 });
  assert.equal(await sends(), 0);
  // The view again: the value is set in the rule there now.
  await act(page, { type: "view" });
  await until(page, () => window.__harness.view("tokens")?.tokens);
  assert.deepEqual(wheres(await token(page, "--x")), [":root = orig [on] [set EDIT]"]);
  assert.equal((await token(page, "--z")).value, "4px");
  await act(page, { type: "stop" });
  // Put back with the view not up: the rule is the page's, and its stylesheets are no longer watched.
  await f.evaluate(() => (window.__off = 0));
  await act(page, { type: "set", name: "--x", value: "" });
  assert.equal(await computed(f, "--x"), "orig");
  assert.equal(await f.evaluate(() => document.querySelector("style").sheet.cssRules[0].cssText), ":root { --x: orig; --z: 4px; }");
  assert.ok((await f.evaluate(() => window.__off)) >= 1);
  await page.waitForTimeout(200);
  await f.evaluate(() => (window.__asks = 0));
  await rewrite(`:root { --x: orig; --z: 5px; }`);
  await page.waitForTimeout(500);
  assert.equal(await f.evaluate(() => window.__asks), 0);
  // One the new source says itself, with the view not up: no longer set, and nothing watched either.
  await act(page, { type: "set", name: "--x", value: "EDIT" });
  await rewrite(`:root { --x: EDIT; --z: 6px; }`);
  await page.waitForTimeout(500);
  await f.evaluate(() => (window.__asks = 0));
  await rewrite(`:root { --x: later; --z: 6px; }`);
  await page.waitForTimeout(500);
  assert.deepEqual([await f.evaluate(() => window.__asks), await computed(f, "--x")], [0, "later"]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a stylesheet that changes no variable sends nothing; a colour the code now says another way is no longer set; a stylesheet turned on by script is where a value goes", async () => {
  let { page, f, errors } = await open(`:root { --x: red; --y: 2px; } .card { padding: 8px; }`);
  let n = await page.evaluate(() => window.__harness.panel.length);
  for (let i = 0; i < 3; i++) {
    await f.evaluate((i) => document.head.append(Object.assign(document.createElement("style"), { textContent: `.css-${i} { display: block; }` })), i);
    await page.waitForTimeout(250);
  }
  assert.equal(await page.evaluate((n) => window.__harness.panel.slice(n).filter((m) => m.panel === "tokens").length, n), 0);
  // …and one that does sends the tokens only, the others the ones that went.
  const before = await view(page);
  await f.evaluate(() => document.head.append(Object.assign(document.createElement("style"), { textContent: `:root { --y: 3px; }` })));
  await until(page, () => window.__harness.view("tokens").tokens.find((t) => t.name === "--y").value === "3px");
  assert.deepEqual(await page.evaluate((n) => window.__harness.panel.slice(n).filter((m) => m.panel === "tokens").map((m) => Object.keys(m.part ? { ...m.part, ...m.items } : m.view)), n), [["tokens"]]);
  assert.deepEqual((await token(page, "--x")), before.tokens.find((t) => t.name === "--x"));
  for (const src of ["oklch(.5 .1 20)", "oklch(50% 0.1 20deg)", "OKLCH(0.5 0.1 20)"]) {
    await f.evaluate(() => (document.querySelector("style").textContent = `:root { --x: red; --y: 2px; }`));
    await until(page, () => window.__harness.view("tokens").tokens.find((t) => t.name === "--x").where[0].value === "red");
    await act(page, { type: "set", name: "--x", value: "oklch(0.5 0.1 20)" });
    assert.equal((await token(page, "--x")).where[0].set, "oklch(0.5 0.1 20)");
    await f.evaluate((src) => (document.querySelector("style").textContent = `:root { --x: ${src}; --y: 2px; }`), src);
    await until(page, (src) => window.__harness.view("tokens").tokens.find((t) => t.name === "--x").where[0].value === src, src);
    assert.deepEqual([(await token(page, "--x")).where[0].set, await computed(f, "--x")], [undefined, src], src);
  }
  // (Another colour is not that one.)
  await act(page, { type: "set", name: "--x", value: "oklch(0.5 0.1 21)" });
  await f.evaluate(() => (document.querySelector("style").textContent = `:root { --x: oklch(0.5 0.1 20); --y: 4px; }`));
  await until(page, () => window.__harness.view("tokens").tokens.find((t) => t.name === "--y").where[0].value === "4px");
  assert.equal((await token(page, "--x")).where[0].set, "oklch(0.5 0.1 21)");
  assert.deepEqual(errors, []);
  await page.close();

  ({ page, f, errors } = await open(`:root { --x: light; }`, { body: `<style id="alt">:root { --x: alt; }</style><script>document.getElementById("alt").sheet.disabled = true</script>` }));
  assert.deepEqual(wheres(await token(page, "--x")), [":root = light [on]", ":root = alt"]);
  await f.evaluate(() => (document.getElementById("alt").sheet.disabled = false));
  await act(page, { type: "set", name: "--x", value: "E" });
  let t = await token(page, "--x");
  assert.deepEqual([await computed(f, "--x"), wheres(t), t.held], ["E", [":root = light", ":root = alt [on] [set E]"], undefined]);
  // …and one turned off: the value does not stay in a rule that is not read.
  await act(page, { type: "reset" });
  await f.evaluate(() => (document.getElementById("alt").sheet.disabled = true));
  await act(page, { type: "set", name: "--x", value: "F" });
  t = await token(page, "--x");
  assert.deepEqual([await computed(f, "--x"), wheres(t), t.held], ["F", [":root = light [on] [set F]", ":root = alt"], undefined]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a value set that differs from the rule's by its case only is a value set: kept when the rules are read again; a spot the page has made less important since is the page's", async () => {
  let { page, f, errors } = await open(`@keyframes foo { to { opacity: 0.5; } } :root { --x: Foo; --y: 1px; } .card { animation: var(--x) 30s infinite; }`);
  const rewrite = (css) => f.evaluate((css) => (document.querySelector("style").textContent = css), css);
  await act(page, { type: "set", name: "--x", value: "foo" });
  assert.equal(await computed(f, "--x"), "foo");
  await act(page, { type: "refresh" });
  assert.deepEqual([await computed(f, "--x"), wheres(await token(page, "--x"))], ["foo", [":root = Foo [on] [set foo]"]]);
  // The stylesheet written again, the rule as it was, and with another case of its own: still set.
  for (const [src, y] of [["Foo", "2px"], ["FOO", "3px"]]) {
    await rewrite(`:root { --x: ${src}; --y: ${y}; }`);
    await until(page, (y) => window.__harness.view("tokens").tokens.find((t) => t.name === "--y").value === y, y);
    assert.deepEqual([await computed(f, "--x"), wheres(await token(page, "--x"))], ["foo", [`:root = ${src} [on] [set foo]`]]);
  }
  // …and saying the value itself: no longer set.
  await rewrite(`:root { --x: foo; --y: 4px; }`);
  await until(page, () => window.__harness.view("tokens").tokens.find((t) => t.name === "--y").value === "4px");
  assert.deepEqual(wheres(await token(page, "--x")), [":root = foo [on]"]);
  assert.deepEqual(errors, []);
  await page.close();

  ({ page, f, errors } = await open(`:root { --x: one !important; --y: two; }`));
  const text = () => f.evaluate(() => {
    const style = document.querySelector("style").sheet.cssRules[0].style;
    return ["--x", "--y"].map((n) => `${n}: ${style.getPropertyValue(n)}${style.getPropertyPriority(n) ? " !important" : ""}`).join("; ");
  });
  await act(page, { type: "set", name: "--x", value: "EDIT" });
  await act(page, { type: "set", name: "--y", value: "EDIT" });
  assert.equal(await text(), "--x: EDIT !important; --y: EDIT");
  // The page writes the same values there, one no longer important, the other now so.
  await f.evaluate(() => {
    const style = document.querySelector("style").sheet.cssRules[0].style;
    style.setProperty("--x", "EDIT");
    style.setProperty("--y", "EDIT", "important");
  });
  await act(page, { type: "reset" });
  assert.equal(await text(), "--x: EDIT; --y: EDIT !important");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a component with its stylesheet in each of its elements: a value set is in every one's rule, in one put in later too, and put back in each; `:host([tone])` where it is that; an element whose rule is another is left, and the value said to be held", async () => {
  const CSS = `:host { --pad: 8px; display: block; padding: var(--pad); } :host([tone="warn"]) { --ink: red; } p { color: var(--ink, black); margin: 0; }`;
  const card = (attrs, css = CSS) => `<x-card ${attrs}><template shadowrootmode="open"><style>${css}</style><p>c</p></template></x-card>`;
  const { page, f, errors } = await open(`:root { --y: 1px; }`, { body: card('id="a"') + card('id="b" tone="warn"') + card('id="c"') });
  const each = (name) => f.evaluate((n) => [...document.querySelectorAll("x-card")].map((el) => getComputedStyle(el).getPropertyValue(n).trim()).join(" "), name);
  const pads = () => f.evaluate(() => [...document.querySelectorAll("x-card")].map((el) => getComputedStyle(el).paddingTop).join(" "));
  const sheets = () => f.evaluate(() => [...document.querySelectorAll("x-card")].map((el) => [...el.shadowRoot.styleSheets[0].cssRules].map((r) => r.cssText).join("\n")));
  const add = (id, css) => f.evaluate(([id, css]) => {
    const el = document.createElement("x-card");
    el.id = id;
    el.attachShadow({ mode: "open" }).innerHTML = `<style>${css}</style><p>c</p>`;
    document.body.appendChild(el);
  }, [id, css]);
  const untouched = await sheets();
  assert.deepEqual(wheres(await token(page, "--pad")), ["<x-card> :host = 8px"]);

  await act(page, { type: "set", name: "--pad", value: "24px", scope: 0 });
  assert.equal(await pads(), "24px 24px 24px");
  let t = await token(page, "--pad");
  assert.deepEqual([t.where[0].set, t.held], ["24px", undefined]);
  // A rule for some of them: on those, and not held for the first not being one.
  t = await token(page, "--ink");
  assert.deepEqual([t.where[0].scope, t.value], ['<x-card> :host([tone="warn"])', "red"]);
  await act(page, { type: "set", name: "--ink", value: "blue", scope: 0 });
  assert.equal(await each("--ink"), " blue ");
  assert.equal((await token(page, "--ink")).held, undefined);
  assert.equal(await f.evaluate(() => getComputedStyle(document.querySelector("#b").shadowRoot.querySelector("p")).color), "rgb(0, 0, 255)");
  // The rules read again: still in each.
  await act(page, { type: "refresh" });
  assert.deepEqual([await pads(), await each("--ink")], ["24px 24px 24px", " blue "]);
  // One put in while the values are set has them, with nothing asked.
  await add("d", CSS);
  await f.evaluate(() => document.querySelector("#d").setAttribute("tone", "warn"));
  await until(page, () => getComputedStyle(document.getElementById("page").contentDocument.querySelector("#d")).paddingTop === "24px");
  assert.deepEqual([await pads(), await each("--ink")], ["24px 24px 24px 24px", " blue  blue"]);
  assert.equal((await token(page, "--pad")).held, undefined);
  // One whose rule writes another value is left as it is, and that is said.
  await add("e", CSS.replace("8px", "4px"));
  await until(page, () => window.__harness.view("tokens").tokens.find((t) => t.name === "--pad").held);
  assert.equal(await pads(), "24px 24px 24px 24px 4px");
  await act(page, { type: "set", name: "--pad", value: "30px", scope: 0 });
  assert.equal(await pads(), "30px 30px 30px 30px 4px");
  assert.equal((await token(page, "--pad")).held, true);
  await f.evaluate(() => document.querySelector("#e").remove());
  await until(page, () => !window.__harness.view("tokens").tokens.find((t) => t.name === "--pad").held);

  // Put back: every rule as the page wrote it.
  await act(page, { type: "set", name: "--ink", value: "", scope: 0 });
  assert.equal(await each("--ink"), " red  red");
  await act(page, { type: "reset" });
  assert.equal(await pads(), "8px 8px 8px 8px");
  assert.deepEqual(await sheets(), [...untouched, untouched[0]]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a component's rule inside an @scope: a value set there is set without an error, and a style() query in capitals is one too", async () => {
  const CSS = `@scope (.a) { .inner { --x: 8px; padding: var(--x); } }`;
  const card = (id) => `<x-box id="${id}"><template shadowrootmode="open"><style>${CSS}</style><div class="a"><p class="inner">c</p></div></template></x-box>`;
  const { page, f, errors } = await open(`:root { --z: foo; } html { --z: foo; } .q { transition: color 1s; color: if(STYLE(--z: foo): red; else: blue); }`, { body: card("a") + card("b") + `<p class="q">q</p>` });
  const pad = (id) => f.evaluate((id) => getComputedStyle(document.querySelector(id).shadowRoot.querySelector(".inner")).paddingTop, id);
  const t = await token(page, "--x");
  assert.ok(t, "the scoped rule's variable is listed");
  await act(page, { type: "set", name: "--x", value: "20px", scope: 0 });
  assert.equal(await pad("#a"), "20px");
  await act(page, { type: "set", name: "--x", value: "", scope: 0 });
  assert.equal(await pad("#a"), "8px");
  await f.evaluate(() => {
    window.__ev = [];
    for (const n of ["transitionrun", "transitionstart", "transitioncancel"]) document.addEventListener(n, (e) => window.__ev.push(e.type), true);
  });
  for (let i = 0; i < 3; i++) await act(page, { type: "refresh" });
  assert.deepEqual(await f.evaluate(() => window.__ev), []);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a variable a style() query asks the value of is not asked which of its rules is in effect: nothing the query styles starts or stops", async () => {
  const { page, f, errors } = await open(`:root { --x: foo; --z: var(--x); } html { --x: foo; } .card { color: blue; transition: color 1s; } @container style(--z: foo) { .card { color: red; } }`);
  assert.equal(await f.evaluate(() => getComputedStyle(document.querySelector(".card")).color), "rgb(255, 0, 0)");
  await f.evaluate(() => {
    window.__ev = [];
    for (const k of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) document.addEventListener(k, (e) => window.__ev.push(`${k}:${e.propertyName}`), true);
  });
  for (let i = 0; i < 3; i++) await act(page, { type: "refresh" });
  await page.waitForTimeout(150);
  assert.deepEqual(await f.evaluate(() => window.__ev), []);
  assert.equal((await token(page, "--x")).where.filter((w) => w.on).length, 1);
  assert.deepEqual(errors, []);
  await page.close();
});

test("a value set that is another case of a colour's name is still set when the rules are read again", async () => {
  const { page, f, errors } = await open(`@keyframes red { to { opacity: 0.5; } } @keyframes RED { to { opacity: 0.7; } } :root { --x: red; } .card { animation: var(--x) 30s infinite; }`);
  await act(page, { type: "set", name: "--x", value: "RED" });
  await act(page, { type: "refresh" });
  assert.deepEqual([await computed(f, "--x"), wheres(await token(page, "--x"))], ["RED", [":root = red [on] [set RED]"]]);
  assert.equal(await f.evaluate(() => getComputedStyle(document.querySelector(".card")).animationName), "RED");
  assert.deepEqual(errors, []);
  await page.close();
});

test("which of two rules is in effect: a file's url is not written another way to ask (any other spelling is another picture); a value with env() in it is what it comes to", async () => {
  let { page, f, errors } = await open(`:root { --img: url(a.png); } html { --img: url(a.png); } .card { background-image: var(--img); transition: background-image 1s; }`);
  await f.evaluate(() => {
    window.__ev = [];
    window.__seen = [];
    for (const k of ["transitionrun", "transitionstart", "transitioncancel", "transitionend"]) document.addEventListener(k, (e) => window.__ev.push(`${k}:${e.propertyName}`), true);
    // (What the rule is written to, to ask.)
    const style = document.querySelector("style").sheet.cssRules[0].style, set = style.setProperty;
    style.setProperty = function (n, v, p) {
      window.__seen.push(v);
      return set.call(this, n, v, p);
    };
  });
  for (let i = 0; i < 3; i++) await act(page, { type: "refresh" });
  await page.waitForTimeout(150);
  assert.deepEqual(await f.evaluate(() => [window.__ev, [...new Set(window.__seen)]]), [[], []]);
  assert.equal((await token(page, "--img")).where.filter((w) => w.on).length, 1);
  assert.deepEqual(errors, []);
  await page.close();

  ({ page, f, errors } = await open(`html.dark { --x: max(env(safe-area-inset-left), 12px); } :root { --x: env(safe-area-inset-left); }`, { html: 'class="dark"' }));
  assert.deepEqual((await token(page, "--x")).where.map((w) => !!w.on), [true, false]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("values set in the root element's own style and the body's, put back: both style attributes are as they were, to the letter", async () => {
  const { page, f, errors } = await open(`:root { --y: 1px; }`, { html: 'style="--inline:3px"' });
  const attrs = () => f.evaluate(() => [document.documentElement.getAttribute("style"), document.body.getAttribute("style")]);
  await f.evaluate(() => document.body.setAttribute("style", "--b:1px ;color:red"));
  await act(page, { type: "refresh" });
  await act(page, { type: "set", name: "--inline", value: "7px" });
  await act(page, { type: "set", name: "--b", value: "2px", scope: 0 });
  assert.deepEqual([await computed(f, "--inline"), await f.evaluate(() => getComputedStyle(document.body).getPropertyValue("--b"))], ["7px", "2px"]);
  await act(page, { type: "refresh" });
  await act(page, { type: "set", name: "--inline", value: "" });
  await act(page, { type: "reset" });
  assert.deepEqual(await attrs(), ["--inline:3px", "--b:1px ;color:red"]);
  // …but not over what the page has written there meanwhile.
  await act(page, { type: "set", name: "--inline", value: "7px" });
  await f.evaluate(() => (document.documentElement.style.color = "red"));
  await act(page, { type: "reset" });
  assert.equal((await attrs())[0], "--inline: 3px; color: red;");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a colour worked out by the layer is the one the engine reads, its alpha and a near-grey's hue with it", async () => {
  const two = (n) => n.toString(16).padStart(2, "0");
  const values = ["#fff", "#000", "#808080", "#f008", "#12345601", "#ABCDEF", "#e9d7d7", "#847474", "#010203", "rgb(255, 0, 0)", "rgba(1, 2, 3, 0.5)", "rgba(9, 8, 7, 33.3%)", "rgb(1 2 3 / 0.5)", "rgb(200 100 50 / 12%)", "rgb(300, 0, 999)", "rgba(1, 2, 3, 0)", "rgb(1.5 2 3)", "rgb(10% 20% 30%)", "hsl(210 40% 98%)", "rebeccapurple"];
  for (let i = 0; i < 256; i += 5) values.push(`#${two(i).repeat(3)}`, `#${two(i)}${two((i * 7) % 256)}${two((i * 13 + 90) % 256)}`, `#${two(200 + (i % 50))}${two(205 + (i % 47))}${two(210 + (i % 43))}${two(i)}`);
  const { page, f, errors } = await open(`:root { ${values.map((v, i) => `--c${i}: ${v};`).join(" ")} }`);
  const by = Object.fromEntries((await view(page)).tokens.map((t) => [t.name, t]));
  const said = await f.evaluate((all) => all.map((v) => {
    const el = document.body.appendChild(document.createElement("i"));
    el.style.color = `oklch(from ${v} l c h)`;
    return getComputedStyle(el).color;
  }), values);
  for (const [i, v] of values.entries()) {
    const [l, c, h, alpha] = said[i].match(/none|[\d.]+(e-?\d+)?/g).map((x) => (x === "none" ? 0 : Number(x)));
    const got = by[`--c${i}`].lch;
    assert.ok(near(got[0], l, 2e-6) && near(got[1], c < 2e-4 ? 0 : c, 2e-6) && near(got[2], h, 2e-3), `${v}: ${got} for ${said[i]}`);
    assert.equal(got[3], alpha ?? 1, v);
  }
  assert.deepEqual(errors, []);
  await page.close();
});

test("a colour and a size read by the layer are what getComputedStyle writes, whatever way they are written; the variable a computed value is", async () => {
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><html style="font-size: 17.3px"><body></body></html>`);
  await page.addScriptTag({ content: build(`import { colourOf, learnColours, learnSizes, sizeOf, tokenMatch } from "./canvas/tokens.js"; import { root } from "./mount.js"; window.__t = { colourOf, learnColours, learnSizes, sizeOf, tokenMatch, root };`) });
  const off = await page.evaluate(() => {
    const { colourOf, learnColours, learnSizes, sizeOf, root } = window.__t, bad = [];
    const el = root.appendChild(document.createElement("div"));
    el.style.position = "absolute";
    const colours = ["#abc", "#abcd", "#aabbcc", "#AABBCC80", "#ab", "#abcde", "#ggg", "red", "RGB(1,2,3)", "rgb(1 2 3)", "rgb(1, 2 3)", "rgb(1 2 3, .5)", "rgb(1 2 3/.5)", "rgb(1 2 3 / 0.999)", "rgb(300, 0, 999)", "rgb(-1, 2, 3)", "rgb(1.5, 2, 3)", "rgb(none 2 3)", "hsl(9 9% 9%)", "12px", "var(--no", "transparent"];
    for (let i = 0; i < 256; i++) colours.push(`#010203${i.toString(16).padStart(2, "0")}`, `rgba(1, 2, 3, ${i / 250})`, `rgb(1 2 3 / ${i / 2}%)`);
    // (Half of them asked together, half one by one.)
    learnColours(colours.filter((_, i) => i % 2), root);
    for (const v of colours) {
      el.style.color = "";
      el.style.color = v;
      const want = el.style.color ? getComputedStyle(el).color : "";
      if (colourOf(v, root) !== want) bad.push([v, colourOf(v, root), want]);
    }
    const sizes = ["0px", "-0px", "+4px", "16PX", "1.px", "1e3px", "2184.125px", "0.3333333px", "-99999999px", "1rem", ".5rem", "-2rem", "126.25rem", "9125rem", "calc(1rem + 2px)", "1em", "50%", "#fff", "rgb(1, 2, 3)", "auto"];
    for (let i = 0; i < 300; i++) sizes.push(`${i / 16}rem`, `${i / 7}px`);
    learnSizes(["auto", "calc(1rem + 2px)", "1em", "50%", "red", "0.3333333px"], root);
    for (const v of sizes) {
      el.style.marginLeft = "";
      el.style.marginLeft = v;
      const want = el.style.marginLeft && !v.includes("%") ? parseFloat(getComputedStyle(el).marginLeft) : NaN;
      if (!Object.is(sizeOf(v, root), want)) bad.push([v, sizeOf(v, root), want]);
    }
    el.remove();
    return bad;
  });
  assert.deepEqual(off, []);

  const toks = Object.entries({
    "--space-4": "16px", "--gap": "calc(8px * 2)", "--space-near": "16.04px", "--space-far": "16.06px", "--space-em": "1em", "--radius": "16px", "--z": "16",
    "--other": "rgb(255 0 0)", "--color-red": "#f00", "--red-too": "hsl(0 100% 50%)", "--font-sans": '"Inter", serif', "--font-weight-bold": "700",
  }).map(([name, value]) => ({ name, value }));
  const match = (prop, v, list = toks) => page.evaluate(([p, v, l]) => window.__t.tokenMatch(p, v, l, window.__t.root), [prop, v, list]);
  assert.deepEqual(await match("padding", "16px"), { names: ["--space-4"], others: ["--space-near"] });
  assert.deepEqual(await match("gap", "16px"), { names: ["--gap"], others: ["--space-4", "--space-near"] });
  assert.deepEqual(await match("border-radius", "16px"), { names: ["--radius"], others: [] });
  assert.equal(await match("padding", "16px 3px"), null);
  assert.deepEqual(await match("color", "rgb(255, 0, 0)"), { names: ["--color-red"], others: ["--other", "--red-too"] });
  assert.deepEqual(await match("font-family", "Inter, serif"), { names: ["--font-sans"], others: [] });
  assert.deepEqual(await match("font-weight", "700"), { names: ["--font-weight-bold"], others: [] });
  assert.equal(await match("display", "flex"), null);
  assert.equal(await match("padding", "16px", [{ name: "--space-em", value: "1em" }]), null);
  await page.close();
});

test("a component's stylesheet replaced inside its shadow root, which nothing in the document tells: the value set is in the new rule, the view up or not", async () => {
  const CSS = ":host { --pad: 8px; display: block; padding: var(--pad); }";
  const card = `<x-card><template shadowrootmode="open"><style>${CSS}</style></template></x-card>`;
  const { page, f, errors } = await open(":root { --y: 1px; }", { body: card + card });
  const swap = () => f.evaluate((css) => (document.querySelectorAll("x-card")[1].shadowRoot.innerHTML = `<style>${css}</style>`), CSS);
  const both = () => until(page, () => [...document.getElementById("page").contentDocument.querySelectorAll("x-card")].every((el) => getComputedStyle(el).paddingTop === "24px"));
  await act(page, { type: "set", name: "--pad", value: "24px", scope: 0 });
  await both();
  await swap();
  await both();
  await act(page, { type: "stop" });
  await swap();
  await both();
  assert.deepEqual(errors, []);
  await page.close();
});
