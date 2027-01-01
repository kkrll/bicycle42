// The flow's shape and edits (shared/flow.ts).
import test from "node:test"
import assert from "node:assert/strict"
import { editFlow, flowChanges, keepPlaces, readFlow, riskyClick, stopsAt, type Flow } from "../src/shared/flow"

const raw = () => ({
  title: "Delete an account",
  mode: "now",
  summary: "Two presses.",
  steps: [
    { id: "room", title: "Your room", kind: "screen", what: "The app.", screen: { path: "/", clicks: [], look: "Account" } },
    { id: "menu", title: "Account menu", kind: "screen", what: "A menu.", code: [{ file: "src/a.tsx", line: 4 }], screen: { path: "/", needs: "signed in", clicks: ["Account"], look: "More" } },
    { id: "offline", title: "No network", kind: "screen", side: true, what: "Stuck.", screen: { path: "/", clicks: ["Account", "Delete for good"], look: "" } },
    { id: "gone", title: "Deleted", kind: "end", what: "All of it.", at: { x: 9, y: 9 } },
  ],
  links: [
    { from: "room", to: "menu", label: "clicks Account" },
    { from: "menu", to: "offline" },
    { from: "menu", to: "gone" },
    { from: "menu", to: "gone", label: "again" },
  ],
})
const flow = (): Flow => readFlow(raw())
const ids = (f: Flow) => f.steps.map((s) => s.id)
const links = (f: Flow) => f.links.map((l) => `${l.from}>${l.to}`)

test("what the agent sends is checked and copied; where steps go is not its to say", () => {
  const f = flow()
  assert.equal(f.steps[3]!.at, undefined)
  assert.equal(f.steps[0]!.state, "exists")
  assert.deepEqual(links(f), ["room>menu", "menu>offline", "menu>gone"])
  const bad = (change: (r: any) => void, says: RegExp) => {
    const r = raw()
    change(r)
    assert.throws(() => readFlow(r), says)
  }
  bad((r) => (r.links[0].to = "nowhere"), /no step has that id/)
  bad((r) => (r.steps[1].id = "room"), /two steps have the id/)
  bad((r) => delete r.steps[0].screen, /needs "screen"/)
  bad((r) => r.steps.forEach((s: any) => (s.side = true)), /main path has none/)
  for (const path of ["https://evil.example/", "//evil.example/x", "/\\evil.example", "/.//evil.example/x", "javascript:alert(1)"]) bad((r) => (r.steps[0].screen.path = path), /address on the site/)
})

test("the app stops before a click that deletes, pays, sends or signs out, whatever the agent says", () => {
  for (const l of ["Delete for good", "Delete account", "Pay €12", "Buy now", "Send invite", "Sign out", "Log out", "Subscribe", "Confirm", "Remove member", "Publish", "Save", "Yes", "Löschen", "Supprimer le compte", "Cerrar sesión", "Удалить", "削除する", "×", "🗑"]) assert.ok(riskyClick(l), l)
  for (const l of ["Account", "More", "Settings", "Home", "Go on with this example", "Next", "Posts", "Resend settings", "Saved rooms", "Projects", "Pages", "Next page", "Kupon", "Environment", "Compress", "Validation", "Guardian", "Salvador"]) assert.ok(!riskyClick(l), l)
  const screen = (clicks: string[], risky = false) => ({ path: "/", needs: "", clicks, risky, look: "" })
  assert.equal(stopsAt(screen(["Account", "Delete account", "Go"])), 1)
  assert.equal(stopsAt(screen(["Konto", "Löschen"], true)), 1)
  assert.equal(stopsAt(screen([], true)), -1)
  assert.equal(stopsAt(screen(["Account"])), -1)
})

test("a step added goes on the path it follows; one removed closes the path behind it", () => {
  const added = editFlow(flow(), { op: "add", after: "room", id: "new-1", title: "Warn" })
  assert.deepEqual(ids(added), ["room", "new-1", "menu", "offline", "gone"])
  assert.deepEqual(links(added), ["room>new-1", "menu>offline", "menu>gone", "new-1>menu"])
  const cut = editFlow(flow(), { op: "remove", step: "menu" })
  // Caught 2027-01-01: its branch was left with nothing leading to it, drawn beside the first step.
  assert.deepEqual(links(cut), ["room>gone", "room>offline"])
  const first = editFlow(flow(), { op: "remove", step: "room" })
  assert.deepEqual(links(first), ["menu>offline", "menu>gone"])
  const back: Flow = { ...flow(), links: [{ from: "room", to: "menu", label: "" }, { from: "room", to: "offline", label: "no" }, { from: "offline", to: "room", label: "retry" }] }
  assert.deepEqual(links(editFlow(back, { op: "remove", step: "room" })), ["menu>offline"])
  const last = editFlow(editFlow(cut, { op: "remove", step: "gone" }), { op: "remove", step: "offline" })
  assert.throws(() => editFlow(last, { op: "remove", step: "room" }), /at least one step/)
})

test("Build asks for what is different, and a move is not", () => {
  const was = flow()
  const moved = editFlow(was, { op: "move", step: "room", at: { x: 10.4, y: 3 } })
  assert.deepEqual(flowChanges(was, moved), [])
  assert.equal(editFlow(was, { op: "title", step: "room", title: "  " }), was)
  const now = editFlow(editFlow(editFlow(moved, { op: "title", step: "room", title: "Home" }), { op: "add", after: "menu", id: "warn", title: "Warn about the plan" }), { op: "remove", step: "offline" })
  assert.deepEqual(flowChanges(was, now), ["“Your room” becomes “Home”", "Add “Warn about the plan” after “Account menu”", "Take out “No network”"])
  assert.deepEqual(keepPlaces(was, now).steps[0]!.at, { x: 10, y: 3 })
  assert.equal(editFlow(now, { op: "tidy" }).steps[0]!.at, undefined)
})
