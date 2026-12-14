// End-to-end tests for Edit's states stage (S, src/canvas/states.js) on harness/states-page.html:
// the selection alone with a copy per state, laid out and labelled; the app's part (forcing the
// pseudo-classes over the debugger, app/src/main/force-states.ts) played here over the test's
// own CDP session; the element's edits on every copy; and the page put back exactly on leaving.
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

const frames = (f, n = 2) => f.evaluate((k) => new Promise((done) => {
  const step = () => (k-- > 0 ? requestAnimationFrame(step) : done());
  step();
}), n);
const until = (page, fn) => page.waitForFunction(`(() => { const v = window.__harness.panel.filter((m) => m.panel === "canvas" && m.view).at(-1)?.view; return !!v && (${fn})(v); })()`);
const view = (page) => page.evaluate(() => window.__harness.panel.filter((m) => m.panel === "canvas" && m.view).at(-1).view);
const act = (page, a) => page.evaluate((x) => window.__harness.act("canvas", x), a);

async function open() {
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/?delay=150&page=states`);
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/states-page.html"));
  await f.waitForFunction(() => document.querySelector("b42-review") && document.documentElement.hasAttribute("data-b42-review"));
  await page.evaluate(() => window.__harness.hostDocks(["canvas"]));
  await f.evaluate(() => window.__b42.receive({ type: "mode", mode: "canvas" }));
  await page.waitForFunction(() => window.__harness.panel.some((m) => m.panel === "canvas" && m.view));
  // What the overlay says to the app about the stage, kept for the test.
  await f.evaluate(() => {
    const was = window.__review;
    window.__states = [];
    window.__review = (s) => {
      const m = JSON.parse(s);
      if (m.type === "states") window.__states.push(m.on);
      else was(s);
    };
  });
  const cdp = await page.context().newCDPSession(page);
  return { page, f, errors, cdp };
}

/** The app's part (force-states.ts): every element of the page's frame that names pseudo-classes
 *  in data-b42f has them forced. (Pierced: the page is the harness's iframe here.) */
async function force(cdp) {
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  const docs = [];
  const walk = (n) => {
    if (n.contentDocument) docs.push(n.contentDocument);
    for (const c of n.children || []) walk(c);
  };
  walk(root);
  for (const d of docs) {
    const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: d.nodeId, selector: "[data-b42f]" });
    for (const nodeId of nodeIds) {
      const { attributes } = await cdp.send("DOM.getAttributes", { nodeId });
      const said = attributes[attributes.indexOf("data-b42f") + 1];
      await cdp.send("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: said.split(" ") });
    }
  }
}
/** The app's part, and then its word to the overlay that it is done (page.ts: "states-forced"). */
async function forceAndSay(cdp, f) {
  await force(cdp);
  await f.evaluate(() => window.__b42.receive({ type: "states-forced" }));
}

const select = async (page, f, sel, dx = 8) => {
  const b = await f.locator(sel).boundingBox();
  await page.mouse.click(b.x + dx, b.y + 8);
  await frames(f);
};
/** What the stage shows: each state's copy and its look, the labels, what else is drawn. */
const stage = (f) => f.evaluate(() => {
  const r = document.querySelector("b42-review").shadowRoot;
  const copies = [...document.querySelectorAll("[data-b42s]")].map((el) => {
    const cs = getComputedStyle(el), b = el.getBoundingClientRect();
    return { state: el.getAttribute("data-b42s"), bg: cs.backgroundColor, outline: cs.outlineStyle, opacity: cs.opacity, color: cs.color, vis: cs.visibility,
      x: b.left, y: b.top, w: b.width, h: b.height, id: el.id, disabled: el.disabled === true, checked: el.querySelector("input")?.checked ?? null };
  });
  const labels = [...r.querySelectorAll(".st-label")].filter((d) => !d.hidden && d.checkVisibility()).map((d) => d.textContent);
  return { copies, labels, other: getComputedStyle(document.querySelector("#words")).visibility, clip: getComputedStyle(document.querySelector(".card")).overflow };
});

test("S shows the selection alone with its states side by side; the app's forcing shows them; Esc puts the page back", async () => {
  const { page, f, errors, cdp } = await open();
  const before = await f.evaluate(() => document.body.innerHTML);
  await select(page, f, "#buy");
  await until(page, "(v) => v.sel");
  await page.keyboard.press("s");
  await f.waitForFunction(() => document.querySelectorAll("[data-b42s]").length === 5);
  assert.deepEqual(await f.evaluate(() => window.__states), [true]);
  await forceAndSay(cdp, f); // (the "same" check reads once the app says it has forced them)
  const s = await stage(f);
  const by = Object.fromEntries(s.copies.map((c) => [c.state, c]));
  assert.deepEqual(s.copies.map((c) => c.state), ["default", "hover", "focus-visible", "active", "disabled"]);
  assert.equal(by.default.id, "buy");
  assert.equal(await f.evaluate(() => getComputedStyle(document.body).cursor), "default");
  assert.ok(s.copies.slice(1).every((c) => !c.id), "the copies have no ids");
  assert.equal(by.default.bg, "rgb(37, 99, 235)");
  assert.equal(by.hover.bg, "rgb(30, 64, 175)");
  assert.equal(by.active.bg, "rgb(23, 37, 84)");
  assert.equal(by["focus-visible"].outline, "solid");
  assert.equal(by.disabled.disabled, true);
  assert.equal(by.disabled.opacity, "0.4");
  // each the element's size, none on another, all in the view
  for (const c of s.copies) {
    assert.ok(Math.abs(c.w - by.default.w) < 1 && Math.abs(c.h - by.default.h) < 1, `${c.state} is the element's size`);
    assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= 1200 && c.y + c.h <= 800, `${c.state} is in the view`);
    assert.equal(c.vis, "visible");
  }
  for (const a of s.copies) for (const b of s.copies) if (a !== b) assert.ok(a.x + a.w <= b.x + 0.5 || b.x + b.w <= a.x + 0.5 || a.y + a.h <= b.y + 0.5 || b.y + b.h <= a.y + 0.5, `${a.state} and ${b.state} do not overlap`);
  assert.deepEqual(s.labels, ["default", "hover", "focus-visible", "active", "disabled"]);
  assert.equal(s.other, "hidden");
  assert.equal(s.clip, "visible", "the card that clipped lets the copies show");
  // the copies are not the page's: the tree does not list them
  const v = await view(page);
  assert.ok(!JSON.stringify(v.rows || []).includes("data-b42s"));

  // Esc: back exactly as it was
  await page.keyboard.press("Escape");
  await frames(f);
  assert.equal(await f.evaluate(() => document.querySelectorAll("[data-b42s], [data-b42f]").length), 0);
  assert.equal(await f.evaluate(() => getComputedStyle(document.querySelector("#words")).visibility), "visible");
  assert.equal(await f.evaluate(() => getComputedStyle(document.querySelector(".card")).overflow), "hidden");
  assert.equal(await f.evaluate(() => getComputedStyle(document.body).transform), "none");
  assert.equal((await f.evaluate(() => document.body.innerHTML)).replace(/ data-b42e="[a-z0-9]+"/g, ""), before);
  assert.deepEqual(await f.evaluate(() => window.__states), [true, false]);
  assert.ok(await until(page, "(v) => v.sel"), "the selection stays");
  assert.deepEqual(errors, []);
  await page.close();
});

test("an edit of the element shows on every copy; a click on a copy edits the element; a state that looks the same is said", async () => {
  const { page, f, errors, cdp } = await open();
  await select(page, f, "#buy");
  const v = await until(page, "(v) => v.sel").then(() => view(page));
  await page.keyboard.press("s");
  await f.waitForFunction(() => document.querySelectorAll("[data-b42s]").length === 5);
  await act(page, { type: "text", field: "css", id: v.sel.id, text: "border-radius: 20px;\npadding: 16px 30px;" });
  await f.waitForFunction(() => [...document.querySelectorAll("[data-b42s]")].every((el) => getComputedStyle(el).borderTopLeftRadius === "20px" && getComputedStyle(el).paddingLeft === "30px"));
  // (laid out again at the element's new size)
  await f.waitForFunction(() => {
    const [a, ...rest] = [...document.querySelectorAll("[data-b42s]")].map((el) => el.offsetWidth);
    return rest.every((w) => w === a);
  });
  // a click on the hover copy's arrow selects the element's arrow
  await force(cdp);
  const arrow = await f.locator('[data-b42s="hover"] .ic').boundingBox();
  await page.mouse.click(arrow.x + arrow.width / 2, arrow.y + arrow.height / 2);
  await frames(f);
  const sel = await until(page, "(v) => v.sel && v.sel.id !== " + v.sel.id).then(() => view(page));
  assert.match(JSON.stringify(sel.sel), /span/);
  assert.equal(await f.evaluate(() => document.querySelectorAll("[data-b42s]").length), 5, "the stage stays: the arrow is in the element");
  // text edited in the element (the page writes it) is in every copy
  await f.evaluate(() => (document.querySelector("#buy").firstChild.data = "Order "));
  await f.waitForFunction(() => [...document.querySelectorAll("[data-b42s]")].every((el) => el.textContent.startsWith("Order")));
  assert.equal(await f.evaluate(() => document.querySelectorAll("[data-b42s]").length), 5);
  await f.waitForTimeout(800);
  await force(cdp);
  // Plain words: no focus to show; hover and active look the same, and say so
  await page.keyboard.press("Escape"); // (out of the stage)
  await select(page, f, "#words");
  await page.keyboard.press("s");
  await f.waitForFunction(() => document.querySelectorAll("[data-b42s]").length === 3);
  await forceAndSay(cdp, f);
  await f.waitForFunction(() => [...document.querySelector("b42-review").shadowRoot.querySelectorAll(".st-label")].filter((d) => !d.hidden).map((d) => d.textContent).join("|") === "default|hover · same|active · same");
  // Another element selected from the tree moves the stage to it: the checkbox's label, with checked
  await act(page, { type: "escape" });
  await select(page, f, "#opt", 80); // (its words: at its start is the box)
  await page.keyboard.press("s");
  await f.waitForFunction(() => document.querySelector('[data-b42s="checked"]'));
  const s = await stage(f);
  assert.deepEqual(s.copies.map((c) => c.state), ["default", "hover", "focus-within", "active", "disabled", "checked"]);
  assert.equal(s.copies.find((c) => c.state === "checked").checked, true);
  assert.equal(s.copies.find((c) => c.state === "checked").color, "rgb(22, 163, 74)");
  assert.equal(s.copies.find((c) => c.state === "default").checked, false, "the page's own box stays unchecked");
  await page.keyboard.press("s");
  await frames(f);
  assert.equal(await f.evaluate(() => document.querySelectorAll("[data-b42s]").length), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test("the host's States button (the act \"states\") does what S does, and the view says the stage is up", async () => {
  const { page, f, errors } = await open();
  await act(page, { type: "states" }); // (nothing selected: nothing happens)
  await frames(f);
  assert.equal(await f.evaluate(() => document.querySelectorAll("[data-b42s]").length), 0);
  assert.equal((await view(page)).states, false);
  await select(page, f, "#buy");
  await until(page, "(v) => v.sel");
  await act(page, { type: "states" });
  await f.waitForFunction(() => document.querySelectorAll("[data-b42s]").length === 5);
  await until(page, "(v) => v.states === true");
  await act(page, { type: "states" });
  await until(page, "(v) => v.states === false");
  assert.equal(await f.evaluate(() => document.querySelectorAll("[data-b42s]").length), 0);
  assert.deepEqual(await f.evaluate(() => window.__states), [true, false]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("with the stage up and the page idle, the stage asks for no frames; the labels follow a change of size", async () => {
  const { page, f, errors, cdp } = await open();
  await select(page, f, "#buy");
  await until(page, "(v) => v.sel");
  await page.keyboard.press("s");
  await f.waitForFunction(() => document.querySelectorAll("[data-b42s]").length === 5);
  await forceAndSay(cdp, f);
  await f.waitForTimeout(300); // (the layer's own work after S settles)
  // Every frame asked for in the page's world from now on, but the layer's own redraws (render.js
  // kick(): its slow idle tick, a few a second, the same with or without the stage).
  const asked = await f.evaluate(() => new Promise((done) => {
    const was = window.requestAnimationFrame;
    const by = [];
    window.requestAnimationFrame = (cb) => {
      const caller = new Error().stack.split("\n")[2] || "";
      if (!/\bat kick\b/.test(caller)) by.push(caller.trim());
      return was.call(window, cb);
    };
    setTimeout(() => ((window.requestAnimationFrame = was), done(by.length)), 1000);
  }));
  assert.equal(asked, 0, "no frame loop while the stage is up and nothing changes");
  // A change of the element's size still puts each label over its box.
  await f.evaluate(() => (document.querySelector("#buy").style.paddingLeft = "60px"));
  await f.waitForFunction(() => {
    const labels = [...document.querySelector("b42-review").shadowRoot.querySelectorAll(".st-label")].filter((d) => !d.hidden);
    const boxes = [...document.querySelectorAll("[data-b42s]")];
    return labels.length === boxes.length && boxes.every((b, i) => Math.abs(parseFloat(labels[i].style.left) - Math.round(b.getBoundingClientRect().left)) < 1);
  });
  assert.deepEqual(errors, []);
  await page.close();
});

test("an attribute the page writes inside the element reaches every copy, and the copies are not made again", async () => {
  const { page, f, errors } = await open();
  await select(page, f, "#buy");
  await until(page, "(v) => v.sel");
  await page.keyboard.press("s");
  await f.waitForFunction(() => document.querySelectorAll("[data-b42s]").length === 5);
  await f.evaluate(() => {
    window.__copies = [...document.querySelectorAll("[data-b42s]:not([data-b42s=default])")];
    window.__states.length = 0;
  });
  // (a framework's class on hover, inside the element, and one on the element itself)
  await f.evaluate(() => {
    document.querySelector("#buy .ic").classList.add("lit");
    document.querySelector("#buy").setAttribute("data-tone", "loud");
  });
  await f.waitForFunction(() => window.__copies.every((c) => c.querySelector(".ic").classList.contains("lit") && c.getAttribute("data-tone") === "loud"));
  await frames(f, 3);
  assert.equal(await f.evaluate(() => window.__copies.every((c) => c.isConnected)), true, "the same copies");
  assert.deepEqual(await f.evaluate(() => [...document.querySelectorAll("[data-b42s]:not([data-b42s=default])")].map((c) => window.__copies.indexOf(c))), [0, 1, 2, 3]);
  assert.deepEqual(await f.evaluate(() => window.__states), [], "the app is not asked to force them again");
  // Taken off again, it goes from the copies too; the copies keep what is theirs.
  await f.evaluate(() => document.querySelector("#buy").removeAttribute("data-tone"));
  await f.waitForFunction(() => window.__copies.every((c) => !c.hasAttribute("data-tone")));
  assert.deepEqual(await f.evaluate(() => window.__copies.map((c) => [c.id, c.getAttribute("data-b42s")])), [["", "hover"], ["", "focus-visible"], ["", "active"], ["", "disabled"]]);
  assert.equal(await f.evaluate(() => window.__copies[3].disabled), true);
  assert.deepEqual(errors, []);
  await page.close();
});

test("States crosses custom and RTL text with forced states without changing the source", async () => {
  const { page, f, errors, cdp } = await open();
  page.setDefaultTimeout(4000);
  await select(page, f, "#buy");
  await until(page, "(v) => v.sel");
  const v = await view(page);
  await page.keyboard.press("s");
  await f.locator(".st-menu-btn").last().click();
  await f.locator(".st-item").filter({ hasText: "Right to left" }).click();
  await frames(f);
  await f.locator(".st-input").click();
  await page.keyboard.type("saves");
  await page.keyboard.press("Backspace");
  await frames(f);
  assert.equal(await f.locator("[data-b42s]").count(), 15);
  assert.equal(await f.locator("[data-b42s=custom-hover]").textContent(), "save →");
  assert.equal(await f.locator("[data-b42s=rtl-default]").getAttribute("dir"), "rtl");
  assert.equal(await f.locator("#buy").textContent(), "Buy →");
  await page.keyboard.press("Escape");
  assert.equal(await f.locator(".st-menu:visible").count(), 0);
  await forceAndSay(cdp, f);
  const s = await stage(f);
  assert.equal(s.copies.find((c) => c.state === "custom-hover").bg, "rgb(30, 64, 175)");
  assert.ok(s.labels.includes("RTL · default"));
  await act(page, { type: "text", field: "css", id: v.sel.id, text: "border-radius: 20px;" });
  await f.waitForFunction(() => [...document.querySelectorAll("[data-b42s]")].every((el) => getComputedStyle(el).borderTopLeftRadius === "20px"));
  await page.keyboard.press("Escape");
  assert.equal(await f.locator("[data-b42s], .st-toolbar").count(), 0);
  assert.equal(await f.locator("#buy").textContent(), "Buy →");
  assert.deepEqual(errors, []);
  await page.close();
});

test("States filters down to Default, restores all, switches backdrop, lays out and pans", async () => {
  const { page, f, errors } = await open();
  page.setDefaultTimeout(4000);
  await select(page, f, "#words");
  await until(page, "(v) => v.sel");
  await page.keyboard.press("s");
  await f.locator(".st-menu-btn").first().focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await frames(f);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Space");
  await frames(f);
  assert.equal(await f.locator("[data-b42s]").count(), 1);
  await f.getByRole("button", { name: "All", exact: true }).click();
  await frames(f);
  assert.equal(await f.locator("[data-b42s]").count(), 3);
  await f.locator('[data-v="dark"]').click();
  await frames(f);
  assert.equal(await f.evaluate(() => getComputedStyle(document.body).backgroundColor), "rgb(20, 20, 20)");
  await f.locator('[data-v="column"]').click();
  await frames(f);
  const col = (await stage(f)).copies;
  assert.ok(col.every((c) => Math.abs(c.x - col[0].x) < 1));
  await f.locator('[data-v="row"]').click();
  await f.locator(".st-zval").click();
  await frames(f);
  const row = (await stage(f)).copies;
  assert.ok(row.every((c) => Math.abs(c.y - row[0].y) < 1));
  assert.ok(row[0].x < 0);
  await page.mouse.move(400, 400);
  await page.mouse.wheel(0, -3000);
  await f.waitForFunction(() => document.querySelector("#words").getBoundingClientRect().left >= 0);
  await f.locator(".st-zval").click();
  await frames(f);
  assert.ok((await stage(f)).copies.every((c) => c.x >= 0 && c.x + c.w <= 1200));
  await f.locator(".st-close").click();
  assert.equal(await f.locator("[data-b42s], .st-toolbar").count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

/** A live component with enough padding to select the container itself. */
async function component(markup, target = "#fixture") {
  const ctx = await open();
  const { page, f } = ctx;
  page.setDefaultTimeout(5000);
  await f.evaluate((html) => {
    document.body.insertAdjacentHTML("afterbegin", html);
    document.querySelector("#fixture").style.cssText = "width:320px;padding:20px;background:white";
  }, markup);
  await frames(f);
  await select(page, f, target);
  await until(page, "(v) => v.sel");
  await page.keyboard.press("s");
  await f.locator(".st-toolbar").waitFor();
  assert.equal(await f.locator(target).getAttribute("data-b42s"), "default");
  return ctx;
}

test("a pricing card previews every label once, keeping prices, icons, and CSS-hidden text intact", async () => {
  const { page, f, errors } = await component(`<article id="fixture">
    <style>.mobile-copy {display:none}</style>
    <h3>Studio plan</h3><span class="price">$29.99</span>
    <div>Manage your projects</div>
    <div class="mobile-copy">A longer mobile description</div>
    <button>Start free trial <span aria-hidden="true">→</span></button>
  </article>`);
  const original = await f.locator("#fixture").innerHTML();
  const count = await f.locator("[data-b42s]").count();
  await f.locator(".st-menu-btn").last().click();
  for (const id of ["double", "blank", "rtl"]) {
    await f.locator(`[data-preset=${id}]`).click();
    await frames(f);
  }
  assert.equal(await f.locator("[data-b42s]").count(), count + 3);
  const doubled = f.locator("[data-b42s=double-default]");
  assert.equal(await doubled.locator("h3").textContent(), "Studio plan Studio plan");
  assert.equal(await doubled.locator("div").first().textContent(), "Manage your projects Manage your projects");
  assert.equal(await doubled.locator("button").textContent(), "Start free trial Start free trial →");
  assert.equal(await doubled.locator(".mobile-copy").textContent(), "A longer mobile description");
  assert.equal(await f.locator("[data-b42s=blank-default] h3:empty").count(), 1);
  assert.equal(await f.locator("[data-b42s=blank-default] .price").textContent(), "$29.99");
  assert.equal(await f.locator("[data-b42s=rtl-default]").getAttribute("dir"), "rtl");
  assert.equal(await f.locator("[data-b42s=rtl-default] .price").textContent(), "$29.99");
  assert.equal(await f.locator("#fixture").innerHTML(), original);
  await f.locator(".st-close").click();
  assert.equal(await f.locator("#fixture").innerHTML(), original);
  assert.deepEqual(errors, []);
  await page.close();
});

test("form previews keep placeholders as placeholders and preserve source field values", async () => {
  const {page, f, errors} = await component(`<form id="fixture">
    <label>Full name<input placeholder="Your name"></label>
    <label>City<input value="San Diego"></label>
    <input type="number" value="200">
  </form>`);
  await f.locator(".st-menu-btn").last().click();
  await f.locator("[data-preset=double]").click();
  const fields = f.locator("[data-b42s=double-default] input");
  await fields.first().waitFor();
  assert.equal(await fields.first().getAttribute("placeholder"), "Your name Your name");
  assert.ok(await fields.first().evaluate((el) => el.matches(":placeholder-shown")));
  assert.equal(await fields.nth(1).inputValue(), "San Diego San Diego");
  assert.equal(await fields.last().inputValue(), "200");
  assert.equal(await f.locator("#fixture input").nth(1).inputValue(), "San Diego");
  assert.deepEqual(errors, []);
  await page.close();
});

test("a whole table previews all cells, but a single cell explains why Content is unavailable", async () => {
  const {page, f, errors} = await component(`<table id="fixture"><tbody>
    <tr><td id="city" style="padding:16px">New York</td><td>12%</td></tr>
    <tr><td>San Francisco</td><td>45%</td></tr>
  </tbody></table>`);
  await f.locator(".st-menu-btn").last().click();
  await f.locator("[data-preset=double]").click();
  await frames(f);
  assert.deepEqual(await f.locator("[data-b42s=double-default] td").allTextContents(),
    ["New York New York", "12%", "San Francisco San Francisco", "45%"]);
  await f.locator(".st-close").click();
  await frames(f);
  await select(page, f, "#city");
  await page.keyboard.press("s");
  const content = f.locator(".st-menu-btn").last();
  await content.waitFor();
  assert.ok(await content.isDisabled());
  assert.match(await content.getAttribute("title"), /whole table/);
  assert.deepEqual(errors, []);
  await page.close();
});

test("Custom edits are independent and expire when a different label takes the same place", async () => {
  const { page, f, errors } = await component(`<article id="fixture">
    <h3>Studio plan</h3><div>Manage projects</div><button>Start trial</button>
  </article>`);
  await f.locator(".st-menu-btn").last().click();
  const inputs = f.locator(".st-input");
  await inputs.first().waitFor();
  assert.equal(await inputs.count(), 3);
  assert.equal(await inputs.first().inputValue(), "Studio plan");
  const copy = f.locator("[data-b42s=custom-default]");
  assert.equal(await copy.count(), 0);
  await inputs.first().fill("Team plan");
  await copy.waitFor();
  await inputs.nth(2).fill("Try today");
  await frames(f);
  assert.deepEqual(await copy.locator("h3, div, button").allTextContents(), ["Team plan", "Manage projects", "Try today"]);
  await f.locator("#fixture h3").evaluate((h) => { h.textContent = "Personal plan"; });
  await frames(f);
  assert.deepEqual(await copy.locator("h3, div, button").allTextContents(), ["Personal plan", "Manage projects", "Try today"]);
  await inputs.nth(2).fill("Start trial");
  await frames(f);
  assert.equal(await copy.count(), 0);
  assert.equal(await f.locator("#fixture button").textContent(), "Start trial");
  assert.deepEqual(errors, []);
  await page.close();
});

test("previews of a single field inside a form never submit duplicate values", async () => {
  const { page, f, errors } = await component(`<form id="fixture">
    <input id="name" name="name" value="Studio team" style="padding:12px">
  </form>`, "#name");
  await f.locator(".st-menu-btn").last().click();
  await f.locator("[data-preset=double]").click();
  await f.locator("[data-b42s=double-hover]").waitFor();
  assert.equal(await f.locator("[data-b42s=double-hover]").inputValue(), "Studio team Studio team");
  assert.deepEqual(await f.evaluate(() => [...new FormData(document.querySelector("#fixture"))]), [["name", "Studio team"]]);
  assert.deepEqual(errors, []);
  await page.close();
});

test("the Custom editor limits fields, accepts a blank value, and resets without dropping other presets", async () => {
  const { page, f, errors } = await component(`<article id="fixture">${Array.from({ length: 10 }, (_, i) => `<div>Label ${i}</div>`).join("")}</article>`);
  await f.locator(".st-menu-btn").last().click();
  await f.locator("[data-preset=double]").click();
  await frames(f);
  assert.equal(await f.locator(".st-input").count(), 8);
  assert.equal(await f.locator(".st-more").textContent(), "2 more not shown");
  await f.locator("[data-preset=custom]").click();
  await frames(f);
  const copy = f.locator("[data-b42s=custom-default]");
  assert.equal(await copy.count(), 0);
  await f.locator(".st-input").first().fill("");
  await copy.waitFor();
  assert.equal(await copy.locator("div").first().textContent(), "");
  assert.equal(await copy.locator("div").last().textContent(), "Label 9");
  await f.getByRole("button", { name: "Reset", exact: true }).click();
  await frames(f);
  assert.equal(await copy.count(), 0);
  assert.equal(await f.locator("[data-b42s=double-default] div").count(), 10);
  assert.deepEqual(errors, []);
  await page.close();
});
