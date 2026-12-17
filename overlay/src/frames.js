// The review layer stays in its own document. A child viewport starts inside the
// frame's border and padding. Client coordinates already account for scroll.
export const frameBody = (el) => el.localName === "iframe" && el.contentDocument?.body;
export const frameOf = (doc) => doc === document ? null : doc.defaultView?.frameElement;
export const parentOf = (el) => el === el.ownerDocument.body ? frameOf(el.ownerDocument) : el.parentElement;

export function attached(el) {
  while (el?.isConnected) {
    if (el.ownerDocument === document) return true;
    el = frameOf(el.ownerDocument);
  }
  return false;
}

function viewport(frame) {
  const r = frame.getBoundingClientRect(), style = getComputedStyle(frame);
  const sx = r.width / frame.offsetWidth || 1, sy = r.height / frame.offsetHeight || 1;
  return { x: r.left + (frame.clientLeft + parseFloat(style.paddingLeft)) * sx,
    y: r.top + (frame.clientTop + parseFloat(style.paddingTop)) * sy, sx, sy };
}

export function toPage(doc, rect) {
  if (!doc || doc === document) return rect;
  let { left, top, width, height } = rect;
  for (let frame = frameOf(doc); frame; frame = frameOf(frame.ownerDocument)) {
    const v = viewport(frame);
    left = v.x + left * v.sx;
    top = v.y + top * v.sy;
    width *= v.sx;
    height *= v.sy;
  }
  return new DOMRect(left, top, width, height);
}

export const bounds = (el) => toPage(el.ownerDocument, el.getBoundingClientRect());

export function inside(frame, x, y) {
  if (!frameBody(frame)) return null;
  const v = viewport(frame);
  x = (x - v.x) / v.sx;
  y = (y - v.y) / v.sy;
  const doc = frame.contentDocument;
  const el = doc.elementFromPoint(x, y);
  return el && el !== doc.body && el !== doc.documentElement ? { doc, el, x, y } : null;
}

// Events don't bubble out of a frame. Call the same handlers with page coordinates,
// keeping cancellation, trust and composedPath on the original event.
export function pageEvent(e) {
  const p = toPage(e.target.ownerDocument, new DOMRect(e.clientX, e.clientY));
  return new Proxy(e, {
    get(event, key) {
      if (key === "clientX") return p.left;
      if (key === "clientY") return p.top;
      const value = event[key];
      return typeof value === "function" ? value.bind(event) : value;
    },
  });
}

// Observe frame loads at each level, including frames added after mount. Never
// change a sandbox or install a preload/IPC endpoint in a child.
export function watchFrames(mount) {
  const seen = new WeakSet();
  function visit(doc) {
    if (!doc || seen.has(doc)) return;
    seen.add(doc);
    doc.addEventListener("load", (e) => {
      const frame = /** @type {Element} */ (e.target);
      if (frame.localName === "iframe") visit(/** @type {HTMLIFrameElement} */ (frame).contentDocument);
    }, true);
    if (doc !== document) mount(doc);
    for (const frame of doc.querySelectorAll("iframe")) visit(frame.contentDocument);
  }
  visit(document);
}

// An opaque srcdoc has its own isolated layer. Its note describes the local
// viewport. Convert it once at the owner frame, including any outer frames.
export function liftNote(frame, note, prefix, viewport) {
  const v = viewportOfFrame(frame);
  const point = (x, y) => [v.x + x * v.sx, v.y + y * v.sy];
  const box = (r) => {
    if (!r) return;
    [r.x, r.y] = point(r.x, r.y);
    r.w *= v.sx;
    r.h *= v.sy;
  };
  const qualify = (item) => {
    if (item) item.selector = prefix + item.selector;
  };
  note.url = location.href;
  note.title = document.title;
  note.viewport = viewport;
  box(note.bounds);
  box(note.area);
  for (const stroke of note.strokes) for (const p of stroke) [p[0], p[1]] = point(p[0], p[1]);
  for (const target of note.targets) {
    qualify(target);
    box(target.rect);
  }
  for (const edit of note.edits || []) {
    for (const item of [edit, edit.parent, edit.before, edit.into, ...(edit.group || [])]) qualify(item);
  }
}

function viewportOfFrame(frame) {
  const v = viewport(frame);
  const r = toPage(frame.ownerDocument, new DOMRect(v.x, v.y, v.sx, v.sy));
  return { x: r.left, y: r.top, sx: r.width, sy: r.height };
}
