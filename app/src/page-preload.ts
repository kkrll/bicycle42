// The preload of the page under review (main/page.ts): it puts the overlay into the page.
//
// Electron runs it before the page's own scripts, in a script world of its own (contextIsolation),
// including opaque, script-disabled srcdoc emails. The overlay runs here, in that world: it shares the page's document,
// but the page's scripts can't see its globals or reach ipcRenderer. Its way to the app is the
// same as it always was, window.__review(json), defined in this world only; the app's messages
// come in over IPC and go to window.__b42.receive.
//
// Main supplies the installed bundle only to the top frame and admitted emails, and the page does
// not wait for it: its scripts may run first. What has to be ahead of them is put in here at once
// (the lookup, and the overlay's places in line: firstInLine).
// The sandboxed preload cannot read files, and has no page-facing script API.
import { contextBridge, ipcRenderer, webFrame } from "electron"
import { joinSrcdoc, routeSrcdocs } from "./srcdoc-preload"
import { lookup } from "b42:page-overlay"
import { WORLD } from "./shared/page-world"

/** overlay → main, and main → overlay: the channels main/page.ts listens and sends on. */
const FROM_OVERLAY = "b42:overlay-says"
const TO_OVERLAY = "b42:host-says"
/** Asked at once, before the page's first script: is this document shown as a phone's? */
const IS_PHONE = "b42:is-phone"
/** Asked for as the document begins, and not waited on: the overlay's code. */
const OVERLAY_CODE = "b42:overlay-code"

/** The events the overlay has to hear at the window before any listener of the page's: those it
 *  listens to as its script starts, not when it mounts (TYPED_IN_OURS in overlay/src/input.js, KEPT
 *  in hover.js, and the answers of the lookup in page.js and motion/source.js). */
const FIRST = [
  "keydown", "keyup", "keypress", "beforeinput", "input", "compositionstart", "compositionupdate", "compositionend",
  "pointermove", "pointerover", "pointerout", "pointerenter", "pointerleave", "mousemove", "mouseover", "mouseout", "mouseenter", "mouseleave",
  "b42:component-is", "b42:from-is",
]
/** Holds the overlay's places in line. Listeners of one target are called in the order they were
 *  added, whichever script world added them: so ours are added now, before the page's first
 *  script, and the first listener the overlay adds for each event is called from the one here.
 *  Its later ones (mount) are added as ever. Returns what ends the taking: places no one took
 *  stay empty. */
function firstInLine() {
  const taken = new Map<string, EventListener>()
  const add = window.addEventListener
  for (const type of FIRST) add.call(window, type, (e) => taken.get(type)?.call(window, e), { capture: true, passive: false })
  // (This world's own window object: the page's is another, and its addEventListener is not touched.)
  window.addEventListener = (type: string, fn: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
    if (typeof fn === "function" && FIRST.includes(type) && !taken.has(type)) taken.set(type, fn)
    else add.call(window, type, fn, opts)
  }
  return () => void delete (window as Partial<Window>).addEventListener
}

// Only code from main, always in Electron's isolated preload world (WORLD in page.ts).
// No code (a view being closed, or the bundle missing: main logs that) starts nothing.
function overlay(code: string) {
  if (!code) return Promise.resolve(console.error("[b42] no overlay code from main"))
  return webFrame.executeJavaScriptInIsolatedWorld(WORLD, [{ code }]).catch((err) => console.error("[b42] overlay failed", err))
}

// The placeholder and the blank first page are the app's own: no overlay there.
if (window === window.top && !/^(data|about):$/.test(location.protocol)) {
  // What a framework calls an element is in the page's own objects: that one lookup runs among the
  // page's scripts, before any of them, and answers the overlay through an event (component.js).
  try {
    contextBridge.executeInMainWorld({ func: lookup })
  } catch (err) {
    console.warn("[b42] the component lookup did not start", err)
  }
  // A phone's document starts with a scrollbar that takes no room, until it has loaded: main
  // can only make it a phone's (overlay scrollbars and all) a moment after it began, and a
  // layout before that with a desktop's scrollbar leaves the page zoomed out too far for good
  // (main/page.ts says how). Once it is a phone's the rule changes nothing, and it goes, so the
  // page's own rules for its scrollbar count as they did.
  const startup = ipcRenderer.sendSync(IS_PHONE)
  const code: Promise<string> = ipcRenderer.invoke(OVERLAY_CODE)
  const placesTaken = firstInLine()
  try {
    if (startup?.phone === true) {
      const rule = webFrame.insertCSS("html::-webkit-scrollbar { width: 0; height: 0 }")
      // (A page whose load never ends, one request that never answers, is not left without its
      // scrollbar's rules: by then it has long been a phone's.)
      let there = true
      const back = () => there && ((there = false), webFrame.removeInsertedCSS(rule))
      window.addEventListener("load", () => setTimeout(back, 200), { once: true })
      setTimeout(back, 4000)
      // Made a desktop's while it still loads: a desktop's scrollbar at once (main says so).
      ipcRenderer.on(IS_PHONE, (_event, phone: unknown) => void (phone === false && back()))
    }
  } catch (err) {
    console.warn("[b42] the phone's scrollbar was not set", err)
  }
  const router = routeSrcdocs((json) => ipcRenderer.send(FROM_OVERLAY, json))
  Object.defineProperty(window, "__review", { value: router.outgoing })
  // What the host says before the overlay is there waits for it, in order.
  let waiting: string[] | null = []
  ipcRenderer.on(TO_OVERLAY, (_event, msg: string) => void (waiting ? waiting.push(msg) : router.incoming(msg)))
  const started = code
    .catch((err) => void console.error("[b42] main did not give the overlay", err))
    .then((text) => overlay(text ?? ""))
    .then(() => {
      placesTaken()
      const api = window.__b42
      if (api) {
        api.onPagePress = router.focusPage
        const busy = api.busy
        api.busy = (action) => busy(action) || router.busy()
      }
      // (With no overlay too: the emails hear the host all the same.)
      const queued = waiting ?? []
      waiting = null
      for (const msg of queued) {
        try {
          router.incoming(msg)
        } catch (err) {
          console.error("[b42] a message from main failed", err)
        }
      }
    })
  // For main, which may ask something of a document that has only just begun (variantCommand).
  Object.defineProperty(window, "__b42Started", { value: started })
} else if (window !== window.top && location.href === "about:srcdoc" && window.origin === "null") {
  joinSrcdoc(overlay)
}
