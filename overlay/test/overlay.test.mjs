// End-to-end tests for the overlay in the harness, using a system Chromium (no browser download).
// CHROMIUM=/path/to/chrome overrides the browser. Run: bun run test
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
const MOD = process.platform === "darwin" ? "Meta" : "Control";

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

async function open(delay = 150) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.goto(`${base}/?delay=${delay}`);
  const f = await pageFrame(page);
  return { page, f };
}

async function pageFrame(page) {
  await page.waitForFunction(() => document.getElementById("page").contentWindow?.__b42);
  const f = page.frames().find((fr) => fr.url().endsWith("/harness/page.html"));
  await f.waitForFunction(() => document.querySelector("b42-review"));
  // let the host's "state" reply land
  await f.waitForFunction(() => document.documentElement.hasAttribute("data-b42-review"));
  return f;
}

const center = (b) => [b.x + b.width / 2, b.y + b.height / 2];
const box = async (f, sel) => {
  const b = await f.locator(sel).first().boundingBox();
  assert.ok(b, `no box for ${sel}`);
  return b;
};
const clickAt = async (page, f, sel, opts = {}) => {
  const [x, y] = center(await box(f, sel));
  if (opts.shift) await page.keyboard.down("Shift");
  await page.mouse.click(x, y);
  if (opts.shift) await page.keyboard.up("Shift");
};
const notes = (page) =>
  page.evaluate(() =>
    window.__harness.notes.map((n) => ({
      text: n.text,
      targets: n.targets.map((t) => t.selector),
      strokes: n.strokes.length,
      area: !!n.area,
      status: n.status,
      prompt: n.prompt,
    })),
  );
const waitNotes = (page, count) => page.waitForFunction((c) => window.__harness.notes.length >= c, count);
const shadow = (f, fn) => f.evaluate(fn);
const cardOpen = (f) => shadow(f, () => !document.querySelector("b42-review").shadowRoot.querySelector(".card").hidden);

test("click, type, Enter sends one note; page never sees the click or keys", async () => {
  const { page, f } = await open();
  await clickAt(page, f, "#cta");
  assert.equal(await cardOpen(f), true);
  await page.keyboard.type("make it bigger");
  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  const [n] = await notes(page);
  assert.equal(n.text, "make it bigger");
  assert.deepEqual(n.targets, ["#cta"]);
  assert.match(n.prompt, /"Start free trial"/);
  assert.equal(await f.evaluate(() => window.pageClicks), 0);
  assert.equal(await f.evaluate(() => window.pageKeys), 0);
  assert.equal(await cardOpen(f), false);
  await page.close();
});

test("the accent follows the page's theme when a class flips it, with no element added", async () => {
  const { page, f } = await open();
  const accent = () => f.evaluate(() => document.querySelector("b42-review").style.getPropertyValue("--pa"));
  await f.waitForFunction(() => document.querySelector("b42-review").style.getPropertyValue("--pa"));
  const light = await accent();
  // The rule first (an element added, which looks at the accent again), then only the class.
  await f.evaluate(() => {
    const s = document.createElement("style");
    s.textContent = ".b42-test-dark { background: #111 !important; }";
    document.head.append(s);
  });
  await page.waitForTimeout(400);
  assert.equal(await accent(), light, "no class yet: still the light page's accent");
  await f.evaluate(() => document.body.classList.add("b42-test-dark"));
  // On the slow tick, within a few frames at most.
  await f.waitForFunction((was) => document.querySelector("b42-review").style.getPropertyValue("--pa") !== was, light, { timeout: 2000 });
  assert.equal(await accent(), "#fffaa0");
  await page.close();
});

test("Preview draws no pins and asks for no frames for them; Annotate draws them again", async () => {
  const { page, f } = await open(50);
  await clickAt(page, f, "#cta");
  await page.keyboard.type("x");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__harness.notes[0]?.status === "done");
  const pins = () => f.evaluate(() => document.querySelector("b42-review").shadowRoot.querySelectorAll(".pin").length);
  await f.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelectorAll(".pin").length === 1);
  await page.click("#toggle"); // review off: Preview
  await f.waitForFunction(() => !document.documentElement.hasAttribute("data-b42-review"));
  await page.waitForTimeout(600); // (the frames of the last key typed end after half a second)
  assert.equal(await pins(), 0, "no pin in Preview");
  // The page scrolls and changes: nothing is drawn for pins nobody sees.
  const frames = await f.evaluate(async () => {
    let n = 0;
    const real = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb) => (n++, real(cb));
    window.scrollBy(0, 200);
    // (A text, not an element added: one came or went is a frame for variant groups, review on or off.)
    document.querySelector(".hero p").firstChild.data += " Changed.";
    await new Promise((r) => setTimeout(r, 600));
    window.requestAnimationFrame = real;
    return n;
  });
  assert.equal(frames, 0, `${frames} frames asked for in Preview`);
  assert.equal(await pins(), 0);
  await page.click("#toggle"); // back on: Annotate
  await f.waitForFunction(() => document.documentElement.hasAttribute("data-b42-review"));
  await f.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelector(".pin.done")?.textContent === "1");
  await page.close();
});

test("alt+Enter sends to the background lane; busy() covers the whole note", async () => {
  const { page, f } = await open(100);
  const busy = () => f.evaluate(() => window.__b42.busy());
  assert.equal(await busy(), false);
  await clickAt(page, f, "#cta");
  assert.equal(await busy(), true);
  await page.keyboard.type("fix the copy");
  await page.keyboard.press("Alt+Enter");
  await waitNotes(page, 1);
  assert.equal(await page.evaluate(() => window.__harness.notes[0].lane), "bg");
  await f.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelector(".pin.bg"));
  await f.waitForFunction(() => !window.__b42.busy());
  await clickAt(page, f, "#cta");
  await page.keyboard.type("plain");
  await page.keyboard.press("Enter");
  await waitNotes(page, 2);
  assert.equal(await page.evaluate(() => window.__harness.notes[1].lane), undefined);
  await page.close();
});

test("shift+click adds elements to one note", async () => {
  const { page, f } = await open();
  await clickAt(page, f, 'nav a[href="#features"]');
  await clickAt(page, f, 'nav a[href="#pricing"]', { shift: true });
  await clickAt(page, f, 'nav a[href="#docs"]', { shift: true });
  await page.keyboard.type("same style");
  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  const [n] = await notes(page);
  assert.equal(n.targets.length, 3);
  await page.close();
});

test("drag selects the elements inside an area", async () => {
  const { page, f } = await open();
  const bs = await Promise.all([1, 2, 3, 4, 5].map((i) => box(f, `.toolbar button:nth-child(${i})`)));
  const x0 = Math.min(...bs.map((b) => b.x)) - 4;
  const y0 = Math.min(...bs.map((b) => b.y)) - 4;
  const x1 = Math.max(...bs.map((b) => b.x + b.width)) + 4;
  const y1 = Math.max(...bs.map((b) => b.y + b.height)) + 4;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.type("all are expected to have the same style");
  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  const [n] = await notes(page);
  assert.equal(n.targets.length, 5);
  assert.equal(n.area, true);
  await page.close();
});

test("alt+drag line selects what it crosses; a closed loop selects what it encloses", async () => {
  const { page, f } = await open();
  // line across the three card headings
  const hs = await Promise.all([1, 2, 3].map((i) => box(f, `#cards article:nth-of-type(${i}) h3`)));
  const y = center(hs[0])[1];
  await page.keyboard.down("Alt");
  await page.mouse.move(hs[0].x + 2, y);
  await page.mouse.down();
  await page.mouse.move(hs[2].x + hs[2].width - 2, y, { steps: 20 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await page.keyboard.type("pl-8");
  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  let [n] = await notes(page);
  assert.equal(n.strokes, 1);
  assert.ok(n.targets.length >= 3, `expected ≥3 targets, got ${n.targets}`);

  // loop around the CTA
  const b = await box(f, "#cta");
  const [cx, cy] = center(b);
  const rx = b.width / 2 + 10;
  const ry = b.height / 2 + 10;
  await page.waitForTimeout(50);
  await page.keyboard.down("Alt");
  await page.mouse.move(cx + rx, cy);
  await page.mouse.down();
  for (let a = 0; a <= Math.PI * 2 + 0.01; a += Math.PI / 16) await page.mouse.move(cx + rx * Math.cos(a), cy + ry * Math.sin(a));
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await page.keyboard.type("hide this on mobile");
  await page.keyboard.press("Enter");
  await waitNotes(page, 2);
  n = (await notes(page))[1];
  assert.deepEqual(n.targets, ["#cta"]);
  await page.close();
});

test("shift held while drawing makes the line straight; let go, it goes on freehand", async () => {
  const { page, f } = await open();
  const hs = await Promise.all([1, 3].map((i) => box(f, `#cards article:nth-of-type(${i}) h3`)));
  const y = center(hs[0])[1];
  const x0 = hs[0].x + 2, x1 = hs[1].x + hs[1].width - 2;
  await page.keyboard.down("Alt");
  await page.keyboard.down("Shift");
  await page.mouse.move(x0, y);
  await page.mouse.down();
  // A wobbly path: with shift down only its end counts.
  for (let i = 1; i <= 20; i++) await page.mouse.move(x0 + ((x1 - x0) * i) / 20, y + (i % 2 ? 40 : -40));
  await page.mouse.move(x1, y);
  // While the button is down the line is drawn to the pointer, not left at its first few pixels.
  await f.waitForFunction((want) => {
    const live = document.querySelector("b42-review").shadowRoot.querySelector(".live path");
    return live && live.getBoundingClientRect().width >= want;
  }, x1 - x0 - 4);
  await page.keyboard.up("Shift");
  await page.mouse.move(x1, y + 30, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await page.keyboard.type("align these");
  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  const [stroke] = await page.evaluate(() => window.__harness.notes[0].strokes);
  // start, the straight line's end, then the freehand tail: nothing of the wobble between.
  assert.ok(Math.abs(stroke[1][1] - stroke[0][1]) <= 1, `straight: ${JSON.stringify(stroke.slice(0, 3))}`);
  assert.ok(stroke.slice(1).every(([, py]) => py >= stroke[0][1] - 1), "no wobble above the line");
  assert.ok(stroke.length > 2, "the freehand tail after shift was let go");
  // Two points far apart still select what the line crosses.
  assert.ok((await notes(page))[0].targets.length >= 3, `targets: ${(await notes(page))[0].targets}`);
  await page.close();
});

test("↑ moves the selection to the parent", async () => {
  const { page, f } = await open();
  await clickAt(page, f, "#cards article:nth-of-type(2) h3");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.type("more padding");
  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  const [n] = await notes(page);
  assert.match(n.targets[0], /article/);
  assert.doesNotMatch(n.targets[0], /h3/);
  await page.close();
});

test("the page sees nothing of the layer's own UI: no press on the card, no focus or pointer leaving for it", async () => {
  const { page, f } = await open();
  // What a dialog that closes at a press outside it, or a focus trap, listens for: on the
  // document, capturing, so only a stop at the window keeps it from them.
  await f.evaluate(() => {
    window.saw = [];
    const ours = (n) => n && n.nodeName === "B42-REVIEW";
    for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "pointermove", "mouseover", "focusin", "focus", "focusout", "blur", "mouseout", "pointerout", "mouseleave"])
      document.addEventListener(t, (e) => ours(e.target) && window.saw.push(t), true);
    // (Leaving for the layer only: the pointer or focus coming back from it is the page's to know.)
    for (const t of ["focusout", "blur", "mouseout", "pointerout", "mouseleave"])
      document.addEventListener(t, (e) => ours(e.relatedTarget) && window.saw.push(t + " for the layer"), true);
    document.querySelector("input[name=email]").focus();
  });
  await clickAt(page, f, "#cta"); // the card opens and takes focus from the page's field
  assert.equal(await cardOpen(f), true);
  const at = (sel) =>
    f.evaluate((sel) => {
      const frame = window.frameElement.getBoundingClientRect();
      const r = document.querySelector("b42-review").shadowRoot.querySelector(sel).getBoundingClientRect();
      return [frame.x + r.x + r.width / 2, frame.y + r.y + r.height / 2];
    }, sel);
  await page.mouse.move(...(await at(".card textarea")), { steps: 4 }); // the pointer leaves the page for the card
  await page.mouse.click(...(await at(".card textarea")));
  await page.keyboard.type("still open");
  await page.mouse.click(...(await at(".card .csend"))); // the layer's own listeners still get the click
  await waitNotes(page, 1);
  assert.equal((await notes(page))[0].text, "still open");
  assert.deepEqual(await f.evaluate(() => window.saw), []);
  await page.close();
});

test("Esc cancels, then exits review mode; clicks reach the page again", async () => {
  const { page, f } = await open();
  await clickAt(page, f, "#cta");
  await page.keyboard.press("Escape");
  assert.equal(await cardOpen(f), false);
  await page.waitForFunction(() => window.__harness.draft === null);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__harness.enabled === false);
  await clickAt(page, f, "#menu");
  assert.equal(await f.evaluate(() => window.pageClicks), 1);
  await page.close();
});

test("mod+U inside the page is Preview, and again goes back; mod+I from Preview turns review on in motion mode; mod+shift+P is the brush", async () => {
  const { page, f } = await open();
  await clickAt(page, f, "#cta"); // focus lands in the card
  await page.keyboard.press(`${MOD}+KeyU`);
  await page.waitForFunction(() => window.__harness.enabled === false);
  await page.keyboard.press(`${MOD}+KeyU`);
  await page.waitForFunction(() => window.__harness.enabled === true && window.__harness.mode === "notes");
  await page.keyboard.press(`${MOD}+KeyU`);
  await page.waitForFunction(() => window.__harness.enabled === false);
  await page.keyboard.press(`${MOD}+KeyI`);
  await page.waitForFunction(() => window.__harness.enabled === true && window.__harness.mode === "motion");
  await page.keyboard.press(`${MOD}+Shift+KeyP`);
  await page.waitForFunction(() => window.__harness.mode === "notes" && window.__harness.brush === true);
  await page.keyboard.press(`${MOD}+Shift+KeyP`);
  await page.waitForFunction(() => window.__harness.brush === false);
  await page.keyboard.press(`${MOD}+KeyO`);
  await page.waitForFunction(() => window.__harness.mode === "canvas");
  await page.keyboard.press(`${MOD}+KeyP`);
  await page.waitForFunction(() => window.__harness.mode === "notes");
  await page.close();
});

test("alt+A held hides the layer and lets hover through; the note, its focus and the mode stay; letting go of either key, or the window's focus, brings it back; a phone's home indicator stays", async () => {
  const { page, f } = await open();
  // The page as a phone's: what of the phone is over it is the phone, not the layer.
  await f.evaluate(() => window.__b42.receive({ type: "device", phone: { radius: 40, ring: 8, ringColour: "#dddddd", around: "#f5f5f5", home: { width: 134, height: 5, bottom: 8 } } }));
  await clickAt(page, f, "#cta"); // focus lands in the card
  await page.keyboard.type("bigger");
  const layer = () =>
    shadow(f, () => {
      const host = document.querySelector("b42-review");
      const ta = host.shadowRoot.querySelector("textarea");
      // (The layer's own elements go transparent, not its element: the phone's stay.)
      return { opacity: getComputedStyle(host.shadowRoot.querySelector(".card")).opacity, text: ta.value, focused: host.shadowRoot.activeElement === ta };
    });
  const phone = () =>
    shadow(f, () => {
      const d = document.querySelector("b42-review").shadowRoot.querySelector(".device");
      return !d.hidden && getComputedStyle(d).opacity === "1" && getComputedStyle(document.querySelector("b42-review")).opacity === "1" && [...d.children].every((c) => getComputedStyle(c).display === "block");
    });
  await f.evaluate(() => {
    window.peekHovers = 0;
    document.addEventListener("pointerover", () => window.peekHovers++);
  });

  await page.keyboard.down("Alt");
  await page.keyboard.down("KeyA");
  assert.deepEqual(await layer(), { opacity: "0", text: "bigger", focused: true });
  assert.equal(await phone(), true, "the home indicator and the corners stay");
  await page.keyboard.press("KeyX"); // typed out of sight: nowhere
  const [x, y] = center(await box(f, "#menu"));
  await page.mouse.move(x, y, { steps: 3 });
  assert.ok((await f.evaluate(() => window.peekHovers)) > 0, "the page saw the pointer");
  await page.mouse.click(x, y);
  assert.equal(await f.evaluate(() => window.pageClicks), 0);
  await page.keyboard.up("KeyA");
  await page.keyboard.up("Alt");
  assert.deepEqual(await layer(), { opacity: "1", text: "bigger", focused: true });
  assert.equal(await page.evaluate(() => window.__harness.enabled && window.__harness.mode), "notes");
  assert.equal(await cardOpen(f), true);

  // Alt let go first ends it too, and so does the window losing focus.
  await page.keyboard.down("Alt");
  await page.keyboard.down("KeyA");
  await page.keyboard.up("Alt");
  assert.equal((await layer()).opacity, "1");
  await page.keyboard.up("KeyA");
  await page.keyboard.down("Alt");
  await page.keyboard.down("KeyA");
  await f.evaluate(() => window.dispatchEvent(new Event("blur")));
  assert.equal((await layer()).opacity, "1");
  await page.keyboard.up("KeyA");
  await page.keyboard.up("Alt");

  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  assert.equal((await notes(page))[0].text, "bigger");
  await page.close();
});

test("alt+A held in edit mode, with the page focused: letting go brings the layer back", async () => {
  // Edit mode keeps every keyup of the page's from the page's own listeners: not from the peek's.
  const { page, f } = await open();
  await page.keyboard.press(`${MOD}+KeyO`);
  await page.waitForFunction(() => window.__harness.mode === "canvas");
  await clickAt(page, f, "#cta");
  const opacity = () => shadow(f, () => getComputedStyle(document.querySelector("b42-review").shadowRoot.querySelector(".boxes")).opacity);
  for (const last of ["KeyA", "Alt"]) {
    await page.keyboard.down("Alt");
    await page.keyboard.down("KeyA");
    assert.equal(await opacity(), "0");
    await page.keyboard.up(last);
    assert.equal(await opacity(), "1", `${last} let go first`);
    await page.keyboard.up(last === "Alt" ? "KeyA" : "Alt");
  }
  assert.equal(await page.evaluate(() => window.__harness.mode), "canvas");
  await page.close();
});

test("a draft survives a page reload", async () => {
  const { page, f } = await open();
  await clickAt(page, f, "#cta");
  await page.keyboard.type("draft text");
  await page.waitForFunction(() => window.__harness.draft?.text === "draft text");
  await page.click("#reload");
  await page.waitForTimeout(100);
  const f2 = await pageFrame(page);
  await f2.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelector("textarea").value === "draft text");
  assert.equal(await cardOpen(f2), true);
  await f2.locator("b42-review .card textarea").click();
  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  const [n] = await notes(page);
  assert.deepEqual(n.targets, ["#cta"]);
  assert.equal(n.text, "draft text");
  await page.close();
});

test("pins re-attach after a re-render and after a reload", async () => {
  const { page, f } = await open(50);
  await clickAt(page, f, "#cards article:nth-of-type(3) h3");
  await page.keyboard.type("copy v1 -> copy v2");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__harness.notes[0]?.status === "done");
  const pinCount = (fr) => fr.evaluate(() => document.querySelector("b42-review").shadowRoot.querySelectorAll(".pin").length);
  await page.click("#rerender");
  await page.waitForTimeout(100);
  assert.equal(await pinCount(f), 1);
  assert.deepEqual(await page.evaluate(() => window.__harness.unplaced), []);
  await page.click("#reload");
  await page.waitForTimeout(100);
  const f2 = await pageFrame(page);
  await f2.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelectorAll(".pin.done").length === 1);
  await page.close();
});

// Make the harness hold back "captured" so a test can look at the capture moment.
const holdCapture = (page) =>
  page.evaluate(() => {
    const fw = document.getElementById("page").contentWindow;
    const real = fw.__b42.receive;
    window.__release = () => real(window.__held);
    fw.__b42.receive = (m) => (m.type === "captured" ? (window.__held = m) : real(m));
  });
const capState = (f) =>
  f.evaluate(() => {
    const r = document.querySelector("b42-review").shadowRoot;
    return { card: !r.querySelector(".card").hidden, sel: r.querySelectorAll(".box.sel").length, what: r.querySelector(".what").textContent };
  });

test("a click during the capture is held until the screenshot is taken", async () => {
  const { page, f } = await open(5000);
  await holdCapture(page);
  await clickAt(page, f, "#cta");
  await page.keyboard.type("one");
  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  await clickAt(page, f, "#menu"); // fast next click, before "captured"
  let s = await capState(f);
  assert.deepEqual([s.card, s.sel], [false, 1]); // still the first note's outline only
  await page.evaluate(() => window.__release());
  await f.waitForFunction(() => !document.querySelector("b42-review").shadowRoot.querySelector(".card").hidden);
  s = await capState(f);
  assert.deepEqual([s.card, s.sel, s.what], [true, 1, "Button · Menu"]);
  await page.close();
});

test("pins re-find their element by text when the selector now points elsewhere", async () => {
  const { page, f } = await open(50);
  await clickAt(page, f, "#cards article:nth-of-type(3) h3"); // "Review"
  await page.keyboard.type("copy");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.__harness.notes[0]?.status === "done");
  // Reorder the cards, as an agent edit might: nth-of-type(3) is now "Annotate".
  await f.evaluate(() => {
    const c = document.getElementById("cards");
    c.replaceChildren(...[...c.children].reverse().map((n) => n.cloneNode(true)));
  });
  await page.waitForTimeout(150);
  const pin = await f.evaluate(() => {
    const p = document.querySelector("b42-review").shadowRoot.querySelector(".pin").getBoundingClientRect();
    const h = [...document.querySelectorAll("#cards h3")].find((x) => x.textContent === "Review").getBoundingClientRect();
    // The pin's centre sits just outside the heading's top-left corner (see pinPoint).
    return { dx: Math.abs(p.left + p.width / 2 - h.left), dy: Math.abs(p.top + p.height / 2 - h.top) };
  });
  assert.ok(pin.dx < 16 && pin.dy < 16, `pin is ${pin.dx},${pin.dy} px from the "Review" heading`);
  // Remove that card entirely (selector and text both miss now): the pin stays at its old spot,
  // dimmed, and is reported unplaced. (If only the text changed, the selector still wins: that's
  // what a "copy v1 -> v2" note does to its own element.)
  await f.evaluate(() => [...document.querySelectorAll("#cards h3")].find((x) => x.textContent === "Review").closest("article").remove());
  await page.waitForFunction(() => window.__harness.unplaced.length === 1);
  assert.equal(await f.evaluate(() => document.querySelector("b42-review").shadowRoot.querySelectorAll(".pin.approx").length), 1);
  await page.close();
});

test("screenshot moment: card and pins hidden, outline kept", async () => {
  const { page, f } = await open(5000);
  await clickAt(page, f, "#cta");
  await page.keyboard.type("first");
  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  // Second note: freeze the host's "captured" reply to inspect the capture state.
  await page.evaluate(() => {
    const fw = document.getElementById("page").contentWindow;
    const real = fw.__b42.receive;
    fw.__b42.receive = (m) => (m.type === "captured" ? (window.__held = m) : real(m));
  });
  await clickAt(page, f, "#menu");
  await page.keyboard.type("second");
  await page.keyboard.press("Enter");
  await waitNotes(page, 2);
  const state = await f.evaluate(() => {
    const r = document.querySelector("b42-review").shadowRoot;
    return { card: !r.querySelector(".card").hidden, pins: r.querySelectorAll(".pin").length, sel: r.querySelectorAll(".box.sel").length };
  });
  assert.deepEqual(state, { card: false, pins: 0, sel: 1 });
  await page.close();
});

const root = (f, fn, arg) => f.evaluate(`(${fn})(document.querySelector("b42-review").shadowRoot, ${JSON.stringify(arg ?? null)})`);
const frames = (f, n = 2) => f.evaluate((k) => new Promise((done) => {
  const step = () => (k-- > 0 ? requestAnimationFrame(step) : done());
  step();
}), n);
const altDrag = async (page, x0, y0, x1, y1, steps = 30) => {
  await page.keyboard.down("Alt");
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps });
  await page.mouse.up();
  await page.keyboard.up("Alt");
};

test("a note the host refuses does not look sent: the card comes back with its words and says why", async () => {
  const { page, f } = await open();
  await page.evaluate(() => (window.__harness.refuse = "there is nothing in it the app can send"));
  await clickAt(page, f, "#cta");
  await page.keyboard.type("make it bigger");
  await page.keyboard.press("Enter");
  await f.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelector(".hint.warn"));
  const s = await root(f, (r) => ({
    card: !r.querySelector(".card").hidden, text: r.querySelector("textarea").value, hint: r.querySelector(".hint").textContent,
    sent: !r.querySelector(".sent").hidden, sel: r.querySelectorAll(".box.sel").length, busy: window.__b42.busy(), typing: r.activeElement === r.querySelector("textarea"),
  }));
  assert.deepEqual(s, { card: true, text: "make it bigger", hint: "Not sent: there is nothing in it the app can send", sent: false, sel: 1, busy: true, typing: true });
  assert.equal(await page.evaluate(() => window.__harness.notes.length), 0);
  await page.waitForFunction(() => window.__harness.draft?.text === "make it bigger");
  // The old two-second timer must not call it sent after all.
  await page.waitForTimeout(2200);
  assert.deepEqual(await root(f, (r) => [!r.querySelector(".card").hidden, r.querySelector("textarea").value, r.querySelector(".sent").hidden]), [true, "make it bigger", true]);
  // Typing takes the reason away; the same note goes once the host takes it.
  await page.evaluate(() => (window.__harness.refuse = ""));
  await page.keyboard.type("!");
  assert.equal(await root(f, (r) => r.querySelector(".hint").className), "hint");
  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  assert.equal((await notes(page))[0].text, "make it bigger!");
  await f.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelector(".card").hidden);
  await page.close();
});

test("a note being made costs nothing while nothing moves: no stroke is written again, nothing in the layer changes", async () => {
  const { page, f } = await open();
  const count = async (n) => {
    await f.evaluate(() => {
      const w = (window.__w = { d: 0, records: 0, obs: null });
      const real = (window.__realSet ||= Element.prototype.setAttribute);
      Element.prototype.setAttribute = function (k, v) {
        if (k === "d") w.d++;
        return real.call(this, k, v);
      };
      w.obs = new MutationObserver((list) => (w.records += list.length));
      w.obs.observe(document.querySelector("b42-review").shadowRoot, { subtree: true, childList: true, attributes: true, characterData: true });
    });
    await frames(f, n);
    return f.evaluate(() => {
      const w = window.__w;
      w.records += w.obs.takeRecords().length;
      w.obs.disconnect();
      Element.prototype.setAttribute = window.__realSet;
      return { d: w.d, records: w.records };
    });
  };
  // (the drawn strokes, then the one being drawn)
  const ds = () => root(f, (r) => [...r.querySelectorAll(".strokes path, .live path")].map((p) => p.getAttribute("d").length));
  // A selection with its card open, and no pins.
  await clickAt(page, f, "#cta");
  await frames(f, 40); // past the half second in which the pointer still counts as moving
  assert.deepEqual(await count(20), { d: 0, records: 0 });
  // Three strokes, each above the last (the card opens under them): drawn once each.
  await page.keyboard.press("Escape");
  for (let i = 0; i < 3; i++) await altDrag(page, 300 + i * 20, 420 - i * 40, 700, 440 - i * 40);
  await frames(f, 40);
  const three = await ds();
  assert.equal(three.length, 3);
  assert.deepEqual(await count(20), { d: 0, records: 0 });
  // The stroke being drawn grows on screen as it is drawn.
  await page.keyboard.down("Alt");
  await page.mouse.move(300, 300);
  await page.mouse.down();
  await page.mouse.move(400, 290, { steps: 10 });
  await frames(f, 2);
  const short = (await ds())[3];
  await page.mouse.move(700, 280, { steps: 20 });
  await frames(f, 2);
  const long = (await ds())[3];
  await page.mouse.up();
  await page.keyboard.up("Alt");
  assert.ok(short > 0 && long > short, `the fourth path grew: ${short} → ${long}`);
  // Undo drops the last one; a new one drawn into its path element is that new one.
  await page.keyboard.press(`${MOD}+z`);
  await frames(f, 2);
  assert.deepEqual(await ds(), three);
  await altDrag(page, 320, 260, 420, 250, 8);
  await frames(f, 2);
  const four = await ds();
  assert.deepEqual(four.slice(0, 3), three);
  assert.ok(four[3] > 0 && four[3] < long, "the redrawn fourth stroke is the short new one, not the undone one");
  // The card still sits under the strokes after a scroll (their boxes are kept in page coordinates).
  const before = await root(f, (r) => r.querySelector(".card").getBoundingClientRect().top);
  await f.evaluate(() => { document.body.style.minHeight = "3000px"; window.scrollTo(0, 120); });
  await frames(f, 3);
  assert.equal(Math.round(before - (await root(f, (r) => r.querySelector(".card").getBoundingClientRect().top))), 120);
  // Scrolling moves the ink as one layer: nothing inside it is written, and it stays on the page.
  const inkAt = () => root(f, (r) => r.querySelector(".strokes path").getBoundingClientRect().top);
  const top = await inkAt();
  await f.evaluate(() => {
    const svg = document.querySelector("b42-review").shadowRoot.querySelector(".ink");
    window.__ink = 0;
    // What is written inside the picture; its own transform is the one thing that may change.
    window.__inkObs = new MutationObserver((list) => (window.__ink += list.filter((m) => m.target !== svg).length));
    window.__inkObs.observe(svg, { subtree: true, childList: true, attributes: true });
  });
  for (let y = 140; y <= 300; y += 40) {
    await f.evaluate((to) => window.scrollTo(0, to), y);
    await frames(f, 2);
  }
  const ink = await f.evaluate(() => {
    const svg = document.querySelector("b42-review").shadowRoot.querySelector(".ink");
    window.__inkObs.disconnect();
    return { inside: window.__ink, layer: getComputedStyle(svg).willChange, at: svg.style.transform };
  });
  assert.deepEqual(ink, { inside: 0, layer: "transform", at: "translate(0px, -300px)" });
  assert.equal(Math.round(top - (await inkAt())), 180);
  await page.close();
});

test("a pin whose element is gone is looked for less and less often on a page that keeps changing", async () => {
  const { page, f } = await open();
  await f.evaluate(() => {
    window.__searches = 0;
    const real = Element.prototype.querySelectorAll;
    Element.prototype.querySelectorAll = function (s) {
      if (this === document.body) window.__searches++;
      return real.call(this, s);
    };
    // A page that never rests: one text node changes every frame.
    const t = document.querySelector(".hero p").firstChild;
    let i = 0;
    (function tick() {
      t.data = `Acme helps small teams review UI changes before they land. ${++i}`;
      requestAnimationFrame(tick);
    })();
    window.__b42.receive({ type: "pins", pins: [{ id: "gone", n: 1, status: "queued", selector: "#no-such-element", tag: "p", text: "No such words anywhere", at: [100, 100] }] });
  });
  await page.waitForFunction(() => window.__harness.unplaced.length === 1);
  await page.waitForTimeout(1000);
  const first = await f.evaluate(() => window.__searches);
  assert.ok(first >= 2 && first <= 12, `${first} searches in the first second (without the back-off: one per redraw, about 30)`);
  await page.waitForTimeout(2000);
  const later = (await f.evaluate(() => window.__searches)) - first;
  assert.ok(later >= 1 && later <= 4, `${later} searches in the next two seconds`);
  // It is still found the moment it appears.
  await f.evaluate(() => {
    const p = document.createElement("p");
    p.textContent = "No such words anywhere";
    document.querySelector(".hero").append(p);
  });
  await page.waitForFunction(() => window.__harness.unplaced.length === 0, null, { timeout: 1500 });
  await page.close();
});

test("the host's own picture: \"frame\" takes the layer out and scrolls the page, gives both back, and always answers; \"show\" brings a pin into view", async () => {
  const { page, f } = await open();
  await f.evaluate(() => {
    // A page long enough to scroll, with something far down it.
    const far = document.createElement("p");
    far.id = "far";
    far.textContent = "Far down the page";
    far.style.marginTop = "3000px";
    far.style.marginBottom = "2000px";
    document.body.append(far);
    const real = window.__review;
    window.__framed = [];
    window.__review = (s) => {
      const m = JSON.parse(s);
      if (m.type === "frame-shown") window.__framed.push(m);
      real(s);
    };
    window.scrollTo(0, 40);
  });
  const state = () => f.evaluate(() => ({ y: Math.round(window.scrollY), layer: getComputedStyle(document.querySelector("b42-review")).visibility }));
  const ask = async (msg) => {
    const n = await f.evaluate((m) => (window.__b42.receive(m), window.__framed.length), msg);
    await f.waitForFunction((k) => window.__framed.length > k, n);
    return f.evaluate(() => window.__framed.at(-1));
  };
  // Asked for nothing: the answer alone, with the window as it is.
  const plain = await ask({ type: "frame", id: "f1" });
  assert.equal(plain.id, "f1");
  assert.deepEqual([plain.viewport.w, plain.viewport.scrollY], [await f.evaluate(() => window.innerWidth), 40]);
  assert.deepEqual(await state(), { y: 40, layer: "visible" });
  // Held: no layer, the page where the host wants it.
  const held = await ask({ type: "frame", id: "f2", hold: true, scroll: [0, 500] });
  assert.equal(held.viewport.scrollY, 500);
  assert.deepEqual(await state(), { y: 500, layer: "hidden" });
  // Given back: both as they were.
  await ask({ type: "frame", id: "f3", hold: false });
  assert.deepEqual(await state(), { y: 40, layer: "visible" });
  // A host that never gives it back: the layer does by itself.
  await ask({ type: "frame", id: "f4", hold: true, scroll: [0, 300] });
  assert.deepEqual(await state(), { y: 300, layer: "hidden" });
  await f.waitForFunction(() => getComputedStyle(document.querySelector("b42-review")).visibility === "visible" && Math.round(window.scrollY) === 40, null, { timeout: 7000 });

  // A pin's element is where "show" goes, a third of the window down; a pin with no place moves nothing.
  await f.evaluate(() => window.__b42.receive({ type: "pins", pins: [{ id: "p-far", n: 1, status: "done", selector: "#far", at: [0, 100] }, { id: "p-none", n: 2, status: "done" }] }));
  await f.evaluate(() => window.__b42.receive({ type: "show", id: "p-none" }));
  await f.evaluate(() => window.__b42.receive({ type: "show", id: "p-unknown" }));
  await frames(f, 4);
  assert.equal((await state()).y, 40);
  await f.evaluate(() => window.__b42.receive({ type: "show", id: "p-far" }));
  const want = await f.evaluate(() => Math.round(document.querySelector("#far").getBoundingClientRect().top + window.scrollY - window.innerHeight / 3));
  await f.waitForFunction((y) => Math.abs(window.scrollY - y) <= 1, want, { timeout: 5000 });
  await page.close();
});

test("an area selects what is inside it on a page of more than 10,000 elements", async () => {
  const { page, f } = await open();
  await f.evaluate(() => {
    const d = document.createElement("div");
    d.hidden = true;
    d.innerHTML = "<i></i>".repeat(10500);
    document.body.prepend(d);
  });
  const bs = await Promise.all([1, 2, 3, 4, 5].map((i) => box(f, `.toolbar button:nth-child(${i})`)));
  const x0 = Math.min(...bs.map((b) => b.x)) - 4, y0 = Math.min(...bs.map((b) => b.y)) - 4;
  const x1 = Math.max(...bs.map((b) => b.x + b.width)) + 4, y1 = Math.max(...bs.map((b) => b.y + b.height)) + 4;
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.type("same style");
  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  assert.equal((await notes(page))[0].targets.length, 5);
  await page.close();
});

test("takes open: their number keys work with the keyboard in the page (1..N, 0; Esc in Preview), not in a field of the page's or the layer's", async () => {
  const { page, f } = await open();
  await f.evaluate(() => {
    const was = window.__review;
    window.__takes = [];
    window.__review = (s) => {
      const m = JSON.parse(s);
      if (m.type === "take") window.__takes.push(m.n);
      else was(s);
    };
  });
  const takes = () => f.evaluate(() => window.__takes);
  const tell = (count, shown) => f.evaluate((m) => window.__b42.receive(m), { type: "takes", count, shown });
  // Preview, the keyboard in the page
  await clickAt(page, f, "#cta");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__harness.draft === null);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.__harness.enabled === false);
  await clickAt(page, f, "#menu");
  const keys = await f.evaluate(() => window.pageKeys);
  await page.keyboard.press("2"); // (no takes: the page's key)
  assert.deepEqual(await takes(), []);
  assert.equal(await f.evaluate(() => window.pageKeys), keys + 1);
  await tell(3, 0);
  await page.keyboard.press("2");
  await page.keyboard.press("7"); // (no take 7: the page's)
  assert.deepEqual(await takes(), [2]);
  assert.equal(await f.evaluate(() => window.pageKeys), keys + 2, "the take's key does not reach the page");
  await tell(3, 2);
  await page.keyboard.press("Escape");
  assert.deepEqual(await takes(), [2, 0]);
  // in the page's field: typed there
  await clickAt(page, f, 'input[name="email"]');
  await page.keyboard.press("1");
  assert.equal(await f.evaluate(() => document.querySelector('input[name="email"]').value), "1");
  assert.deepEqual(await takes(), [2, 0]);
  // Annotate: in the note's field, typed there; outside it, the take; Esc is the mode's
  await page.keyboard.press(`${MOD}+KeyU`);
  await page.waitForFunction(() => window.__harness.enabled === true);
  await clickAt(page, f, "#cta");
  assert.equal(await cardOpen(f), true);
  await page.keyboard.press("3");
  assert.deepEqual(await takes(), [2, 0]);
  await page.keyboard.press("Escape"); // (the card goes)
  await page.waitForFunction(() => window.__harness.draft === null);
  await page.keyboard.press("1");
  assert.deepEqual(await takes(), [2, 0, 1]);
  await tell(0, 0);
  await page.keyboard.press("1");
  assert.deepEqual(await takes(), [2, 0, 1]);
  await page.close();
});

test("a note sent back by the host whose element has gone says why it cannot go, and an element clicked takes it", async () => {
  const { page, f } = await open();
  await clickAt(page, f, "#cta");
  await page.keyboard.type("make it pop");
  await page.waitForFunction(() => window.__harness.draft?.text === "make it pop");
  // (what it is about goes before the page comes back: the agent's edit, or another route)
  await page.addInitScript(() => document.addEventListener("DOMContentLoaded", () => document.querySelector("#cta")?.remove()));
  await page.click("#reload");
  await page.waitForTimeout(100);
  const f2 = await pageFrame(page);
  const hint = () => f2.evaluate(() => {
    const h = document.querySelector("b42-review").shadowRoot.querySelector(".hint");
    return [h.hidden, h.textContent];
  });
  await f2.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelector("textarea").value === "make it pop");
  assert.equal(await f2.evaluate(() => !!document.querySelector("#cta")), false);
  assert.equal(await cardOpen(f2), true, "the words are kept, and with them the card");
  assert.deepEqual(await hint(), [true, ""]);
  // Enter sends nothing, and the card says why
  await f2.locator("b42-review .card textarea").click();
  await page.keyboard.press("Enter");
  await f2.waitForFunction(() => !document.querySelector("b42-review").shadowRoot.querySelector(".hint").hidden);
  assert.deepEqual(await hint(), [false, "No element is selected for it: click one"]);
  assert.equal(await page.evaluate(() => window.__harness.notes.length), 0);
  // an element clicked is what the note is about: the reason goes, and Enter sends it
  await clickAt(page, f2, ".hero h1");
  assert.deepEqual(await hint(), [true, ""]);
  await page.keyboard.press("Enter");
  await waitNotes(page, 1);
  const [n] = await notes(page);
  assert.equal(n.text, "make it pop");
  assert.match(n.targets[0], /h1/);
  await page.close();
});

test("the card's / button shows commands on hover or click, picks without losing focus, and closes cleanly", async () => {
  const { page, f } = await open();
  await clickAt(page, f, "#cta");
  assert.equal(await cardOpen(f), true);
  const state = () => f.evaluate(() => {
    const r = document.querySelector("b42-review").shadowRoot;
    const thelp = r.querySelector(".thelp");
    const tpop = r.querySelector(".tpop");
    return {
      hidden: thelp.hidden,
      open: thelp.classList.contains("open"),
      display: getComputedStyle(tpop).display,
      names: [...tpop.querySelectorAll(".opt-name")].map((x) => x.textContent),
      active: [...tpop.querySelectorAll(".opt.on .opt-name")].map((x) => x.textContent),
      chip: r.querySelector(".chip").hidden ? null : r.querySelector(".chip").textContent,
      text: r.querySelector("textarea").value,
      focused: r.activeElement === r.querySelector("textarea"),
    };
  });
  const rectOf = (sel) => f.evaluate((s) => {
    const r = document.querySelector("b42-review").shadowRoot.querySelector(s).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, sel);
  const frameBox = await page.locator("#page").boundingBox();
  const move = async (sel) => {
    const p = await rectOf(sel);
    await page.mouse.move(frameBox.x + p.x, frameBox.y + p.y);
  };
  const clickShadow = async (sel) => {
    const p = await rectOf(sel);
    await page.mouse.click(frameBox.x + p.x, frameBox.y + p.y);
  };

  assert.equal((await state()).hidden, true, "hidden when the host sent no templates");
  await f.evaluate(() => window.__b42.receive({
    type: "state",
    enabled: true,
    pins: [],
    templates: [
      { name: "variants", hint: "5 options, from tame to wild" },
      { name: "knobs", hint: "do it, with knobs to tune it" },
      { name: "keep", hint: "keep the one shown" },
      { name: "bake", hint: "write the knob values" },
      { name: "polish", hint: "Refine the visual details" },
    ],
  }));
  assert.equal((await state()).hidden, false);
  assert.deepEqual((await state()).names, ["/variants", "/knobs", "/polish"], "internal templates stay out");
  assert.equal((await state()).display, "none");

  await page.keyboard.type("make it bolder");
  // Hover "/" → opens popover; move into popover and click /variants → keeps words & caret, closes popover
  await move(".tbtn");
  await f.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelector(".thelp").classList.contains("open"));
  assert.equal((await state()).display, "block");
  await clickShadow('.tpop .opt[data-name="variants"]');
  let s = await state();
  assert.equal(s.open, false);
  assert.equal(s.display, "none");
  assert.equal(s.chip, "/variants");
  assert.equal(s.text, "make it bolder");
  assert.equal(s.focused, true, "picking a command keeps the caret in the textarea");
  assert.deepEqual(s.active, ["/variants"]);

  // Hovering away closes after the leave grace
  await move(".tbtn");
  await f.waitForFunction(() => document.querySelector("b42-review").shadowRoot.querySelector(".thelp").classList.contains("open"));
  await page.mouse.move(frameBox.x + 10, frameBox.y + 10);
  await f.waitForFunction(() => !document.querySelector("b42-review").shadowRoot.querySelector(".thelp").classList.contains("open"));

  // Clicking "/" pins it open; first Escape closes only the popover and keeps the note
  await clickShadow(".tbtn");
  await page.mouse.move(frameBox.x + 10, frameBox.y + 10);
  await page.waitForTimeout(220);
  assert.equal((await state()).open, true, "clicking / pins the popover open");
  await page.keyboard.press("Escape");
  assert.equal((await state()).open, false);
  assert.equal(await cardOpen(f), true, "first Escape closes only the popover");
  assert.equal((await state()).text, "make it bolder");

  // Hovering "?" closes an open "/" popover so the two never overlap
  await clickShadow(".tbtn");
  assert.equal((await state()).open, true);
  await move(".kq");
  assert.equal((await state()).open, false, "hovering ? closes the / popover");
  assert.equal(await f.evaluate(() => window.pageClicks), 0, "the page never saw clicks on /");
  await page.close();
});
