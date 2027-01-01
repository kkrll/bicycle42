// Sample flows and synthetic page screenshots for mock.ts (trimmed from the delete and share
// examples so /flow can be exercised and screenshotted without an agent).
import type { Flow, FlowPicture, FlowState } from "../shared/flow"
import { flowChanges, readFlow } from "../shared/flow"

export const FLOW_DELETE: Flow = readFlow({
  title: "Delete an account today",
  mode: "now",
  summary:
    "Deleting takes two presses in the account menu, behind More, and then everything stored on the server goes at once; the open room stays on screen. It only works within a day of signing in, and a paid plan is not cancelled with it.",
  steps: [
    {
      id: "room",
      title: "Signed in, at the room",
      kind: "screen",
      state: "exists",
      side: false,
      what: "The user's initial sits at the foot of the left rail; on a phone the account is in the top bar's Menu, under the user's name.",
      sure: true,
      code: [
        { file: "src/ui/NavRail/index.tsx", line: 451 },
        { file: "src/ui/NavRail/index.tsx", line: 255 },
      ],
      screen: { path: "/", needs: "signed in, a window at least 1024px wide", look: "Account", clicks: [], risky: false },
    },
    {
      id: "account-menu",
      title: "Account menu",
      kind: "screen",
      state: "exists",
      side: false,
      what: "A card with the name, email, credit and plan opens; deleting is not shown, only a last row called More.",
      sure: true,
      code: [
        { file: "src/ui/NavRail/index.tsx", line: 459 },
        { file: "src/ui/NavRail/index.tsx", line: 540 },
      ],
      screen: { path: "/", needs: "signed in, a window at least 1024px wide", look: "More", clicks: ["Account"], risky: false },
    },
    {
      id: "more-open",
      title: "More: delete or sign out",
      kind: "screen",
      state: "exists",
      side: false,
      what: "Delete account and Sign out appear above the More row, which now reads Less.",
      sure: true,
      code: [{ file: "src/ui/NavRail/index.tsx", line: 517 }],
      screen: { path: "/", needs: "signed in, a window at least 1024px wide", look: "Delete account", clicks: ["Account", "More"], risky: false },
    },
    {
      id: "armed",
      title: "Asked to confirm",
      kind: "screen",
      state: "exists",
      side: false,
      what: "The same row turns into a red Delete for good, with a note that the account and everything stored with it goes and cannot be undone.",
      sure: true,
      code: [
        { file: "src/ui/NavRail/index.tsx", line: 525 },
        { file: "src/ui/NavRail/index.tsx", line: 529 },
      ],
      screen: {
        path: "/",
        needs: "signed in, a window at least 1024px wide",
        look: "Delete for good",
        clicks: ["Account", "More", "Delete account"],
        risky: false,
      },
    },
    {
      id: "recent",
      title: "Signed in within a day?",
      kind: "choice",
      state: "exists",
      side: false,
      what: "The server deletes only if this sign-in is less than 24 hours old, the sign-in library's default, which the app does not change.",
      sure: true,
      code: [{ file: "server/src/auth.ts", line: 34 }],
    },
    {
      id: "removed",
      title: "Everything stored is deleted",
      kind: "system",
      state: "exists",
      side: false,
      what: "The account goes with its sign-ins on all devices, projects and their history, credit, plan record and renders; only a scrambled mark that this email had its free credit stays.",
      sure: true,
      code: [
        { file: "server/src/auth.ts", line: 37 },
        { file: "server/src/renders.ts", line: 137 },
      ],
    },
    {
      id: "signed-out",
      title: "Signed out, room still open",
      kind: "screen",
      state: "exists",
      side: false,
      what: "The menu goes and the initial becomes a Sign in key; the open room stays as an unsaved one, and nothing says the account was deleted.",
      sure: true,
      code: [
        { file: "src/state/account.ts", line: 108 },
        { file: "src/ui/NavRail/index.tsx", line: 437 },
      ],
      screen: { path: "/", needs: "signed out, a room drawn, a window at least 1024px wide", look: "Sign in", clicks: [], risky: false },
    },
    {
      id: "too-old",
      title: "Refused: sign in again",
      kind: "screen",
      state: "exists",
      side: true,
      what: "Nothing is deleted; a red line in the menu says the session expired and to re-authenticate, with no button for it, so the user has to sign out and back in.",
      sure: true,
      code: [
        { file: "src/ui/NavRail/index.tsx", line: 538 },
        { file: "src/lib/account.ts", line: 67 },
      ],
      screen: {
        path: "/",
        needs: "signed in MORE than 24 hours ago (otherwise the last click really deletes the account)",
        look: "Session expired",
        clicks: ["Account", "More", "Delete account", "Delete for good"],
        risky: true,
      },
    },
    {
      id: "stuck",
      title: "No network: menu stuck",
      kind: "screen",
      state: "exists",
      side: true,
      what: "The request never leaves, no error is shown, and Delete for good and Sign out stay greyed out until the page is reloaded.",
      sure: true,
      code: [
        { file: "src/ui/NavRail/index.tsx", line: 411 },
        { file: "src/lib/account.ts", line: 66 },
      ],
      screen: {
        path: "/",
        needs: "signed in, the network turned OFF after the page has loaded",
        look: "Delete for good",
        clicks: ["Account", "More", "Delete account", "Delete for good"],
        risky: true,
      },
    },
    {
      id: "plan-runs-on",
      title: "Paid plan keeps running",
      kind: "end",
      state: "exists",
      side: true,
      what: "Nothing tells Polar, the payment service, to stop, so the plan should go on being charged while the app ignores every message about it.",
      sure: false,
      code: [
        { file: "server/src/auth.ts", line: 39 },
        { file: "server/src/billing.ts", line: 171 },
      ],
    },
  ],
  links: [
    { from: "room", to: "account-menu", label: "clicks their initial" },
    { from: "account-menu", to: "more-open", label: "clicks More" },
    { from: "more-open", to: "armed", label: "clicks Delete account" },
    { from: "armed", to: "recent", label: "clicks Delete for good" },
    { from: "armed", to: "room", label: "Escape or clicks away" },
    { from: "armed", to: "stuck", label: "no network" },
    { from: "recent", to: "removed", label: "yes" },
    { from: "recent", to: "too-old", label: "no" },
    { from: "too-old", to: "room", label: "signs out, in again" },
    { from: "stuck", to: "room", label: "reloads, back online" },
    { from: "removed", to: "signed-out", label: "" },
    { from: "removed", to: "plan-runs-on", label: "had a paid plan" },
  ],
  questions: [],
  findings: [
    "A paid plan is not cancelled: deletion only clears the render images besides the database (server/src/auth.ts:39), later payment messages are dropped (server/src/billing.ts:171), and the warning does not mention the plan (src/ui/NavRail/index.tsx:529).",
    "With no network the delete request throws and nothing catches it, so the menu's buttons stay disabled with no message until a reload (src/ui/NavRail/index.tsx:411).",
    "Anyone signed in for more than a day learns only after the second press that they must sign in again, in the library's own words and with no button to do it (src/ui/NavRail/index.tsx:538).",
    "Renders still waiting to upload stay in this browser's storage after deletion, marked with the deleted account and never shown again (src/state/visualise.ts:291).",
  ],
})

export const FLOW_SHARE: Flow = readFlow({
  title: "Share a project",
  mode: "new",
  summary:
    "Today Link copies a frozen copy of the room, packed into the address. In this flow a saved project gets a page of its own instead: anyone with its link can look, it follows your edits, and you can switch it off. Visitors change nothing in your project; they make a copy.",
  steps: [
    {
      id: "room",
      title: "Your room",
      kind: "screen",
      state: "exists",
      side: false,
      what: "The open project, with Link first among the ways out of the app at the top right; on a phone it is under Menu, then Share.",
      sure: true,
      code: [
        { file: "src/ui/Canvas/index.tsx", line: 4373 },
        { file: "src/ui/NavRail/index.tsx", line: 147 },
      ],
      screen: { path: "/", needs: "signed in, a saved project open", look: "Link", clicks: [], risky: false },
      sketch: [],
    },
    {
      id: "share-card",
      title: "Share card",
      kind: "screen",
      state: "changed",
      side: false,
      what: "Link now opens a card under the key, like the 3D model one, instead of copying at once; the frozen copy stays as the second choice.",
      sure: true,
      code: [
        { file: "src/ui/Canvas/index.tsx", line: 3566 },
        { file: "src/ui/Canvas/index.tsx", line: 4413 },
      ],
      screen: { path: "/", needs: "signed in, a saved project open", look: "Link", clicks: [], risky: false },
      sketch: [
        "Heading: Share this project",
        "Text: Anyone with the link can look. Only you can edit.",
        "Button: Create link",
        "Button: Copy this moment (a link that never changes)",
        "Error line: The link could not be made. Try again",
      ],
    },
    {
      id: "sharing-on",
      title: "Sharing is on",
      kind: "screen",
      state: "new",
      side: false,
      what: "The link is made and copied, and the card keeps it there to copy again or to switch off.",
      sure: true,
      code: [
        { file: "server/src/projects.ts", line: 47 },
        { file: "server/src/db/schema.ts", line: 59 },
      ],
      sketch: [
        "Heading: Sharing is on",
        "Field: the link, read only",
        "Button: Copy link (answers Copied)",
        "Button: See it as a visitor",
        "Text: The page follows your edits",
        "Button: Stop sharing",
      ],
    },
    {
      id: "edits-follow",
      title: "Your edits reach the page",
      kind: "system",
      state: "new",
      side: false,
      what: "Autosave works as now, and the shared page shows the last saved room whenever it is opened or reloaded.",
      sure: true,
      code: [
        { file: "src/state/projects.ts", line: 102 },
        { file: "server/src/projects.ts", line: 99 },
      ],
    },
    {
      id: "visitor-page",
      title: "Visitor sees the room",
      kind: "screen",
      state: "new",
      side: false,
      what: "The link opens the project to look at, with no account needed: turn it, walk through it, go from room to room, but change nothing.",
      sure: true,
      code: [
        { file: "src/main.tsx", line: 30 },
        { file: "server/src/app.ts", line: 34 },
      ],
      sketch: [
        "Heading: the project's name",
        "Text: Shared with you, to look at",
        "Picture: the room, to turn and zoom",
        "Button: Walk through",
        "Button: Make a copy",
      ],
    },
    {
      id: "copy",
      title: "The copy is theirs",
      kind: "end",
      state: "new",
      side: false,
      what: "The copy opens in the editor: a new project if they are signed in, otherwise a room in this browser, with their earlier room kept in History.",
      sure: true,
      code: [{ file: "src/state/projects.ts", line: 117 }],
    },
    {
      id: "sign-in",
      title: "Sign in to share",
      kind: "screen",
      state: "changed",
      side: true,
      what: "Signed out there is no project to share, so the card offers Sign in, and the frozen copy still works without an account.",
      sure: true,
      code: [{ file: "src/lib/account.ts", line: 51 }],
      screen: { path: "/", needs: "signed out, first visit in this browser", look: "Link", clicks: ["Go on with this example"], risky: false },
      sketch: [
        "Heading: Share this project",
        "Text: Sign in to share a page that follows your edits.",
        "Button: Sign in",
        "Button: Copy this moment",
      ],
    },
    {
      id: "keep-room",
      title: "Keep the room first",
      kind: "screen",
      state: "exists",
      side: true,
      what: "A room that is not a project yet waits in Projects as “This room”; pressing it saves it to the account.",
      sure: true,
      code: [{ file: "src/ui/ProjectsPanel/index.tsx", line: 167 }],
      screen: { path: "/", needs: "signed in, the open room not saved as a project", look: "Keep it", clicks: ["Home"], risky: false },
      sketch: [],
    },
    {
      id: "stop",
      title: "Stop sharing",
      kind: "screen",
      state: "new",
      side: true,
      what: "The first press says what will happen and the second does it, as deleting a project works now.",
      sure: true,
      code: [{ file: "src/ui/ProjectsPanel/index.tsx", line: 227 }],
      sketch: [
        "Text: The link stops working for everyone. Copies people made stay theirs.",
        "Button: Press again to stop",
      ],
    },
    {
      id: "link-off",
      title: "Link no longer works",
      kind: "screen",
      state: "new",
      side: true,
      what: "A link that was switched off, mistyped, or whose project was deleted gives one and the same answer, so it does not reveal which.",
      sure: true,
      code: [{ file: "server/src/projects.ts", line: 82 }],
      sketch: [
        "Heading: This room is not shared any more",
        "Text: Ask whoever sent it for a new link.",
        "Button: Open the app",
      ],
    },
  ],
  links: [
    { from: "room", to: "share-card", label: "presses Link" },
    { from: "share-card", to: "sharing-on", label: "Create link" },
    { from: "sharing-on", to: "visitor-page", label: "sends the link" },
    { from: "sharing-on", to: "edits-follow", label: "keeps editing" },
    { from: "edits-follow", to: "visitor-page", label: "visitor opens or reloads" },
    { from: "visitor-page", to: "copy", label: "Make a copy" },
    { from: "room", to: "sign-in", label: "Link, signed out" },
    { from: "room", to: "keep-room", label: "Link, not a project" },
    { from: "sign-in", to: "keep-room", label: "signs in with Google" },
    { from: "keep-room", to: "share-card", label: "keeps it, presses Link" },
    { from: "sharing-on", to: "stop", label: "Stop sharing" },
    { from: "stop", to: "share-card", label: "presses again" },
    { from: "stop", to: "link-off", label: "visitor opens old link" },
  ],
  questions: [
    "Is sharing only for looking, as drawn, or should invited people edit the same project? Two people editing is much larger.",
    "Should the page follow your edits, as drawn, or show the room as it was until you press Update?",
    "May every visitor make a copy, or should you be able to turn that off? And should the page show your name?",
    "Should the link show a picture of the room when pasted in a chat from the first version?",
  ],
  findings: [],
})

const LOOKS: Record<string, { x: number; y: number; width: number; height: number }> = {
  room: { x: 16, y: 734, width: 42, height: 42 },
  "account-menu": { x: 76, y: 696, width: 236, height: 34 },
  "more-open": { x: 76, y: 632, width: 236, height: 34 },
  armed: { x: 76, y: 632, width: 236, height: 36 },
  "signed-out": { x: 16, y: 734, width: 48, height: 42 },
  "share-card": { x: 1096, y: 18, width: 82, height: 36 },
  "sign-in": { x: 1096, y: 18, width: 82, height: 36 },
  "keep-room": { x: 112, y: 158, width: 210, height: 36 },
}

const PIC_META = (id: string, taken = 1): FlowPicture => ({
  width: 1280,
  height: 800,
  ...(LOOKS[id] ? { look: LOOKS[id] } : {}),
  taken,
})

/** Synthetic 1280x800 page picture as an SVG data URI, drawn so `look` crops land cleanly on the
 *  named control in every mock step. */
export function mockFlowPicture(stepId: string, mode: "now" | "new"): string {
  const bg = "#f6f5f2"
  const rail = "#ffffff"
  const line = "#e2e0da"
  const ink = "#18181b"
  const muted = "#6f6e69"
  const danger = "#c81e1e"

  const baseRoom = `
    <rect width="1280" height="800" fill="${bg}"/>
    <rect x="0" y="0" width="72" height="800" fill="${rail}" stroke="${line}" stroke-width="1"/>
    <rect x="18" y="20" width="36" height="36" rx="8" fill="#eceae4"/>
    <rect x="18" y="72" width="36" height="36" rx="8" fill="#f3f2ee"/>
    <rect x="18" y="120" width="36" height="36" rx="8" fill="#f3f2ee"/>
    <rect x="260" y="130" width="780" height="520" rx="14" fill="#ffffff" stroke="${line}" stroke-width="2"/>
    <rect x="300" y="180" width="420" height="290" fill="#eef1eb" stroke="#b9c2b0" stroke-width="2"/>
    <rect x="720" y="180" width="270" height="290" fill="#f4efe6" stroke="#c8beae" stroke-width="2"/>
    <rect x="300" y="470" width="690" height="140" fill="#f7f6f2" stroke="${line}" stroke-width="2"/>
    <text x="330" y="230" font-family="system-ui, sans-serif" font-size="18" fill="${muted}">Living room · 4.8 × 3.9 m</text>
    <text x="748" y="230" font-family="system-ui, sans-serif" font-size="18" fill="${muted}">Kitchen</text>
    <rect x="1096" y="18" width="82" height="36" rx="8" fill="#ffffff" stroke="${line}" stroke-width="1.5"/>
    <text x="1122" y="41" font-family="system-ui, sans-serif" font-size="15" font-weight="600" fill="${ink}">Link</text>
    <rect x="1188" y="18" width="72" height="36" rx="8" fill="${ink}"/>
    <text x="1205" y="41" font-family="system-ui, sans-serif" font-size="15" font-weight="600" fill="#ffffff">Export</text>
  `

  let extra = ""
  if (stepId === "signed-out") {
    extra = `
      <rect x="12" y="734" width="48" height="42" rx="8" fill="${ink}"/>
      <text x="19" y="760" font-family="system-ui, sans-serif" font-size="12" font-weight="600" fill="#ffffff">Sign in</text>
    `
  } else {
    extra = `
      <circle cx="36" cy="755" r="19" fill="${ink}"/>
      <text x="30" y="761" font-family="system-ui, sans-serif" font-size="16" font-weight="600" fill="#ffffff">K</text>
    `
  }

  if (stepId === "account-menu") {
    extra += `
      <rect x="68" y="544" width="252" height="202" rx="12" fill="#ffffff" stroke="${line}" stroke-width="1.5"/>
      <text x="86" y="576" font-family="system-ui, sans-serif" font-size="16" font-weight="600" fill="${ink}">Kiryl K.</text>
      <text x="86" y="598" font-family="system-ui, sans-serif" font-size="13" fill="${muted}">kiryl@example.com</text>
      <line x1="68" y1="616" x2="320" y2="616" stroke="${line}"/>
      <text x="86" y="644" font-family="system-ui, sans-serif" font-size="14" fill="${ink}">Pro plan · 42 credits</text>
      <text x="86" y="674" font-family="system-ui, sans-serif" font-size="14" fill="${ink}">Manage billing</text>
      <line x1="68" y1="690" x2="320" y2="690" stroke="${line}"/>
      <rect x="76" y="698" width="236" height="34" rx="6" fill="#f3f2ee"/>
      <text x="88" y="720" font-family="system-ui, sans-serif" font-size="14" font-weight="500" fill="${ink}">More</text>
    `
  } else if (stepId === "more-open") {
    extra += `
      <rect x="68" y="512" width="252" height="234" rx="12" fill="#ffffff" stroke="${line}" stroke-width="1.5"/>
      <text x="86" y="544" font-family="system-ui, sans-serif" font-size="16" font-weight="600" fill="${ink}">Kiryl K.</text>
      <text x="86" y="566" font-family="system-ui, sans-serif" font-size="13" fill="${muted}">Pro plan · 42 credits</text>
      <line x1="68" y1="584" x2="320" y2="584" stroke="${line}"/>
      <text x="88" y="612" font-family="system-ui, sans-serif" font-size="14" fill="${ink}">Sign out</text>
      <rect x="76" y="632" width="236" height="34" rx="6" fill="#fef2f2"/>
      <text x="88" y="654" font-family="system-ui, sans-serif" font-size="14" font-weight="500" fill="${danger}">Delete account</text>
      <line x1="68" y1="686" x2="320" y2="686" stroke="${line}"/>
      <text x="88" y="716" font-family="system-ui, sans-serif" font-size="14" fill="${muted}">Less</text>
    `
  } else if (stepId === "armed") {
    extra += `
      <rect x="68" y="512" width="252" height="234" rx="12" fill="#ffffff" stroke="${line}" stroke-width="1.5"/>
      <text x="86" y="544" font-family="system-ui, sans-serif" font-size="15" font-weight="600" fill="${ink}">Delete everything?</text>
      <text x="86" y="568" font-family="system-ui, sans-serif" font-size="12" fill="${muted}">Your account and saved rooms</text>
      <text x="86" y="586" font-family="system-ui, sans-serif" font-size="12" fill="${muted}">are removed and cannot return.</text>
      <rect x="76" y="632" width="236" height="36" rx="6" fill="${danger}"/>
      <text x="136" y="655" font-family="system-ui, sans-serif" font-size="14" font-weight="600" fill="#ffffff">Delete for good</text>
      <text x="88" y="716" font-family="system-ui, sans-serif" font-size="14" fill="${muted}">Cancel</text>
    `
  } else if (stepId === "keep-room") {
    extra += `
      <rect x="92" y="74" width="320" height="260" rx="12" fill="#ffffff" stroke="${line}" stroke-width="1.5"/>
      <text x="112" y="108" font-family="system-ui, sans-serif" font-size="16" font-weight="600" fill="${ink}">Projects</text>
      <text x="112" y="138" font-family="system-ui, sans-serif" font-size="13" fill="${muted}">This room · Not saved yet</text>
      <rect x="112" y="158" width="210" height="36" rx="6" fill="${ink}"/>
      <text x="128" y="181" font-family="system-ui, sans-serif" font-size="14" font-weight="500" fill="#ffffff">Not saved to your account. Keep it</text>
      <line x1="92" y1="214" x2="412" y2="214" stroke="${line}"/>
      <text x="112" y="246" font-family="system-ui, sans-serif" font-size="14" fill="${ink}">Studio loft · edited 2h ago</text>
      <text x="112" y="282" font-family="system-ui, sans-serif" font-size="14" fill="${ink}">Kitchen remodel · edited 3d ago</text>
    `
  } else if (mode === "new" && (stepId === "room" || stepId === "share-card" || stepId === "sign-in")) {
    extra += `
      <rect x="1096" y="18" width="82" height="36" rx="8" fill="#eceae4" stroke="${ink}" stroke-width="1.5"/>
      <text x="1122" y="41" font-family="system-ui, sans-serif" font-size="15" font-weight="600" fill="${ink}">Link</text>
    `
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800">${baseRoom}${extra}</svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}

export function initialMockFlow(scenario: "flow" | "flow-new" | "flow-working" | "flow-stopped", empty = false): {
  state: FlowState
  baseline: Flow
} {
  if (scenario === "flow-new") {
    const flow = structuredClone(FLOW_SHARE)
    const pictures: Record<string, FlowPicture> = {
      room: PIC_META("room"),
      "share-card": PIC_META("share-card"),
      "sign-in": PIC_META("sign-in"),
      "keep-room": PIC_META("keep-room"),
    }
    return {
      baseline: structuredClone(FLOW_SHARE),
      state: {
        id: "flow-share",
        open: true,
        ask: "design how sharing a project with a live link should work",
        flow,
        changes: flowChanges(FLOW_SHARE, flow),
        undo: false,
        redo: false,
        pictures,
        shown: { step: "sharing-on", state: "still" },
      },
    }
  }

  const flow = structuredClone(FLOW_DELETE)
  const pictures: Record<string, FlowPicture> = {
    room: PIC_META("room"),
    "account-menu": PIC_META("account-menu"),
    "more-open": PIC_META("more-open"),
    armed: PIC_META("armed"),
    "signed-out": PIC_META("signed-out"),
  }

  if (scenario === "flow-working") {
    return {
      baseline: structuredClone(FLOW_DELETE),
      state: {
        id: "flow-working",
        open: true,
        ask: "show me how account deletion works now",
        ...(empty ? {} : { flow }),
        work: "mapping",
        changes: [],
        undo: false,
        redo: false,
        pictures: empty ? {} : pictures,
        ...(empty ? {} : { shown: { step: "account-menu", state: "there" } }),
      },
    }
  }

  if (scenario === "flow-stopped") {
    return {
      baseline: structuredClone(FLOW_DELETE),
      state: {
        id: "flow-stopped",
        open: true,
        ask: "show me how account deletion works now",
        flow,
        changes: [],
        undo: false,
        redo: false,
        pictures,
        shown: { step: "too-old", state: "stopped", next: "Delete for good" },
      },
    }
  }

  return {
    baseline: structuredClone(FLOW_DELETE),
    state: {
      id: "flow-delete",
      open: true,
      ask: "show me how account deletion works now",
      flow,
      changes: [],
      undo: false,
      redo: false,
      pictures,
      shown: { step: "armed", state: "there" },
    },
  }
}
