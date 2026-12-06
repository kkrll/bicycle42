// ── the page's debugger, shared by count ────────────────────────────────────────────────────────
// Two parts of the app use the page's debugger (WebContents.debugger): the pointer as a finger in
// Preview (page.ts, Emulation) and Edit's states stage (force-states.ts, DOM and CSS). Neither
// attaches or detaches it itself: each takes a lease. The first lease attaches it, the last one
// given back detaches it, so one user letting go never takes away what the other set.
//  - Attached already by someone else (a test driving input): it is used, and never detached here.
//  - Refused (another client holds it): leaseDebugger throws; nothing changes, the page works on.
//  - Detached under the leases (the renderer gone, another client taking it): every lease is
//    `lost`, its commands fail with an error, and its release does nothing; a new lease attaches
//    again. Each user decides what a navigation means to it: the lease does not end there.
// Each lease gives back what it set that a detach would have undone, before its release, when
// another may still hold the debugger (Emulation off, DOM and CSS disabled).

/** What of Electron's Debugger a lease needs (a stub in the tests). */
export type DebugTarget = {
  attach(version: string): void
  detach(): void
  isAttached(): boolean
  sendCommand(method: string, params?: object): Promise<unknown>
  once(event: "detach", listener: () => void): unknown
  off(event: "detach", listener: () => void): unknown
}

export type DebuggerLease = {
  /** A command over the page's debugger; refused once the lease is released or lost. */
  send(method: string, params?: object): Promise<unknown>
  /** Given back: the debugger is detached once no lease holds it (and only if it was attached here). */
  release(): void
  /** The debugger was detached under it: commands fail, take a new lease. */
  readonly lost: boolean
}

type Held = { count: number; ours: boolean; lost: boolean; onDetach: () => void }
const held = new WeakMap<DebugTarget, Held>()

/** A lease on `d`, attaching it if no lease holds it. Throws when it can't be attached. */
export function leaseDebugger(d: DebugTarget): DebuggerLease {
  let h = held.get(d)
  if (!h) {
    const ours = !d.isAttached()
    // (throws when another client has it: no lease, nothing held)
    if (ours) d.attach("1.3")
    const now: Held = {
      count: 0,
      ours,
      lost: false,
      onDetach: () => {
        now.lost = true
        if (held.get(d) === now) held.delete(d)
      },
    }
    d.once("detach", now.onDetach)
    held.set(d, (h = now))
  }
  const at = h
  at.count++
  let released = false
  return {
    get lost() {
      return at.lost
    },
    send(method, params) {
      if (released) return Promise.reject(new Error("the page's debugger lease was given back"))
      if (at.lost) return Promise.reject(new Error("the page's debugger was detached"))
      return d.sendCommand(method, params)
    },
    release() {
      if (released) return
      released = true
      if (at.lost || --at.count > 0) return
      held.delete(d)
      d.off("detach", at.onDetach)
      if (!at.ours) return
      try {
        if (d.isAttached()) d.detach()
      } catch {
        // (its view already destroyed: nothing is attached to it any more)
      }
    },
  }
}
