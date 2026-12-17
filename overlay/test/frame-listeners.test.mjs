// What the layer puts on a frame's window, counted by the browser itself (CDP's
// DOMDebugger.getEventListeners) and not by the layer's idea of what it added.
//
// A frame's window outlives its documents: the frame's next document is put on the same
// WindowProxy, and the listeners the document before it added may still be there (they are kept
// across the initial about:blank document going away) or may have gone with it (a navigation
// clears them). So the rule is one set either way: a frame that is beside the layer at mount
// hears the pointers once, and so does the frame's next document, which must add its own set even
// though the window is one the layer has mounted before.
//
// The page is served by the harness server and the layer's own script is in its head, so the layer
// mounts while the frame still shows its first document: exactly the case that left two sets.
// Same set-up as overlay.test.mjs: a system Chromium, headless. Run: bun run test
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

// One mount of a frame's document, on the frame's window. keyup is twice: the layer's own
// (onKeyUp), then the canvas's typing guard. (A listener that is the same function with the same
// capture is one listener to the browser however often it is added, so those counts say little;
// the ones a mount makes are fresh functions, and those are what a second mount used to double.)
const ONE_SET = {
  pointerdown: 1, pointermove: 1, pointerup: 1, pointercancel: 1, contextmenu: 1,
  mousedown: 1, mouseup: 1, click: 1, dblclick: 1, auxclick: 1, dragstart: 1, selectstart: 1, touchstart: 1,
  keydown: 1, keyup: 2, keypress: 1, beforeinput: 1, input: 1, paste: 1, cut: 1, copy: 1,
  compositionstart: 1, compositionupdate: 1, compositionend: 1,
  scroll: 1, resize: 1,
};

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

// The frame's own document, whose text says which one it is.
const inner = (text) => `<!doctype html><html><body><button id="go">${text}</button></body></html>`;

// The layer in the head, before the frame is parsed, and the frame with its own srcdoc.
const PAGE = `<!doctype html><html><head><script src="/overlay.js"></script></head>
  <body><iframe id="inner" srcdoc='${inner("first")}'></iframe></body></html>`;

/** The frame's window, as the browser keeps it: the frame's main-world execution context (a new
 *  one after a navigation, in the same frame), and the listeners registered on the window. */
async function counter(page) {
  const cdp = await page.context().newCDPSession(page);
  const contexts = new Map(); // frameId → that frame's main-world context
  cdp.on("Runtime.executionContextCreated", ({ context }) => {
    if (context.auxData?.isDefault) contexts.set(context.auxData.frameId, context.id);
  });
  cdp.on("Runtime.executionContextDestroyed", ({ executionContextId }) => {
    for (const [frame, id] of contexts) if (id === executionContextId) contexts.delete(frame);
  });
  cdp.on("Runtime.executionContextsCleared", () => contexts.clear());
  await cdp.send("Runtime.enable");
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const frame = frameTree.childFrames?.[0]?.frame.id;
  assert.ok(frame, "the page has a frame in it");

  /** The types on the frame's window and how many of each. */
  async function counts() {
    for (let tries = 0; tries < 40; tries++) {
      const contextId = contexts.get(frame);
      if (contextId !== undefined) {
        try {
          const { result } = await cdp.send("Runtime.evaluate", { expression: "window", contextId });
          const { listeners } = await cdp.send("DOMDebugger.getEventListeners", { objectId: result.objectId });
          const seen = {};
          for (const l of listeners) seen[l.type] = (seen[l.type] ?? 0) + 1;
          return seen;
        } catch {
          // (that context went away under us: a navigation, and the next try finds its successor)
        }
      }
      await page.waitForTimeout(50);
    }
    throw new Error("the frame's window could not be reached");
  }

  /** The counts once the frame's set has arrived and stopped growing: a document is mounted a
   *  frame or two after its load, and a second set would come with it. */
  async function settled() {
    let last = null, same = 0;
    for (let tries = 0; tries < 60; tries++) {
      const now = await counts();
      same = JSON.stringify(now) === JSON.stringify(last) ? same + 1 : 0;
      last = now;
      if (Object.keys(now).length && same >= 4) return now;
      await page.waitForTimeout(50);
    }
    throw new Error(`the frame's window never settled: ${JSON.stringify(last)}`);
  }

  return { settled };
}

// Where the frame navigates to in the last test: a page of the same origin, with its own document
// and no script of its own, so the only listeners on it are the layer's.
const NEXT = "/frame-listeners-next.html";

async function open() {
  const page = await browser.newPage();
  await page.route("**/frame-listeners.html", (route) => route.fulfill({ contentType: "text/html", body: PAGE }));
  await page.route(`**${NEXT}`, (route) => route.fulfill({ contentType: "text/html", body: inner("next") }));
  await page.goto(`${base}/frame-listeners.html`);
  return { page, ...(await counter(page)) };
}

test("a frame beside the layer at mount hears the pointers once", async () => {
  const { page, settled } = await open();
  try {
    assert.deepEqual(await settled(), ONE_SET);
  } finally {
    await page.close();
  }
});

test("the frame's next document hears them once too, and not none", async () => {
  const { page, settled } = await open();
  try {
    assert.deepEqual(await settled(), ONE_SET);
    for (const text of ["second", "third"]) {
      await page.evaluate((doc) => (document.getElementById("inner").srcdoc = doc), inner(text));
      // (the frame is on its initial document until this one has been parsed: wait for the text)
      await page.waitForFunction((want) => document.getElementById("inner").contentDocument?.querySelector("#go")?.textContent === want, text);
      assert.deepEqual(await settled(), ONE_SET, `after the frame's ${text} document`);
    }
  } finally {
    await page.close();
  }
});

test("a frame navigated to a page of its own hears them once", async () => {
  const { page, settled } = await open();
  try {
    assert.deepEqual(await settled(), ONE_SET);
    // (srcdoc is what the frame shows while it has one, so it goes before the src can be followed)
    await page.evaluate((next) => {
      const frame = document.getElementById("inner");
      frame.removeAttribute("srcdoc");
      frame.src = next;
    }, NEXT);
    await page.waitForFunction((next) => document.getElementById("inner").contentDocument?.location.pathname === next, NEXT);
    assert.deepEqual(await settled(), ONE_SET);
  } finally {
    await page.close();
  }
});
