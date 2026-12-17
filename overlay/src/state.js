export const VERSION = "0.1.0";
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
export const mod = (e) => (isMac ? e.metaKey : e.ctrlKey);
export const DRAG_PX = 5;
export const CAPTURE_TIMEOUT_MS = 2000;

// ── host bridge ─────────────────────────────────────────────────────────────────────────────
/** @param {import("../protocol").PageMessage} msg */
export const send = (msg) => {
  const fn = window.__review;
  if (typeof fn !== "function") return;
  try {
    // The isolated preload routes the original message without parsing the JSON again.
    fn(JSON.stringify(msg), msg);
  } catch (err) {
    console.warn("[b42] send failed", err);
  }
};

// ── state (transient only) ──────────────────────────────────────────────────────────────────
export const S = {
  enabled: false,
  hover: null, // Element
  sel: [], // Element[]
  area: null, // {x,y,w,h} document coords
  strokes: [], // [[[x,y],…]] document coords
  drag: null, // {x0,y0,x,y,mode,pts,shift}
  card: false,
  brush: false, // the host's brush is on: a plain drag draws
  peek: false, // alt+A is held: the layer is out of sight (input.js)
  modeAfter: null, // a mode key pressed while review was off: the mode (or "brush") once it is on
  pending: null, // note id awaiting "captured"
  quiet: null, // that id when it is a canvas note: the bar says "Sent", not a chip over the page
  buffered: null, // a click made while pending: {x,y,shift}
  pins: [], // [{id,n,status,selector?,at?,el?}]
  images: [], // [{name,uri}] pictures pasted into the note
  templates: [], // [{name,hint}] from the host; empty when the host has none
  template: null, // name of the template chosen for this note
  menu: null, // templates matching what is typed after "/", while that list is open
  menuAt: 0,
  undo: null, // a note dropped with Esc, restorable for a few seconds
  unplaced: "",
  takes: { count: 0, shown: 0 }, // the host's takes, for their number keys (input.js)
};

export const SVG = "http://www.w3.org/2000/svg"; // the namespace of the layer's own SVG elements

