// Unit tests for src/canvas/sources.js: a path out of what a bundler says, a place out of what a
// framework says, and the line a rule is on in a stylesheet's text. (What matches an element is
// the browser's to say: canvas-sources.test.mjs.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileFromId, fileFromUrl, parseAt, ruleAt, ruleStarts, splitTop } from "../src/canvas/sources.js";

globalThis.location = /** @type {any} */ ({ href: "http://127.0.0.1:4173/harness/canvas.html", origin: "http://127.0.0.1:4173" });

test("a URL of this origin is a path under the project; another origin's is no file of ours", () => {
  assert.equal(fileFromUrl("http://127.0.0.1:4173/src/app.css"), "src/app.css");
  assert.equal(fileFromUrl("/src/app.css"), "src/app.css"); // (resolved against the page)
  assert.equal(fileFromUrl("http://127.0.0.1:4173/src/app.css?t=1731000000000"), "src/app.css");
  assert.equal(fileFromUrl("http://127.0.0.1:4173/my%20styles/app.css"), "my styles/app.css");
  assert.equal(fileFromUrl("https://cdn.example.com/app.css"), "");
  assert.equal(fileFromUrl("data:text/css,a{}"), "");
  assert.equal(fileFromUrl("/@fs/home/me/app.css"), "/home/me/app.css");
  assert.equal(fileFromUrl("cards.css"), "harness/cards.css"); // (a relative href, against the page)
});

test("what a bundler wrote on a <style>: the query goes, /@fs/ is the path it stands for", () => {
  assert.equal(fileFromId("/home/k/app/src/cards.css"), "/home/k/app/src/cards.css");
  assert.equal(fileFromId("/home/k/app/src/cards.css?t=12&used"), "/home/k/app/src/cards.css");
  assert.equal(fileFromId("/@fs/home/k/other/lib.css"), "/home/k/other/lib.css");
  assert.equal(fileFromId(""), "");
  assert.equal(fileFromId("a\nb.css"), ""); // nothing with a line break in it is a file
  assert.equal(fileFromId("x".repeat(400)), "");
});

test("a framework's source is a file, a line and a column", () => {
  assert.deepEqual(parseAt("src/Hero.tsx:42:7"), { label: "", file: "src/Hero.tsx", line: 42, column: 7 });
  assert.deepEqual(parseAt("src/Hero.tsx:42"), { label: "", file: "src/Hero.tsx", line: 42 });
  assert.deepEqual(parseAt("/abs/App.vue"), { label: "", file: "/abs/App.vue" });
  // A Windows drive letter is part of the path, not the line.
  assert.deepEqual(parseAt("C:\\app\\src\\Hero.tsx:12:3"), { label: "", file: "C:\\app\\src\\Hero.tsx", line: 12, column: 3 });
  assert.equal(parseAt("webpack://app/./src/Hero.tsx:2").file, "src/Hero.tsx");
  assert.equal(parseAt("file:///home/me/App.vue:3").file, "/home/me/App.vue");
  assert.equal(parseAt(""), null);
  assert.equal(parseAt(":42"), null);
  assert.equal(parseAt(undefined), null);
});

const TEXT = `/* a comment
   over two lines */
.card { border-style: solid; }

@media (min-width: 100px) {
  .card h3 { font-style: italic; }
}
#plans article.card {
  color: red;
  p { text-transform: none; }
}
`;

test("the top-level rules of a stylesheet's text, as offsets", () => {
  const starts = ruleStarts(TEXT);
  assert.equal(starts.length, 3, `three rules, not ${starts.length}`);
  assert.deepEqual(starts.map((at) => TEXT.slice(at, at + 6)), [".card ", "@media", "#plans"]);
  // A comment, a string with a brace in it, and @import (a rule that ends in a semicolon).
  assert.deepEqual(ruleStarts('@import "a.css";\n/* } */\na::after { content: "}"; }').map((at) => at), [0, 25]);
  assert.deepEqual(ruleStarts(""), []);
  assert.deepEqual(ruleStarts("   \n\n  "), []);
});

// Caught 2026-12-16: a nested rule was looked for by the wrong selector, and its line was wrong.
test("a rule's line in a <style>: the block it is the n-th of, a nested one by its own selector", () => {
  const node = {}; // (what is counted through is kept per node: any object will do here)
  assert.deepEqual(ruleAt(node, TEXT, 0, ""), { line: 3, column: 1 });
  assert.deepEqual(ruleAt(node, TEXT, 1, ""), { line: 5, column: 1 }); // the @media itself
  assert.deepEqual(ruleAt(node, TEXT, 1, ".card h3"), { line: 6, column: 3 }); // the rule inside it
  assert.deepEqual(ruleAt(node, TEXT, 2, "p"), { line: 10, column: 3 }); // nested in the third block
  // A selector that is not in the block leaves the block's own line.
  assert.deepEqual(ruleAt(node, TEXT, 2, ".nowhere"), { line: 8, column: 1 });
  assert.equal(ruleAt(node, TEXT, 3, ""), null); // (no fourth rule: the browser dropped one)
  assert.equal(ruleAt(node, "", 0, ""), null); // a <link>: no text to count
});

test("a list is cut at its top-level separators: what is in brackets is one piece", () => {
  // (A Tailwind arbitrary value, and an attribute value with a comma in it: one selector each.)
  assert.deepEqual(splitTop(".hover\\:shadow-\\[0_0_1px_red\\,0_0_2px_blue\\]:hover"), [".hover\\:shadow-\\[0_0_1px_red\\,0_0_2px_blue\\]:hover"]);
  assert.deepEqual(splitTop('[data-keys="a,b"].open, b'), ['[data-keys="a,b"].open', "b"]);
  assert.deepEqual(splitTop("a, rgba(0,0,0,.1), b"), ["a", "rgba(0,0,0,.1)", "b"]);
  assert.deepEqual(splitTop("grid: [a] 1fr [b]; c:d", ";"), ["grid: [a] 1fr [b]", "c:d"]);
});

test("a same-size stylesheet update can move a rule to another line", () => {
  const node = {};
  assert.equal(ruleAt(node, "a{} b{}", 1, "").line, 1);
  assert.equal(ruleAt(node, "a{}\nb{}", 1, "").line, 2);
});

test("React creation stacks identify Vite JSX files and skip generated bundles", async () => {
  const { componentOf, stackSource } = await import("../src/component.js");
  const stack = "Error\n    at jsx (http://127.0.0.1:4173/node_modules/.vite/deps/react.js:12:8)\n    at Offer (http://127.0.0.1:4173/src/Offer.tsx?t=123:37:10)";
  const c = componentOf({ __reactFiber$dev: { type: "article", _debugStack: { stack }, return: { type: function Offer() {} } } });
  assert.deepEqual(parseAt(c.source), { label: "", file: "src/Offer.tsx", line: 37, column: 10 });
  assert.equal(stackSource("at app (http://127.0.0.1:4173/_next/static/chunks/app.js:1:55)"), undefined);
  assert.equal(parseAt("https://third.party/src/Offer.tsx:2:1"), null);
});
