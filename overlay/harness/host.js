// Harness host: plays the part the Electron app plays for real.
// It owns all durable state (mode, draft, notes, pins), injects the overlay into the page,
// and fakes the agent queue: one note at a time, queued → working → done.
import { notePrompt } from "../prompt.js";

const $ = (id) => document.getElementById(id);
const frame = $("page");
const isMac = /Mac/.test(navigator.platform);

const H = {
  enabled: true,
  mode: "notes", // what the overlay last said: "notes" | "canvas" | "motion"
  brush: false,
  draft: null,
  notes: [],
  unplaced: [],
  delay: Number(new URLSearchParams(location.search).get("delay") ?? 1500),
  refuse: "", // set by a test: the next notes are refused with this reason
  selected: null,
  log: [],
  // The panes this host says it draws itself (Pane in protocol.ts: "canvas" and "motion", whose
  // docks the overlay then does not draw, and "facts", which it never draws), set by a test with
  // hostDocks(); and what the overlay then sent for them: views and pongs, in order.
  docks: [],
  panel: [],
};
window.__harness = H; // for tests

const pins = () =>
  H.notes.map((n) => {
    const t = n.targets[0];
    return { id: n.id, n: n.n, status: n.status, ...(n.lane === "bg" ? { lane: "bg" } : {}), selector: t?.selector, tag: t?.tag, text: t?.text, component: t?.component?.name, at: n.at };
  });

function toPage(msg) {
  frame.contentWindow?.__b42?.receive(msg);
}
/** As a host that draws these panes itself does: now, and after every "state". */
H.hostDocks = (list) => {
  H.docks = list;
  toPage({ type: "docks", hosted: list });
};
/** What a hosted pane asks of the overlay. */
H.act = (panel, act) => toPage({ type: "panel", panel, act });
/** The last view the overlay sent for a pane (undefined: none yet; null: "facts" works nothing out). */
H.view = (panel) => H.panel.findLast((m) => m.panel === panel && "view" in m)?.view;

function onMessage(msg) {
  H.log.push(msg.type);
  switch (msg.type) {
    case "ready":
      toPage({ type: "state", enabled: H.enabled, draft: H.draft, pins: pins() });
      if (H.docks.length) toPage({ type: "docks", hosted: H.docks });
      break;
    case "toggle":
      setEnabled(msg.enabled ?? !H.enabled);
      break;
    case "mode":
      H.mode = msg.mode;
      H.brush = msg.brush;
      break;
    case "draft":
      H.draft = msg.draft;
      break;
    case "note": {
      const note = msg.note;
      if (H.refuse) {
        toPage({ type: "captured", id: note.id, ok: false, why: H.refuse });
        break;
      }
      const n = H.notes.length + 1;
      const at = note.bounds ? [note.bounds.x + note.viewport.scrollX, note.bounds.y + note.viewport.scrollY] : undefined;
      H.notes.push({ ...note, n, at, status: "queued", prompt: notePrompt(note, n, { images: 2 }) });
      H.draft = null;
      // A real host takes the screenshot here, then confirms.
      toPage({ type: "captured", id: note.id });
      toPage({ type: "pins", pins: pins() });
      H.selected = n;
      pump();
      break;
    }
    case "pins-placement":
      H.unplaced = msg.unplaced;
      break;
    case "panel":
      // As a host does: the fields of a part go into the view it has (the message kept here says
      // both, the part that came and the view it made). With no view to put a part in, a host
      // asks for the whole one.
      if ("part" in msg) {
        const had = H.view(msg.panel);
        if (!had) H.act(msg.panel, { type: "whole" });
        else H.panel.push({ ...msg, view: { ...had, ...msg.part, ...itemsIn(had, msg.items) } });
      } else H.panel.push(msg);
      break;
  }
  render();
}

// Fake agent queue: one note at a time.
let busy = false;
function pump() {
  if (busy) return;
  const next = H.notes.find((n) => n.status === "queued");
  if (!next) return;
  busy = true;
  next.status = "working";
  toPage({ type: "pins", pins: pins() });
  render();
  setTimeout(() => {
    next.status = "done";
    busy = false;
    toPage({ type: "pins", pins: pins() });
    render();
    pump();
  }, H.delay);
}

function setEnabled(on) {
  H.enabled = on;
  toPage({ type: "enabled", enabled: on });
  render();
}

function inject() {
  const w = frame.contentWindow;
  w.__review = (s) => onMessage(JSON.parse(s));
  const s = w.document.createElement("script");
  s.src = new URL("../overlay.js", import.meta.url).href;
  w.document.documentElement.appendChild(s);
}

function render() {
  $("mode").textContent = H.enabled ? "Review on" : "Review off";
  $("mode").classList.toggle("on", H.enabled);
  $("brush").classList.toggle("on", H.enabled && H.brush);
  $("m-notes").classList.toggle("on", H.enabled && H.mode === "notes");
  $("m-edit").classList.toggle("on", H.enabled && H.mode === "canvas");
  $("m-motion").classList.toggle("on", H.enabled && H.mode === "motion");
  const c = { queued: 0, working: 0, done: 0 };
  for (const n of H.notes) c[n.status]++;
  $("counts").innerHTML = H.notes.length
    ? `${c.queued} queued · ${c.working} working · ${c.done} done` +
      (H.unplaced.length ? ` · <span class="unplaced">${H.unplaced.length} unplaced</span>` : "")
    : "No notes yet";
  $("notes").innerHTML = H.notes
    .map((n) => {
      const tg = n.targets.length ? n.targets.map((t) => t.selector).join(", ") : n.strokes.length ? "drawing" : "area";
      return `<li data-n="${n.n}" class="${n.n === H.selected ? "active" : ""}"><div class="row"><span class="n">${n.n}</span>
        <span>${escapeHtml(n.text)}</span><span class="st ${n.status}">${n.status}</span></div><div class="tg">${escapeHtml(tg)}</div></li>`;
    })
    .join("");
  const sel = H.notes.find((n) => n.n === H.selected);
  $("prompt").textContent = sel ? sel.prompt : "Select a note to see the prompt the agent would get.";
}

const escapeHtml = (s) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

$("notes").addEventListener("click", (e) => {
  const li = e.target.closest("li");
  if (!li) return;
  H.selected = Number(li.dataset.n);
  render();
});
$("toggle").addEventListener("click", () => setEnabled(!H.enabled));
// The host has the mode switch and the brush; the overlay answers with the mode it is in.
$("brush").addEventListener("click", () => toPage({ type: "mode", brush: !H.brush }));
$("m-notes").addEventListener("click", () => toPage({ type: "mode", mode: "notes" }));
$("m-edit").addEventListener("click", () => toPage({ type: "mode", mode: "canvas" }));
$("m-motion").addEventListener("click", () => toPage({ type: "mode", mode: "motion" }));
$("reload").addEventListener("click", () => frame.contentWindow.location.reload());
$("rerender").addEventListener("click", () => frame.contentWindow.rerender?.());
$("width").addEventListener("change", (e) => {
  frame.style.width = e.target.value ? `${e.target.value}px` : "100%";
  frame.style.flex = "none";
});
window.addEventListener("keydown", (e) => {
  // mod+U, P, O, I and mod+shift+P while the harness itself has the keyboard; inside the page the overlay has them.
  if (!(isMac ? e.metaKey : e.ctrlKey) || e.altKey) return;
  const want = e.shiftKey ? (e.code === "KeyP" ? "brush" : undefined) : { KeyU: "preview", KeyP: "notes", KeyO: "canvas", KeyI: "motion" }[e.code];
  if (!want) return;
  e.preventDefault();
  if (want === "preview") return setEnabled(!H.enabled);
  if (!H.enabled) setEnabled(true);
  toPage(want === "brush" ? { type: "mode", brush: !H.brush } : { type: "mode", mode: want });
});

frame.addEventListener("load", inject);
// ?page=canvas loads the canvas-mode test page instead of the default one; ?page=motion, the one
// with animations, transitions and scripted motion; ?page=facts, the one the facts pane's tests
// look at as a phone's (something too wide, small tap targets, a field that zooms); ?page=stage,
// motion's stage cases (what is hidden, what nothing shows). ?page=states, Edit's states stage's (a button, a checkbox, a card that clips).
const PAGES = { canvas: "./canvas.html", motion: "./motion-page.html", facts: "./facts.html", stage: "./stage-page.html", states: "./states-page.html" };
const PAGE = PAGES[new URLSearchParams(location.search).get("page")] || "./page.html";
frame.src = new URL(PAGE, import.meta.url).href;
render();

/** A part's `items` put into the lists of the view the host has: the lists made again, with the
 *  items that came each in its place. */
function itemsIn(had, items) {
  const out = {};
  for (const [key, list] of Object.entries(items || {})) {
    out[key] = had[key].slice();
    for (const [at, item] of list) out[key][at] = item;
  }
  return out;
}
