// The small component lookup is bundled with the preload by scripts/build.mjs.
declare module "b42:page-overlay" {
  /** overlay-lookup.js, for contextBridge.executeInMainWorld: it closes over nothing. */
  export function lookup(): void
}

/** What the overlay puts on its world's window (overlay/src/mount.js). */
interface Window {
  __b42?: import("../../overlay/protocol").OverlayApi
}
