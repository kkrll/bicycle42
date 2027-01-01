// Screenshots of the app window in every state, light and dark, from the built renderer running
// against its mock (src/renderer/mock.ts). Builds nothing: run the renderer build first.
//
//   node_modules/.bin/electron --ozone-platform=headless --disable-gpu scripts/shot.mjs [name…]
//
// With names, only those shots are taken ("review", "connect-error", …). PNGs go to $SHOT_DIR,
// or to shots/ beside this folder (git-ignored). Prints the stress numbers when the stress shot runs.
import { app, BrowserWindow, nativeTheme } from "electron"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { heavyLock } from "./heavy-lock.mjs"

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const page = path.join(root, "dist/renderer/index.html")
const out = process.env.SHOT_DIR ?? path.join(root, "shots")

/** The phone line's width, and whether anything in it is cut: what it needs over what it has. */
const PHONE_LINE = `(() => { const l = document.querySelector(".pl"), f = l.querySelector(".pl-facts"); return Math.round(l.getBoundingClientRect().width) + " wide; facts " + f.scrollWidth + "/" + f.clientWidth })()`
/** The inspector's footer: its width and rows, and whether a part of it is cut (needs/has), or
 *  reaches past the inspector's box. */
const FOOTER = `(() => { const f = document.querySelector(".cd-foot"), r = f.getBoundingClientRect(), box = document.querySelector(".cd").getBoundingClientRect(); const cut = [...f.querySelectorAll(".cd-count, .cd-acts, .cd-note, .cd-msg, .cd-send, .cd-help, .cd-reset")].filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > box.right + 0.5).map((e) => e.className); const rows = new Set([...f.children].map((e) => Math.round(e.getBoundingClientRect().top))).size; return Math.round(r.width) + " wide, " + rows + " row(s), text at " + Math.round(f.querySelector(".cd-count").getBoundingClientRect().left - box.left) + "px; cut: " + (cut.join(" ") || "nothing") })()`
/** Motion's dock: its height, its parts' heights, and how many property tracks show whole in the
 *  timeline (the group's row is not one). */
const TRACKS = `(() => { const h = (s) => { const e = document.querySelector(s); return e ? Math.round(e.getBoundingClientRect().height) : 0 }; const tl = document.querySelector(".mdock-tl").getBoundingClientRect(); const whole = [...document.querySelectorAll(".mdock-lane")].filter((l) => { const r = l.getBoundingClientRect(); return r.top >= tl.top - 0.5 && r.bottom <= tl.bottom + 0.5 }).length; return "dock " + h(".mdock") + ", header " + h(".mdock-hd") + ", timeline " + h(".mdock-tl") + ", keyframe " + h(".mdock-kb") + ", foot " + h(".mdock-ft") + "; tracks shown whole " + whole + " of " + document.querySelectorAll(".mdock-lane").length })()`
const click = (selector) => `document.querySelector(${JSON.stringify(selector)}).click()`
const type = (selector, text) =>
  `(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event("input", { bubbles: true })) })()`

/** Types into the message box as a person would: focus, text, caret at the end, an input event. */
const typeIn = (text) =>
  `(() => { const el = document.querySelector(".composer textarea"); el.focus(); el.value = ${JSON.stringify(text)}; el.setSelectionRange(el.value.length, el.value.length); el.dispatchEvent(new Event("input", { bubbles: true })) })()`
const append = (text) =>
  `(() => { const el = document.querySelector(".composer textarea"); el.value += ${JSON.stringify(text)}; el.setSelectionRange(el.value.length, el.value.length); el.dispatchEvent(new Event("input", { bubbles: true })) })()`
const key = (k, extra = {}) =>
  `document.querySelector(".composer textarea").dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true, cancelable: true, ...${JSON.stringify(extra)} }))`
/** Types a value into the design system's Value field and leaves it, as Tab would. */
const setValue = (text) => `(() => { const el = document.querySelector(".ds-value"); el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event("change", { bubbles: true })) })()`
const pause = (ms) => `new Promise((r) => setTimeout(r, ${ms}))`
/** Pastes a drawn picture into the message box, the way a clipboard image arrives. */
const pastePicture = `(async () => {
  const c = document.createElement("canvas"); c.width = 640; c.height = 400
  const g = c.getContext("2d"); g.fillStyle = "hsl(200 30% 92%)"; g.fillRect(0, 0, 640, 400)
  g.fillStyle = "hsl(200 40% 45%)"; g.fillRect(40, 40, 300, 48); g.fillRect(40, 120, 560, 20); g.fillRect(40, 160, 480, 20)
  const blob = await new Promise((r) => c.toBlob(r, "image/png"))
  const dt = new DataTransfer(); dt.items.add(new File([blob], "reference.png", { type: "image/png" }))
  document.querySelector(".composer textarea").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }))
})()`

/** The panel at 360px, about the narrowest it is used at. */
const narrowPanel = `document.querySelector(".panel").style.setProperty("--panel-width", "360px")`

/** The design system's view under a large page: the longest gap between frames (and the mean) while a word is
 *  typed into Find, while a variable is chosen, while a slider is dragged for forty frames, and in the forty after
 *  (the suggestions are worked out again then). */
const DS_MANY = `(async () => {
  const frame = () => new Promise((r) => requestAnimationFrame(r))
  const worst = async (act, frames) => { let max = 0, sum = 0, t = performance.now(); const going = act(); for (let i = 0; i < frames; i++) { await frame(); const now = performance.now(); max = Math.max(max, now - t); sum += now - t; t = now } await going; return Math.round(max) + " (mean " + Math.round(sum / frames) + ")" }
  const find = document.querySelector(".ds-find input")
  const type = async (text) => { for (let i = 1; i <= text.length; i++) { find.value = text.slice(0, i); find.dispatchEvent(new Event("input", { bubbles: true })); await frame(); await frame() } }
  const out = { variables: document.querySelectorAll("[data-token]").length }
  out.find = await worst(() => type("p12-5"), 30)
  out.clear = await worst(() => type(" ").then(() => { find.value = ""; find.dispatchEvent(new Event("input", { bubbles: true })) }), 30)
  out.choose = await worst(async () => document.querySelector('.ds-swatch[title^="--brand-500"]').click(), 10)
  const hue = document.querySelector('.ds-slider input[aria-label="Hue"]')
  out.drag = await worst(async () => { for (let i = 0; i < 40; i++) { hue.value = String(100 + i * 2); hue.dispatchEvent(new Event("input", { bubbles: true })); await frame() } }, 50)
  out.after = await worst(async () => {}, 40)
  window.__ds = out
})()`

/** The design system's picker: the first value a slider sends (after a value already set is put back) must move
 *  no slider: what is over them may not come, go or change height then. Says the Hue slider's box before and after,
 *  and is an error when they differ. */
const DS_SLIDER_STAYS = `(async () => {
  const box = () => { const r = document.querySelector('.ds-slider input[aria-label="Hue"]').getBoundingClientRect(); return [r.left, r.top, r.width, r.height].join(",") }
  const back = document.querySelector(".ds-where .text-btn")
  if (back) { back.click(); await ${pause(250)} }
  const before = box(), l = document.querySelector('.ds-slider input[aria-label="Lightness"]')
  l.value = String(Number(l.value) - 0.1); l.dispatchEvent(new Event("input", { bubbles: true })); await ${pause(350)}
  const after = box(), set = !!document.querySelector(".ds-big-was")
  if (before !== after || !set) console.error("the Hue slider moved with the first value set: " + before + " → " + after + (set ? "" : " (and nothing was set)"))
  return "Hue slider at " + before + ", after the first value set at " + after
})()`

/** name, mock scenario, then optional: extra query, script to run after load, ms to wait, size. */
/** Presses the page's button that asks the agent to get the site running. */
const START_SITE = `document.querySelector('.page-empty .page-actions .btn.primary').click()`

/** The panel at its least (320px): the resizer's Home key. */
const leastPanel = `document.querySelector(".resizer").dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }))`
/** Makes the mock send its state again after `window.__mock.state` was changed by hand. */
const resend = [click("[data-action=draw]"), click("[data-action=draw]")]
/** What the place row shows, and whether any part of it is cut or runs past the row. */
const PLACE = `(() => { const p = document.querySelector(".place"), r = p.getBoundingClientRect(); const out = [...p.querySelectorAll(".place-agent, .place-folder, .place-settings")].filter((e) => e.getBoundingClientRect().right > r.right + 0.5).map((e) => e.className); return Math.round(r.width) + " wide: " + [...p.querySelectorAll(".place-agent-name, .place-host, .place-word, .place-folder-name")].filter((e) => e.getClientRects().length).map((e) => e.textContent).join(" | ") + "; past the row: " + (out.join(" ") || "nothing") })()`

const SHOTS = [
  // The page's design system in its place (ds-space.tsx): the list, and one colour chosen.
  { name: "ds", mock: "review", query: "&device=ds", wait: 500 },
  { name: "ds-colour", mock: "review", query: "&device=ds", run: [click('.ds-swatch[title^="--brand-500"]')], wait: 500 },
  { name: "ds-suggest", mock: "review", query: "&device=ds", run: [click(".ds-tabs .device:nth-child(2)"), pause(100), click(".ds-sug .icon-btn"), `document.querySelectorAll(".ds-sug .icon-btn")[2]?.click()`], wait: 500 },
  { name: "ds-size", mock: "review", query: "&device=ds", run: [click('.ds-row:nth-child(4)')], wait: 500 },
  // One rule of two chosen as the one to change, and its value set (the other theme's is left).
  { name: "ds-rule", mock: "review", query: "&device=ds", run: [click('.ds-swatch[title^="--theme"]'), pause(100), click(".ds-where-row:nth-child(2) .ds-where-pick"), pause(100), setValue("#f4e9d8"), pause(200)], wait: 500 },
  // A variable that refers to another, one whose own rule holds it, and a value that is no colour.
  { name: "ds-alias", mock: "review", query: "&device=ds", run: [click('.ds-swatch[title^="--accent"]')], wait: 500, report: DS_SLIDER_STAYS },
  { name: "ds-bare", mock: "review", query: "&device=ds", run: [click('.ds-swatch[title^="--background"]'), pause(100), setValue("#12")], wait: 500 },
  { name: "ds-held", mock: "review", query: "&device=ds", run: [click('.ds-swatch[title^="--legacy-link"]'), pause(100), setValue("#b00020"), pause(200)], wait: 500, report: DS_SLIDER_STAYS },
  // "Read the page again" while a slow page reads (the list as it was), and the keys on the half
  // of the large swatch that says what the colour was: its ring, inside its edge.
  { name: "ds-reading", mock: "review", query: "&device=ds&lag=1500", run: [pause(1700), click(".ds-head > .icon-btn")], wait: 300, report: `document.querySelector(".ds-head > .icon-btn").getAttribute("aria-busy") + ", " + document.querySelectorAll(".ds-list [data-token]").length + " listed"` },
  { name: "ds-was", mock: "review", query: "&device=ds", run: [click('.ds-swatch[title^="--brand-500"]'), pause(100), setValue("#0a7d2c"), pause(200), `document.querySelector(".ds-big-was").focus()`], wait: 300, focused: true, report: `getComputedStyle(document.querySelector(".ds-big-was")).boxShadow` },
  // A narrow window: what is chosen lies over the list's foot.
  { name: "ds-narrow", mock: "review", query: "&device=ds", size: [900, 800], run: [click('.ds-swatch[title^="--brand-500"]')], wait: 500 },
  // Twenty values changed: the chips over the message box.
  { name: "ds-chips", mock: "review", query: "&device=ds", run: [`(async () => { for (const s of document.querySelectorAll('.ds-swatch.step')) { if (!/--(gray|sand)-/.test(s.title)) continue; s.click(); await ${pause(30)}; const v = document.querySelector(".ds-value"); v.value = "#" + (s.title.length * 77777).toString(16).slice(0, 6).padEnd(6, "0"); v.dispatchEvent(new Event("change", { bubbles: true })); await ${pause(30)} } })()`], wait: 600, report: `document.querySelectorAll(".ds-swatch.set").length + " set, " + document.querySelectorAll(".pending-chip").length + " chips"` },
  // A large page's: two thousand variables more. What a word typed into Find, a choice and a
  // slider's drag cost: the longest wait between two frames during each, in ms.
  { name: "ds-many", mock: "review", query: "&device=ds&many=2000", run: [DS_MANY], wait: 800, report: "window.__ds" },
  { name: "connect", mock: "connect" },
  // The adapter's version under the command: Claude Code at its tested pin, Codex switched to the newest.
  { name: "connect-adapter", mock: "connect", run: [click('[data-agent="claude"] .agent-how'), click('[data-agent="codex"] .agent-how'), pause(100), click('[data-agent="codex"] .agent-version .toggle')], wait: 300 },
  // The first start after an OpenCode server was the one saved: put aside, said once.
  { name: "connect-retired", mock: "connect", query: "&retired" },
  // Someone who disconnected: the agents, then the ones connected to before, each with its mark.
  { name: "connect-returning", mock: "connect", query: "&returning", run: [`document.querySelector(".connect-saved").scrollIntoView({ block: "end" })`], wait: 300 },
  // The form inside the settings while Claude Code is in use: one agent in use, one to sign in
  // to, one not installed, one ready; the command that starts one, asked for.
  { name: "connect-agents", mock: "review", query: "&agent=claude", run: [click("[data-action=agents]"), pause(200), click("[data-action=connect-another]"), pause(400), click('[data-agent="opencode"] .agent-how')], wait: 400 },
  // Another computer over ssh: its host typed, connected, the agents installed there.
  {
    name: "connect-ssh",
    mock: "connect",
    run: [type('input[aria-label^="The other computer"]', "me@dev-box"), click("[data-action=ssh]"), pause(1000), `document.querySelector(".connect-ssh").scrollIntoView({ block: "center" })`],
    wait: 300,
  },
  // The second step with an agent on this computer: who will work there, its folders under ~.
  { name: "repo-agent", mock: "repo", query: "&agent=claude" },
  // The panel's top row: the agent (mark, name, the connection's dot) and the repo's path.
  { name: "place-claude", mock: "review", query: "&agent=claude", report: PLACE },
  { name: "place-ssh", mock: "review", report: PLACE },
  { name: "place-custom", mock: "review", query: "&agent=custom", report: PLACE },
  // The panel at its least, with a long path: cut in the middle, its last folder kept.
  {
    name: "place-narrow",
    mock: "review",
    query: "&agent=claude",
    run: [leastPanel, `window.__mock.state.site.directory = "/home/dev/code/a-rather-long-organisation-name/internal-tools/storefront"; 0`, ...resend],
    wait: 500,
    report: PLACE,
  },
  // The agent's name pressed: the agents to switch to.
  { name: "agent-switch", mock: "review", query: "&agent=claude", run: [click("[data-action=agents]")], wait: 500 },
  { name: "agent-switch-narrow", mock: "review", query: "&agent=claude", run: [leastPanel, pause(200), click("[data-action=agents]")], wait: 500 },
  // The second first-run step: which model conversations start with. Then narrowed by typing,
  // and the same chooser in the settings dialog.
  { name: "model-choice", mock: "model-choice" },
  { name: "model-choice-filter", mock: "model-choice", query: "&previous", run: [type(".model-form input[type=search]", "gpt")], wait: 300, report: `[document.querySelector(".model-form button[type=submit]").textContent, document.querySelector(".connect-lead").textContent]` },
  { name: "model-choice-settings", mock: "review", run: [click("[data-action=settings]"), pause(300), click("[data-action=default-model]")], wait: 500 },
  // Honest about the model (OpenCode's list): two providers' "Kimi K3.1 Pro" under their own
  // headings, the free ones labelled ("free, alpha"), the ones that see no pictures marked.
  { name: "model-list-providers", mock: "model-choice", query: "&opencode", run: [`document.querySelector(".model-list").scrollTop = 150`], wait: 300 },
  // The conversation on OpenCode's free alpha: the chip says so and that it sees no images, a
  // note's screenshots marked as not seen by it, the model each reply came from ("Worked for 2m
  // 8s · Tidepool Alpha", one under a reply with no steps), and a turn its provider refused.
  { name: "model-honest", mock: "honest", query: "&agent=opencode" },
  { name: "model-honest-top", mock: "honest", query: "&agent=opencode", run: [`document.querySelector(".transcript").scrollTop = 0`], wait: 300 },
  // A model whose name another provider's model has: the chip names its provider.
  { name: "model-chip-twin", mock: "review", query: "&agent=opencode&model=moonshotai/kimi-k3.1-pro", report: `document.querySelector(".pick.model").textContent` },
  // The list of conversations (conversations-list, below, is the list itself: pinned first, counts of
  // notes): a row's own controls, a name being changed, a delete asked about and the archived.
  // A finished note opened: its pictures, what changed in the code, the verdict. Then the
  // repo's line opened, with the commit message the notes suggest.
  { name: "note-detail", mock: "review", run: [click(".note:nth-of-type(3) .note-main"), pause(300), click(".note-diff-btn")], wait: 500 },
  // A note of another conversation names it at the end of its status line. Then Take back's
  // question, which says the way it will go: the agent asked (its conversation is at work), or
  // its files put back from the app's own history (a note of an idle one).
  {
    name: "note-elsewhere",
    mock: "review",
    run: [`window.__mock.state.review.notes[2].session = "s-3"; 0`, click("[data-action=draw]"), click("[data-action=draw]"), click(".note:nth-of-type(3) .note-main")],
    wait: 400,
    report: `document.querySelector(".note-where").textContent`,
  },
  { name: "note-take-back", mock: "review", run: [click(".note:nth-of-type(3) .note-main"), pause(300), click(".note-undo")], wait: 400, report: `document.querySelector(".note-ask").textContent` },
  { name: "note-take-back-exact", mock: "long", run: [click(".note:nth-of-type(10) .note-main"), pause(300), click(".note-undo")], wait: 400, report: `document.querySelector(".note-ask").textContent` },
  { name: "repo-commit", mock: "review", run: [click(".repo-chip")], wait: 400 },
  // The list as it opens: New conversation first, the open one marked (its dot, its name), the keyboard in the search.
  { name: "conversations-list", mock: "review", run: [click(".convo-current")], wait: 400 },
  { name: "conversations-row", mock: "review", run: [click(".convo-current"), pause(200), `document.querySelectorAll(".menu-main")[1].focus()`], wait: 300 },
  { name: "conversations-rename", mock: "review", run: [click(".convo-current"), pause(200), click(".menu-row:nth-of-type(2) [data-do=rename]")], wait: 300 },
  { name: "conversations-delete", mock: "review", run: [click(".convo-current"), pause(200), click(".menu-row:nth-of-type(3) [data-do=ask-delete]"), pause(100), click(".menu-archived")], wait: 400 },
  { name: "repo", mock: "repo" },
  // What the app asks in the reviewer's name: a line in the chat, and every word of it when opened.
  { name: "ask", mock: "empty", run: [START_SITE], wait: 600 },
  { name: "ask-open", mock: "empty", run: [START_SITE, pause(400), click(".user-ask summary")], wait: 400 },
  { name: "empty", mock: "empty" },
  { name: "switcher", mock: "review", run: [click('[data-action="switcher"]')], wait: 500 },
  // The project's name in the panel under the pointer (made so by hand: a headless window has no
  // :hover), and what it opens.
  { name: "place-folder", mock: "review", run: [`(() => { const b = document.querySelector('[data-action="projects"]'); b.style.background = "var(--surface)"; b.querySelector(".icon").style.opacity = 1 })()`], wait: 300 },
  { name: "place-folder-open", mock: "review", run: [click('[data-action="projects"]')], wait: 500 },
  { name: "switcher-browse", mock: "review", run: [click('[data-action="switcher"]'), pause(300), click(".switcher-rows li:last-child .row")], wait: 600 },
  { name: "folder", mock: "folder" },
  { name: "folder-browse", mock: "folder", run: [click(".folder .folder-actions .btn")], wait: 500 },
  { name: "fresh", mock: "fresh" },
  { name: "review", mock: "review" },
  { name: "review-mac", mock: "review", query: "&platform=darwin" },
  { name: "review-open", mock: "review", run: [`document.querySelectorAll(".transcript details").forEach((d) => (d.open = true))`] },
  { name: "review-narrow", mock: "review", size: [760, 560] },
  // The sheet of keys, as "?" opens it outside a field (Help ▸ Keyboard Shortcuts too).
  { name: "keys", mock: "review", run: [`window.dispatchEvent(new KeyboardEvent("keydown", { key: "?", bubbles: true, cancelable: true }))`], wait: 400 },
  // "2 lost" clicked: what it means, under the notes header; and in the least panel.
  { name: "lost", mock: "review", run: [click(".lost-btn")], wait: 300 },
  { name: "lost-narrow", mock: "review", run: [leastPanel, pause(200), click(".lost-btn")], wait: 300 },
  // Draw pressed (it turns Annotate on too), and Preview with Draw not pressed: the top bar keeps
  // every control's width either way.
  { name: "draw", mock: "review", query: "&mode=preview", run: [click("[data-action=draw]")], wait: 300 },
  { name: "preview", mock: "review", query: "&mode=preview" },
  // The transcript scrolled so a line sits under the conversation's header: it fades out there.
  { name: "feather", mock: "review", run: [`(() => { const t = document.querySelector(".transcript"); t.scrollTop = t.scrollHeight - t.clientHeight - 260 })()`], wait: 300 },
  // The page as a phone's, with "This page on this phone" beside it (Annotate, then Preview);
  // and a page that fits the phone.
  { name: "phone", mock: "review", query: "&device=phone" },
  { name: "phone-se", mock: "review", query: "&device=phone&phone=iphone-se&mode=preview" },
  // The phone the window draws around the page, one of each kind: an iPhone with an island, the
  // 16e's notch, an Android's punch-hole; and a dark page, whose strips take its colour, white ink on it.
  { name: "phone-island", mock: "review", query: "&device=phone&phone=iphone-18-pro&mode=preview" },
  { name: "phone-notch", mock: "review", query: "&device=phone&phone=iphone-16e&mode=preview" },
  { name: "phone-pixel", mock: "review", query: "&device=phone&phone=pixel-11&mode=preview" },
  { name: "phone-galaxy", mock: "review", query: "&device=phone&phone=galaxy-s26&mode=preview" },
  { name: "phone-dark-page", mock: "review", query: "&device=phone&phone=iphone-18-pro-max&mode=preview&page=dark", run: [click("[data-action=panel]")] },
  // A page that says its theme-color: a light one (the status bar's ink black) and a dark one (white).
  { name: "phone-theme", mock: "review", query: "&device=phone&phone=iphone-18-pro&mode=preview&theme=efe6d2" },
  { name: "phone-theme-navy", mock: "review", query: "&device=phone&phone=iphone-18-pro&mode=preview&page=dark&theme=1e3a5f" },
  // A phone taller than its room (a laptop's window), and the largest phone with the panel shut.
  { name: "phone-short", mock: "review", query: "&device=phone", size: [1280, 720] },
  // A window with no room for all three: the panel and the page, or (Edit, Motion) the page and its dock.
  { name: "phone-narrow", mock: "review", query: "&device=phone", size: [900, 700] },
  { name: "phone-narrow-dock", mock: "review", query: "&device=phone&docks=canvas&mode=edit", size: [900, 700], report: FOOTER },
  // The column at its least (300px, the panel as wide as it goes): the inspector's footer in two
  // rows, the phone line's counts shortened, nothing cut.
  { name: "phone-least-dock", mock: "review", query: "&device=phone&docks=canvas&mode=edit", run: [`document.querySelector(".resizer").dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }))`], wait: 300, report: FOOTER },
  { name: "phone-least", mock: "review", query: "&device=phone&mode=preview", run: [`document.querySelector(".resizer").dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }))`], wait: 300, report: PHONE_LINE },
  { name: "phone-max-collapsed", mock: "review", query: "&device=phone&phone=iphone-18-pro-max&mode=preview", run: [click("[data-action=panel]")] },
  { name: "phone-wide", mock: "review", query: "&device=phone&mode=preview", size: [1984, 1276] },
  { name: "phone-clear", mock: "review", query: "&device=phone&mode=preview&facts=clear" },
  // The column at the phone's right dragged to its most (the phone at the least column it has)
  // and to its least (300 px), by its edge's End and Home.
  { name: "phone-column-wide", mock: "review", query: "&device=phone&mode=preview", run: [`document.querySelector(".column-resizer").dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }))`], wait: 300 },
  { name: "phone-column-narrow", mock: "review", query: "&device=phone&docks=canvas&mode=edit", run: [`document.querySelector(".column-resizer").dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }))`], wait: 300, report: FOOTER },
  { name: "dock", mock: "review", query: "&docks=motion&mode=motion", report: TRACKS },
  { name: "phone-dock", mock: "review", query: "&device=phone&docks=canvas&mode=edit", report: FOOTER },
  // The keys list from the footer's "?", inside the inspector's box.
  { name: "phone-dock-keys", mock: "review", query: "&device=phone&docks=canvas&mode=edit", run: [click(".cd-help")], wait: 300, report: `(() => { const k = document.querySelector(".cd-keys").getBoundingClientRect(), b = document.querySelector(".cd").getBoundingClientRect(); return k.top >= b.top && k.bottom <= b.bottom && k.left >= b.left && k.right <= b.right ? "inside the inspector" : "OUTSIDE " + JSON.stringify([k, b]) })()` },
  // Motion's dock drawn by the window: beside a phone's page (the list above what is open), and
  // under the page with its "more" sheet open (inside the dock's box, never over the page).
  { name: "phone-motion-dock", mock: "review", query: "&device=phone&docks=motion&mode=motion", report: TRACKS },
  { name: "phone-motion-dock-narrow", mock: "review", query: "&device=phone&docks=motion&mode=motion", size: [1000, 720], report: TRACKS },
  { name: "dock-more", mock: "review", query: "&docks=motion&mode=motion", run: [click('.mdock-hd [aria-label="More"]')], wait: 400, report: TRACKS },
  // Under a page in a narrow window: what is open, with a way back to the list.
  { name: "dock-trigger", mock: "review", query: "&docks=motion&mode=motion", run: [`[...document.querySelectorAll(".mdock-row")].find((r) => r.textContent.includes("Book a demo")).click()`, pause(300), click(".mdock-addt")], wait: 500, report: TRACKS },
  { name: "dock-narrow", mock: "review", query: "&docks=motion&mode=motion", size: [1000, 720], report: TRACKS },
  { name: "dock-list-end", mock: "review", query: "&docks=motion&mode=motion", run: [`document.querySelector(".mdock-list").scrollTop = 1e4`], wait: 300 },
  // What a script moves frame by frame, opened: what was seen of it, in place of a timeline.
  { name: "dock-frames", mock: "review", query: "&docks=motion&mode=motion", run: [click("[data-row^=frames]")], wait: 400 },
  { name: "dock-frames-narrow", mock: "review", query: "&device=phone&docks=motion&mode=motion", size: [1000, 720], run: [click("[data-row^=frames]")], wait: 400 },
  // Edit mode's inspector, drawn by the window under a desktop's page (mock-canvas.ts: a card selected).
  { name: "canvas-dock", mock: "review", query: "&docks=canvas&mode=edit", report: FOOTER },
  // …and its footer's list of the unsent edits, opened from the count: inside the inspector too.
  { name: "canvas-dock-edits", mock: "review", query: "&docks=canvas&mode=edit", run: [click(".cd-count")], wait: 300, report: `(() => { const k = document.querySelector(".cd-edits").getBoundingClientRect(), b = document.querySelector(".cd").getBoundingClientRect(); return k.top >= b.top && k.bottom <= b.bottom && k.left >= b.left && k.right <= b.right ? "inside the inspector" : "OUTSIDE " + JSON.stringify([k, b]) })()` },
  { name: "canvas-dock-narrow", mock: "review", query: "&docks=canvas&mode=edit", size: [1000, 720], report: FOOTER },
  { name: "collapsed", mock: "review", run: [click("[data-action=panel]")] },
  { name: "busy", mock: "busy", wait: 1500 },
  { name: "permission", mock: "permission" },
  { name: "question", mock: "question" },
  { name: "noconversation", mock: "noconversation" },
  { name: "offline", mock: "offline" },
  // A newer release: ready to restart into, and where the app can't put it in place itself.
  { name: "update", mock: "update" },
  { name: "update-manual", mock: "update", query: "&status=manual" },
  // The same without `away` (an agent here, or one that is not kept running there), started again
  // by itself: the shorter line, and what it was on paused.
  { name: "offline-plain", mock: "offline", run: [`delete window.__mock.state.connection.away; window.__mock.state.connection.retry = true; 0`, ...resend], report: `document.querySelector(".banner p").textContent` },
  // …and one that keeps stopping at start, which nothing starts again: the error, and what to do.
  { name: "offline-stuck", mock: "offline", run: [`Object.assign(window.__mock.state.connection, { away: undefined, error: "Claude Code keeps stopping at start: it exited with code 1 (Error: Cannot find module 'node:sqlite')." }); 0`, ...resend], report: `document.querySelector(".banner p").textContent` },
  // …and one that stops at start for want of a sign-in: that, and its sign-in command to copy.
  { name: "offline-signin", mock: "offline", query: "&agent=claude", run: [`Object.assign(window.__mock.state.connection, { away: undefined, error: "Claude Code keeps stopping at start: it exited with code 1 (Invalid API key · Please run /login).", signIn: { command: "claude" } }); 0`, ...resend], report: `document.querySelector(".banner p").textContent` },
  // The turn under way in the narrowest panel: its note's words give way before the time and counts.
  { name: "offline-narrow", mock: "offline", run: [leastPanel], wait: 300 },
  { name: "pageerror", mock: "pageerror" },
  // The page tried to open an app (a scheme not the web's): stopped, said quietly by its address.
  { name: "page-refused", mock: "refused" },
  // An agent on another computer said its site is at an address that is not on that computer.
  { name: "site-elsewhere", mock: "elsewhere" },
  { name: "settings", mock: "review", run: [click("[data-action=settings]")], wait: 500 },
  { name: "settings-agents", mock: "review", run: [click("[data-action=settings]"), pause(300), click(".dialog .disclosure summary")], wait: 500 },
  { name: "settings-rename", mock: "review", run: [click("[data-action=settings]"), pause(300), click("[data-action=rename-server]")], wait: 500 },
  {
    name: "settings-named",
    mock: "review",
    run: [click("[data-action=settings]"), pause(300), click("[data-action=rename-server]"), pause(100), `(() => { const f = document.querySelector(".server-name-form input"); f.value = "Studio Mac"; f.form.requestSubmit() })()`],
    wait: 500,
  },
  // The pointer rests on a mode: what it does and its key, in the bar.
  { name: "hint", mock: "review", run: [`document.querySelector('.mode[data-mode="edit"]').dispatchEvent(new PointerEvent("pointerenter"))`], wait: 900 },
  { name: "slash-menu", mock: "review", run: [typeIn("/")], wait: 300 },
  { name: "slash-filter", mock: "review", run: [typeIn("/re")], wait: 300 },
  // The app's own commands: /compact is the agent's own, a turn of its in the conversation; /undo asks first.
  { name: "slash-compact", mock: "review", run: [typeIn("/compact"), key("Escape"), key("Enter"), pause(1200)], wait: 400, report: `[...document.querySelectorAll(".transcript .msg.assistant")].at(-1)?.textContent.slice(0, 80)` },
  { name: "slash-undo", mock: "review", run: [typeIn("/undo"), key("Escape"), key("Enter")], wait: 500, report: `[document.querySelector(".composer-hint").textContent, document.querySelector(".composer textarea").value]` },
  // The context meter: quiet from half full, the warning colour from 80% with its question
  // open, and the bottom row of a sidebar at its narrowest, while the agent works.
  { name: "context", mock: "review", query: "&context=0.62", report: `document.querySelector(".meter").title` },
  { name: "context-rest", mock: "empty", query: "&context=0.62" },
  { name: "context-warn", mock: "review", query: "&context=0.853", run: [click(".meter")], wait: 400, report: `document.querySelector(".meter-pop").textContent` },
  { name: "context-narrow", mock: "busy", query: "&context=0.853", run: [narrowPanel], wait: 1200 },
  { name: "context-narrow-open", mock: "review", query: "&context=0.62", run: [narrowPanel, click(".meter")], wait: 400 },
  { name: "mention-menu", mock: "review", run: [typeIn("Match the spacing in @her")], wait: 500 },
  { name: "mention-empty", mock: "review", run: [typeIn("@")], wait: 500 },
  { name: "mention-narrow", mock: "review", size: [640, 720], run: [typeIn("Look at @nav")], wait: 500 },
  {
    name: "attach-mention",
    mock: "review",
    run: [typeIn("Use the spacing from @hero"), pause(400), key("Enter"), pause(100), append("on the pricing cards too"), pastePicture],
    wait: 600,
  },
  { name: "busy-hint", mock: "busy", run: [typeIn("make the heading bolder")], wait: 1000 },
  { name: "requests", mock: "permission", run: [`document.querySelector(".asks .ask").focus()`] },
  { name: "requests-narrow", mock: "permission", size: [640, 720] },
  { name: "long", mock: "long", run: [`document.querySelectorAll(".transcript details").forEach((d) => (d.open = true))`, pause(300), `document.querySelector("[data-item=u-long]").scrollIntoView()`], wait: 600 },
  // Headless windows never have focus, so :hover and :focus cannot show the copy controls; they
  // are made visible by hand to check how they look.
  { name: "long-code", mock: "long", run: [`document.querySelector(".md .code").scrollIntoView({ block: "center" })`, `document.querySelectorAll(".code-copy, .msg-tools").forEach((el) => (el.style.opacity = 1))`], wait: 400 },
  // Behaviour, with what happened printed next to the picture.
  { name: "history", mock: "review", run: [typeIn(""), key("ArrowUp")], report: `document.querySelector(".composer textarea").value` },
  { name: "slash-run", mock: "review", run: [typeIn("/te"), pause(100), key("Enter"), pause(50), append("the pricing page"), key("Enter")], wait: 1500, report: `[...document.querySelectorAll(".user .user-text")].at(-1).textContent` },
  { name: "steer", mock: "busy", run: [pause(300), typeIn("stop, use the brand green instead"), key("Enter", { ctrlKey: true })], wait: 300, report: `[...document.querySelectorAll(".marker")].map((m) => m.textContent)` },
  // A waiting note is in the list only; its own view says so and has its Cancel.
  { name: "note-waiting", mock: "busy", run: [click('.note:has(.badge[data-status="queued"]) .note-main')], wait: 400, report: `[document.querySelectorAll(".user.pending").length, document.querySelector(".note-view .note-status").textContent]` },
  { name: "cancel", mock: "busy", run: [click('.note:has(.badge[data-status="queued"]) .note-main'), pause(300), click(".note-cancel")], wait: 300, report: `document.querySelector(".note-view .note-status").textContent` },
  {
    name: "drop",
    mock: "review",
    run: [`(() => { const dt = new DataTransfer(); dt.items.add(new File(["x"], "a.png", { type: "image/png" })); document.querySelector(".composer-box").dispatchEvent(new DragEvent("dragenter", { dataTransfer: dt, bubbles: true, cancelable: true })) })()`],
  },
  { name: "tool-failed", mock: "review", run: [`[...document.querySelectorAll(".tool")].find((t) => t.textContent.includes("lint")).scrollIntoView({ block: "center" })`], wait: 300 },
  { name: "lightbox", mock: "review", run: [click(".thumbs .thumb")], wait: 500 },
  // The page before and after a note's turn (compare.tsx): the line to scrub, and what changed.
  { name: "compare", mock: "review", run: [`window.__mock.openNote("n3")`, pause(300), click(".note-compare")], wait: 600 },
  // Takes: a failed one says why in the row; each take's conversation opens from it, to read.
  { name: "takes", mock: "takes", report: `document.querySelector(".takes-why")?.textContent + " | " + document.querySelectorAll(".takes-talk").length + " conversations"` },
  { name: "takes-talk", mock: "takes", run: [`document.querySelectorAll(".takes-talk")[2].click()`], wait: 600, report: `[document.querySelector("dialog.take-talk[open] h2")?.textContent, document.querySelector(".take-talk-why")?.textContent, document.querySelectorAll(".take-talk .msg").length + " messages", document.querySelector(".take-talk .turn-head")?.textContent].join(" | ")` },
  // The same from the chat: at the end of the turn that answered note 3 (its pictures are there), and nowhere else.
  { name: "compare-chat", mock: "honest", query: "&agent=opencode", run: [`document.querySelector(".transcript").scrollTop = 0`, pause(200), click(".turn-compare")], wait: 600, report: `document.querySelectorAll(".turn-compare").length + " in the chat, after " + document.querySelector(".turn-compare").closest("[data-item]").dataset.item + "; compare open: " + !!document.querySelector("dialog[open] .compare-head")` },
  { name: "compare-changes", mock: "review", run: [`window.__mock.openNote("n3")`, pause(300), click(".note-compare"), pause(400), `document.querySelectorAll(".compare-modes button")[2].click()`], wait: 800, report: `[document.querySelector(".compare-share")?.textContent, ...[".compare-head", ".compare-share", ".compare-room", ".compare-stack"].map((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? s + " " + Math.round(r.y) + "+" + Math.round(r.height) : s })].join(" | ")` },
  // The board (board.tsx) as the window draws it: heads and boxes; the live pages are main's views.
  { name: "board", mock: "review", run: [`window.dispatchEvent(new KeyboardEvent("keydown", { key: "B", code: "KeyB", ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))`], wait: 500 },
  { name: "note-flash", mock: "review", run: [`window.__mock.focusNote("n2")`], wait: 500 },
  // Canvas notes in the list: one with the reviewer's words (its pin clicked, so its edits are
  // listed under it), one named by its edits.
  { name: "canvas", mock: "canvas", run: [`window.__mock.focusNote("n5")`], wait: 1200 },
  // The flow map (flow.tsx): existing flow with pictures and findings, new flow with sketches and
  // questions, mapping in progress with a chat permission waiting, stopped before a risky click,
  // and a narrow window respecting the 420px minimum page width.
  { name: "flow", mock: "flow", wait: 600 },
  { name: "flow-new", mock: "flow-new", wait: 600 },
  { name: "flow-working", mock: "flow-working", wait: 600 },
  { name: "flow-stopped", mock: "flow-stopped", wait: 600 },
  { name: "flow-narrow", mock: "flow", size: [900, 720], wait: 600 },
  { name: "stress", mock: "stress", until: "window.__stress", report: "window.__stress" },
  { name: "stress-code", mock: "stress-code", until: "window.__stress", report: "window.__stress" },
]

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Each shot closes its window; the default would quit the app with the first one.
app.on("window-all-closed", () => {})

app.whenReady().then(async () => {
  await heavyLock("screenshots")
  fs.mkdirSync(out, { recursive: true })
  const only = process.argv.slice(2).filter((a) => !a.startsWith("-") && !a.endsWith("shot.mjs"))
  const shots = only.length ? SHOTS.filter((s) => only.includes(s.name)) : SHOTS
  let failed = 0
  for (const theme of ["light", "dark"]) {
    nativeTheme.themeSource = theme
    for (const shot of shots) {
      const [width, height] = shot.size ?? [1440, 900]
      // Offscreen, and sized after creation: under the headless platform a plain window is 1x1
      // and has no surface to capture; an offscreen one renders at the content size it is given.
      const win = new BrowserWindow({ width, height, show: false, webPreferences: { offscreen: true } })
      win.setContentSize(width, height)
      // The window remembers panel width and what is collapsed; every shot starts from defaults.
      await win.webContents.session.clearStorageData({ storages: ["localstorage"] })
      const errors = []
      win.webContents.on("console-message", (e) => {
        if (e.level === "error" || e.level === "warning") errors.push(e.message)
      })
      try {
        await win.loadFile(page, { search: `mock=${shot.mock}${shot.query ?? ""}` })
        if (shot.report) {
          // Counted from here on, which is before the mock starts its stress run.
          win.webContents.debugger.attach()
          await win.webContents.debugger.sendCommand("Performance.enable")
          // (A window that is not shown has not the keys: said to have them, for a ring to be drawn.)
          if (shot.focused) await win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true })
        }
        await sleep(400)
        for (const js of shot.run ?? []) await win.webContents.executeJavaScript(js)
        if (shot.until) {
          for (let i = 0; i < 300 && !(await win.webContents.executeJavaScript(`!!(${shot.until})`)); i++) await sleep(100)
        }
        await sleep(shot.wait ?? 400)
        const image = await win.webContents.capturePage()
        const file = path.join(out, `${shot.name}-${theme}.png`)
        fs.writeFileSync(file, image.toPNG())
        const size = image.getSize()
        console.log(`${file}  ${size.width}x${size.height}`)
        if (shot.report) {
          console.log(`  ${shot.name}:`, JSON.stringify(await win.webContents.executeJavaScript(shot.report)))
          // What the renderer's main thread spent during the run, from the debugger.
          const { metrics } = await win.webContents.debugger.sendCommand("Performance.getMetrics")
          const ms = (name) => Math.round(metrics.find((m) => m.name === name).value * 1000)
          console.log(`  renderer main thread: task ${ms("TaskDuration")} ms, script ${ms("ScriptDuration")} ms, layout ${ms("LayoutDuration")} ms, style ${ms("RecalcStyleDuration")} ms`)
        }
        // The page's box as last told to main, to compare with the picture.
        const bounds = await win.webContents.executeJavaScript(`JSON.stringify(window.__mock?.calls.at(-1) ?? null)`)
        console.log(`  page bounds: ${bounds}`)
      } catch (err) {
        failed++
        console.error(`${shot.name}-${theme}: ${err.message}`)
      }
      for (const e of errors) console.error(`  [console] ${e}`), failed++
      win.destroy()
    }
  }
  app.exit(failed ? 1 : 0)
})
