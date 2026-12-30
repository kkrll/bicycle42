// The page's docks, drawn by the window: edit mode's inspector and motion mode's dock, for the
// ones the overlay was told the window draws (state.review.docks; see Dock in overlay/protocol.ts).
//
// A dock here is a drawing of what the overlay says it shows (dockViews in store.ts) and a source
// of what the reviewer does in it (dockAct): it keeps nothing of the page's itself, so a reload of
// the page or of the window loses nothing. What it is given is the page's own text (a class, a
// keyframe's name): drawn as text, never as markup.
//
// Where it sits is the window's business (app.tsx): under the page, or beside it when the page
// is shown as a phone's. A dock fills the box it is given and scrolls inside it.
//
// Beside a phone's page in a mode with no dock (Preview, Annotate) the column is "This page on
// this phone" (PhoneAside, facts-pane.tsx): a pane of the window's that is no mode's dock. In Edit
// and Motion the column is the mode's dock and nothing else (and the page's facts are not worked
// out). A desktop's page has no column and no facts pane.
import { Show, Suspense, lazy, type Component } from "solid-js"
import { Dynamic } from "solid-js/web"
import type { Dock } from "../shared/types"
import { state } from "./store"

const CanvasDock = lazy(() => import("./canvas-dock").then((m) => ({ default: m.CanvasDock })))
const FactsPane = lazy(() => import("./facts-pane").then((m) => ({ default: m.FactsPane })))
const MotionDock = lazy(() => import("./motion-dock").then((m) => ({ default: m.MotionDock })))

/** The component of each dock the window can draw. One that is not here yet is the overlay's. */
const DOCKS: Partial<Record<Dock, Component>> = {
  canvas: CanvasDock,
  motion: MotionDock,
}

const NAME: Record<Dock, string> = { canvas: "Inspector", motion: "Animations" }

/** The dock of the mode that is on, when the window draws it: else null, and the overlay's own
 *  dock (if any) is on the page. */
export function dockShown(): Dock | null {
  const dock: Dock | null = !state.review.enabled ? null : state.review.mode === "edit" ? "canvas" : state.review.mode === "motion" ? "motion" : null
  return dock && state.page.url !== "" && state.review.docks.includes(dock) ? dock : null
}

export function DockRegion(props: { dock: Dock }) {
  return (
    <section class="dock" data-dock={props.dock} aria-label={NAME[props.dock]}>
      <Show when={DOCKS[props.dock]} fallback={<p class="dock-empty">{NAME[props.dock]}</p>}>
        {(dock) => (
          <Suspense>
            <Dynamic component={dock()} />
          </Suspense>
        )}
      </Show>
    </section>
  )
}

/** The column beside a phone's page when no dock is shown in it: the facts pane, when the window
 *  draws it (else an empty pane: the column keeps its place). */
export function PhoneAside() {
  return (
    <Show when={state.review.docks.includes("facts")} fallback={<section class="dock" aria-label="This page on this phone" />}>
      <Suspense fallback={<section class="dock" aria-label="This page on this phone" />}>
        <FactsPane />
      </Suspense>
    </Show>
  )
}
