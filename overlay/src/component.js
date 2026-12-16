// ── the framework's name for an element ─────────────────────────────────────────────────────
// Reads the page's own objects (React's fibers, Vue's instances), so it only finds something
// when it runs among the page's scripts. It is built twice: into the overlay, for a host that
// runs the overlay there (the harness), and alone as the lookup script (lookup.js, which imports it),
// which a host that gives the overlay its own world adds to the page's. Nothing but `el` in it.
/** @typedef {{ framework: string; name: string; stack: string[]; source?: string }} Found */
// Development builds can expose a JSX creation stack instead of _debugSource.
// Only accept authored-looking source frames, never a runtime or a bundled chunk.
export function stackSource(stack) {
  if (typeof stack !== "string") return;
  for (const frame of stack.slice(0, 8192).split("\n")) {
    const m = /(?:\(|\s|^)((?:https?:\/\/|webpack:\/\/|file:\/\/|\/)[^()\n]+?\.[jt]sx?(?:\?[^()\n]*)?):(\d+):(\d+)\)?$/.exec(frame.trim());
    if (!m || /\/(?:node_modules|_next|\.vite|dist|build|assets)\//.test(m[1])) continue;
    if (/\.[jt]s(?:\?|$)/.test(m[1]) && !/\/(?:src|app|components|pages)\//.test(m[1])) continue;
    return m[1] + ":" + m[2] + ":" + m[3];
  }
}

/** @returns {Found | null} */
export function componentOf(el) {
  const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"));
  if (key) {
    const stack = [];
    let source, frame;
    for (let f = el[key]; f && stack.length < 4; f = f.return) {
      if (!source && f._debugSource) source = f._debugSource;
      if (!source && !frame) frame = stackSource(f._debugStack?.stack);
      const t = f.type;
      if (!t || typeof t === "string") continue;
      const n =
        t.displayName ||
        t.name ||
        (t.render && (t.render.displayName || t.render.name)) ||
        (t.type && (t.type.displayName || t.type.name));
      if (n && /^[A-Z]/.test(n) && stack[stack.length - 1] !== n) stack.push(n);
    }
    if (stack.length || frame || source) {
      if (!stack.length) stack.push(el.localName);
      const c = { framework: "react", name: stack[0], stack };
      // "src/Hero.tsx:42:7": the file, the line, and the column when React kept one (the
      // inspector's "open in the editor" reads it, and so does the agent).
      if (source) c.source = `${source.fileName}:${source.lineNumber}${Number.isFinite(source.columnNumber) ? `:${source.columnNumber}` : ""}`;
      else if (frame) c.source = frame;
      return c;
    }
  }
  let v = el.__vueParentComponent;
  if (v) {
    const stack = [];
    let source;
    for (; v && stack.length < 4; v = v.parent) {
      const n = v.type && (v.type.name || v.type.__name);
      if (!source && v.type && v.type.__file) source = v.type.__file;
      if (n) stack.push(n);
    }
    if (stack.length) return { framework: "vue", name: stack[0], stack, ...(source ? { source } : {}) };
  }
  return null;
}
