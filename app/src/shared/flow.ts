// A flow: a process of the site under review (deleting an account, sharing a project) as a map of
// steps. The agent writes it (b42.flow.set in Code Mode), the reviewer edits it, and "Build" asks
// the agent for what is different. Pure: what main (main/flow.ts) and the window
// (renderer/flow.tsx) both go by.
//
// The agent says what the steps are and how they follow; where they are drawn is the window's
// (renderer/flow-layout.ts), or the reviewer's once they drag one (`at`). `at` is never the
// agent's, and stays with its step when the agent sends the map again.

/** A screen of the app as it is now: where it is, and how to come to it from there. */
export type FlowScreen = {
  /** The address, from the site's root: "/settings?tab=team". */
  path: string
  /** What must be true first, for a person: "signed in, a saved project". "" for nothing. */
  needs: string
  /** Labels to press, in order, once the page is at `path`. */
  clicks: string[]
  /** The last click changes, sends or deletes something for real: the agent's word, on top of
   *  the app's own (riskyClick). */
  risky: boolean
  /** The visible text or aria-label of the one element the step is about. "" for none. */
  look: string
}
export type FlowStep = {
  id: string
  title: string
  kind: "screen" | "system" | "choice" | "end"
  /** As the app is now, or as the flow wants it: to be changed, or to be made. */
  state: "exists" | "changed" | "new"
  /** Not on the main path: an error, a cancel, an edge case. */
  side: boolean
  what: string
  /** False: the agent could not confirm it in the code. */
  sure: boolean
  code: Array<{ file: string; line: number }>
  /** Of a screen that is there already ("exists" or "changed"). */
  screen?: FlowScreen
  /** A new screen's parts, top to bottom, or what is added to a changed one: "Heading: …",
   *  "Text: …", "Field: …", "Button: …", "Picture: …". */
  sketch: string[]
  /** Where the reviewer put it, in the map's own space. */
  at?: { x: number; y: number }
}
export type FlowLink = { from: string; to: string; label: string }
export type Flow = {
  title: string
  /** How it works today, or a flow being designed. */
  mode: "now" | "new"
  summary: string
  steps: FlowStep[]
  links: FlowLink[]
  /** What only the reviewer can decide. */
  questions: string[]
  /** What looks wrong in the flow as it is, each with file:line. */
  findings: string[]
}

/** A step's picture, as it was taken: the page's size in CSS px then, and where `look` was. */
export type FlowPicture = { width: number; height: number; look?: { x: number; y: number; width: number; height: number }; taken: number }

/** What the window is told of the project's flow. */
export type FlowState = {
  /** New with each /flow: the window keys its canvas on it. */
  id: string
  /** The map is shown where the conversation is. */
  open: boolean
  /** What was asked for. */
  ask: string
  /** Absent until the agent has sent the first one. */
  flow?: Flow
  /** A message about the map is with the agent: it is being drawn or changed, or built. Until it
   *  is done the reviewer can move steps and look at them, and change nothing else. */
  work?: "mapping" | "building"
  /** The agent was done, or stopped, without a map: one sentence. */
  error?: string
  /** What Build would ask for (flowChanges), one line each. */
  changes: string[]
  /** There is an edit, or a map of the agent's, to take back (undoFlow)… */
  undo: boolean
  /** …and one taken back to have again (redoFlow). */
  redo: boolean
  /** Build is done, and nothing was done to the map since. What is left of it is in `changes`. */
  built?: true
  /** By step. */
  pictures: Record<string, FlowPicture>
  /** The step picked, and how the page is coming to it. "stopped": `next` is a click the app does
   *  not press by itself (risky). "lost": it could not get there; `say` is why. "still": a step
   *  with no page to go to. */
  shown?: { step: string; state: "walking" | "there" | "stopped" | "lost" | "still"; say?: string; next?: string }
  /** Going through the steps for their pictures. */
  picturing?: { done: number; total: number }
}

export type FlowEdit =
  | { op: "title"; step: string; title: string }
  | { op: "what"; step: string; what: string }
  /** A step to be made, after `after`; `id` is the window's. */
  | { op: "add"; after: string; id: string; title: string }
  | { op: "remove"; step: string }
  | { op: "move"; step: string; at: { x: number; y: number } }
  /** Every step back where the window lays it out. */
  | { op: "tidy" }

export const FLOW_STEPS_MAX = 24
const LINKS_MAX = 80
/** How wide the page beside the map is laid out at least (CSS px): past the width (1024) most
 *  sites keep their desktop layout for, and no more, so that it stays readable drawn smaller. */
export const FLOW_PAGE_WIDTH = 1120
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/
/** Half the canvas's side: a step dragged further is not. */
const FAR = 20_000

/** Words on what a press does that the app never does by itself: it deletes, pays, sends, saves,
 *  or signs out. By the label, whatever the agent says of it, so it errs on the side of stopping:
 *  one word of the reviewer's is the price of it. In English, and the plainest of the same in the
 *  languages sites are most often in; what has no word in it at all (×, an icon) is not known. */
const RISKY = new RegExp(
  `(?<!\\p{L})(${[
    "(delet|remov|eras|destroy|discard|reset|clear|revok|archiv|deactivat|purg|wip|terminat|disabl|disconnect|unlink|uninstall|unsubscrib|subscrib|pay|buy|purchas|upgrad|downgrad|donat|transfer|withdraw|refund|send|submit|publish|deploy|invit|confirm|approv|accept|agree)\\p{L}*",
    "cancel (my |the |your )?(plan|subscription|order|account)|clos(e|ing) (my |the |your )?account|order( now)?|check ?out|post|save|create|update|apply|leave|yes|ok(ay)?|sign ?out|log ?out|for good|forever|permanently",
    // (Whole words where a stem is the start of an English one: "pagar" is not "page".)
    "(lösch|entfern|abmeld|bezahl|bestell|absend|bestätig|speicher|kündig)\\p{L}*|zahlen|kaufen|senden",
    "(supprim|effac|achet|envoy|enregistr|déconnect|déconnex|résili)\\p{L}*|payer|valider|confirmer",
    "(elimin|borr)\\p{L}*|pagar?|comprar?e?|enviar?|confirmar?e?|guardar|cerrar sesión|excluir|apagar|salvar?e?|invia|acquista|cancella(re)?|esci|sair",
    "(удал|стер|опла|отправ|подтверд|сохран|видал|надісл)\\p{L}*|купить|купити|выйти|вийти|usuń|zapłać|kup|wyślij|zapisz|wyloguj|potwierdź",
  ].join("|")})(?!\\p{L})|削除|支払|購入|送信|保存|ログアウト|删除|刪除|支付|购买|發送|发送|提交|退出|삭제|결제|구매|보내기|저장|로그아웃`,
  "iu",
)
export const riskyClick = (label: string) => RISKY.test(label) || !/[\p{L}\p{N}]/u.test(label)

/** A link that does something by being opened, by the words of its address. */
const RISKY_ADDRESS = /(?<![a-z])(log[-_]?out|sign[-_]?out|delete|remove|destroy|unsubscribe|revoke|cancel)(?![a-z])/i
export const riskyAddress = (path: string) => RISKY_ADDRESS.test(path)

/** The first click of a screen the app does not press by itself, as an index; -1 when there is none. */
export function stopsAt(screen: FlowScreen): number {
  const i = screen.clicks.findIndex(riskyClick)
  return i >= 0 ? i : screen.risky ? screen.clicks.length - 1 : -1
}

const fail = (what: string): never => {
  throw new Error(`The flow was not taken: ${what}`)
}
const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)
function text(x: unknown, where: string, max: number, empty = false): string {
  if (typeof x !== "string") return fail(`${where} must be text.`)
  const t = x.replace(/\s+/g, " ").trim()
  if (!t && !empty) fail(`${where} is empty.`)
  if (t.length > max) fail(`${where} is ${t.length} characters long; the limit is ${max}.`)
  return t
}
function list<T>(x: unknown, where: string, max: number, each: (x: unknown, where: string) => T): T[] {
  if (x === undefined || x === null) return []
  if (!Array.isArray(x)) return fail(`${where} must be a list.`)
  if (x.length > max) fail(`${where} has ${x.length} items; the limit is ${max}.`)
  return x.map((v, i) => each(v, `${where}[${i}]`))
}
function one<T extends string>(x: unknown, where: string, of: readonly T[], fallback?: T): T {
  if (x === undefined && fallback !== undefined) return fallback
  return of.includes(x as T) ? (x as T) : fail(`${where} must be one of ${of.map((v) => `"${v}"`).join(", ")}.`)
}
/** An address on the site itself: nothing that could lead to another one. */
function sitePath(x: unknown, where: string): string {
  const p = text(x, where, 500)
  const root = "http://site.invalid"
  let to: URL | undefined
  try {
    to = new URL(p, root)
  } catch {
    // (said below)
  }
  // ("/.//other.example" is on the site as it stands, and its path, "//other.example", is not.)
  if (!p.startsWith("/") || to?.origin !== root || to.pathname.startsWith("//")) fail(`${where} must be an address on the site, like "/settings".`)
  return to!.pathname + to!.search + to!.hash
}

/** What the agent sent, checked and copied field by field. Throws a sentence the agent can act on. */
export function readFlow(raw: unknown): Flow {
  if (!isObject(raw)) return fail("it must be an object.")
  const steps = list(raw.steps, "steps", FLOW_STEPS_MAX, (x, where): FlowStep => {
    if (!isObject(x)) return fail(`${where} must be an object.`)
    if (typeof x.id !== "string" || !ID.test(x.id)) fail(`${where}.id must be a short slug, like "account-menu".`)
    const at = `steps "${x.id as string}"`
    const kind = one(x.kind, `${at}.kind`, ["screen", "system", "choice", "end"] as const)
    const state = one(x.state, `${at}.state`, ["exists", "changed", "new"] as const, "exists")
    const s = x.screen
    if (kind === "screen" && state !== "new" && !isObject(s)) fail(`${at} is a screen that is there already, so it needs "screen".`)
    return {
      id: x.id as string,
      title: text(x.title, `${at}.title`, 80),
      kind,
      state,
      side: x.side === true,
      what: text(x.what, `${at}.what`, 600),
      sure: x.sure !== false,
      code: list(x.code, `${at}.code`, 8, (c, w) => {
        if (!isObject(c)) return fail(`${w} must be { file, line }.`)
        return { file: text(c.file, `${w}.file`, 300), line: Number.isInteger(c.line) && (c.line as number) > 0 ? (c.line as number) : fail(`${w}.line must be a line number.`) }
      }),
      ...(kind === "screen" && state !== "new" && isObject(s)
        ? {
            screen: {
              path: sitePath(s.path, `${at}.screen.path`),
              needs: text(s.needs ?? "", `${at}.screen.needs`, 300, true),
              clicks: list(s.clicks, `${at}.screen.clicks`, 12, (c, w) => text(c, w, 120)),
              risky: s.risky === true,
              look: text(s.look ?? "", `${at}.screen.look`, 200, true),
            },
          }
        : {}),
      sketch: list(x.sketch, `${at}.sketch`, 10, (p, w) => text(p, w, 200)),
    }
  })
  if (!steps.length) fail("it has no steps.")
  const ids = new Set<string>()
  for (const s of steps) ids.has(s.id) ? fail(`two steps have the id "${s.id}".`) : ids.add(s.id)
  if (steps.every((s) => s.side)) fail("every step is a side step; the main path has none.")
  const seen = new Set<string>()
  const links = list(raw.links, "links", LINKS_MAX, (x, where): FlowLink => {
    if (!isObject(x)) return fail(`${where} must be { from, to, label }.`)
    for (const end of ["from", "to"] as const) if (!ids.has(x[end] as string)) fail(`${where}.${end} is "${String(x[end])}", and no step has that id.`)
    return { from: x.from as string, to: x.to as string, label: text(x.label ?? "", `${where}.label`, 80, true) }
  }).filter((l) => l.from !== l.to && !seen.has(`${l.from} ${l.to}`) && !!seen.add(`${l.from} ${l.to}`))
  const lines = (x: unknown, where: string) => list(x, where, 8, (v, w) => text(v, w, 600))
  return {
    title: text(raw.title, "title", 80),
    mode: one(raw.mode, "mode", ["now", "new"] as const),
    summary: text(raw.summary ?? "", "summary", 800, true),
    steps,
    links,
    questions: lines(raw.questions, "questions"),
    findings: lines(raw.findings, "findings"),
  }
}

/** A map the agent sent, with each step where the reviewer had put it. */
export function keepPlaces(next: Flow, was: Flow | undefined): Flow {
  const at = new Map(was?.steps.flatMap((s) => (s.at ? [[s.id, s.at] as const] : [])))
  return { ...next, steps: next.steps.map((s) => (at.has(s.id) ? { ...s, at: at.get(s.id)! } : s)) }
}

/** The flow with one edit of the reviewer's; the same object when it changes nothing. Throws a
 *  sentence for the person when it can't be done. */
export function editFlow(flow: Flow, edit: FlowEdit): Flow {
  const words = (x: unknown, max: number) => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, max) : "")
  const change = (id: string, to: (s: FlowStep) => FlowStep): Flow => {
    const steps = flow.steps.map((s) => (s.id === id ? to(s) : s))
    return steps.some((s, i) => s !== flow.steps[i]) ? { ...flow, steps } : flow
  }
  switch (edit?.op) {
    case "title": {
      const title = words(edit.title, 80)
      return title ? change(edit.step, (s) => (s.title === title ? s : { ...s, title, ...(s.what === s.title ? { what: title } : {}) })) : flow
    }
    case "what": {
      const what = words(edit.what, 600)
      return what ? change(edit.step, (s) => (s.what === what ? s : { ...s, what })) : flow
    }
    case "move": {
      const { x, y } = edit.at ?? {}
      if (!Number.isFinite(x) || !Number.isFinite(y)) return flow
      const at = { x: Math.round(Math.min(FAR, Math.max(-FAR, x))), y: Math.round(Math.min(FAR, Math.max(-FAR, y))) }
      return change(edit.step, (s) => (s.at?.x === at.x && s.at.y === at.y ? s : { ...s, at }))
    }
    case "tidy":
      return flow.steps.some((s) => s.at) ? { ...flow, steps: flow.steps.map(({ at: _, ...s }) => s) } : flow
    case "add": {
      const i = flow.steps.findIndex((s) => s.id === edit.after)
      if (i < 0) return flow
      if (flow.steps.length >= FLOW_STEPS_MAX) throw new Error(`A flow has at most ${FLOW_STEPS_MAX} steps.`)
      if (flow.links.length >= LINKS_MAX) throw new Error(`A flow has at most ${LINKS_MAX} links between its steps.`)
      if (!ID.test(edit.id) || flow.steps.some((s) => s.id === edit.id)) throw new Error("That step could not be added. Try again.")
      const after = flow.steps[i]!
      const title = words(edit.title, 80) || "New step"
      const step: FlowStep = { id: edit.id, title, kind: "screen", state: "new", side: after.side, what: title, sure: true, code: [], sketch: [] }
      // On the way to the next step of its own path, when there is one.
      const next = flow.steps.slice(i + 1).find((s) => s.side === after.side && flow.links.some((l) => l.from === after.id && l.to === s.id))
      const links = next
        ? [...flow.links.map((l) => (l.from === after.id && l.to === next.id ? { ...l, to: step.id } : l)), { from: step.id, to: next.id, label: "" }]
        : [...flow.links, { from: after.id, to: step.id, label: "" }]
      return { ...flow, steps: flow.steps.toSpliced(i + 1, 0, step), links }
    }
    case "remove": {
      const gone = flow.steps.find((s) => s.id === edit.step)
      if (!gone) return flow
      const steps = flow.steps.filter((s) => s !== gone)
      if (!steps.some((s) => !s.side)) throw new Error("A flow keeps at least one step on its main path.")
      const links = flow.links.filter((l) => l.from !== gone.id && l.to !== gone.id)
      // What came before it goes on to what came after it, along the main path.
      const onMain = (id: string) => steps.some((s) => s.id === id && !s.side)
      const before = gone.side ? undefined : flow.links.find((l) => l.to === gone.id && onMain(l.from))
      const after = gone.side ? undefined : flow.links.find((l) => l.from === gone.id && onMain(l.to))
      if (before && after && before.from !== after.to && !links.some((l) => l.from === before.from && l.to === after.to)) links.push({ from: before.from, to: after.to, label: before.label })
      // A branch nothing else leads to branches off what came before, or else off what comes after.
      const near = [before?.from, after?.to, ...flow.links.filter((l) => l.to === gone.id && l.from !== gone.id).map((l) => l.from)]
      for (const l of flow.links) {
        const branch = l.from === gone.id && steps.find((s) => s.id === l.to && s.side)
        const from = branch && near.find((id) => id && id !== branch.id)
        if (branch && from && !links.some((x) => x.to === branch.id)) links.push({ ...l, from })
      }
      return { ...flow, steps, links }
    }
    default:
      return flow
  }
}

/** What Build asks for, one line each: how `now` differs from the map as the agent last sent it
 *  (`was`), and its steps that are to be made or changed. Moving a step is no change. */
export function flowChanges(was: Flow, now: Flow): string[] {
  const out: string[] = []
  const quote = (t: string) => `“${t}”`
  for (const s of now.steps) {
    const old = was.steps.find((x) => x.id === s.id)
    if (!old) {
      const from = now.steps.find((x) => now.links.some((l) => l.to === s.id && l.from === x.id))
      out.push(`Add ${quote(s.title)}${from ? ` after ${quote(from.title)}` : ""}${s.what !== s.title ? `: ${s.what}` : ""}`)
      continue
    }
    if (old.title !== s.title) out.push(`${quote(old.title)} becomes ${quote(s.title)}`)
    if (old.what !== s.what) out.push(`${quote(s.title)} is now: ${s.what}`)
    else if (s.state !== "exists") out.push(`${s.state === "new" ? "Build" : "Change"} ${quote(s.title)}: ${s.what}`)
  }
  for (const old of was.steps) if (!now.steps.some((s) => s.id === old.id)) out.push(`Take out ${quote(old.title)}`)
  return out
}
