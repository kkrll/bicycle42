// The page's debugger shared by count (src/main/debugger-lease.ts): Preview's finger and Edit's
// states stage each hold a lease; the first attaches, the last given back detaches.
//
//   node scripts/build.mjs --tests && node --test dist/test/debugger-lease.test.cjs
import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { test } from "node:test"
import { leaseDebugger, type DebugTarget } from "../src/main/debugger-lease"

/** Electron's Debugger as far as a lease sees it, counting what is done to it. */
function stub(opts: { refuse?: boolean; attached?: boolean } = {}) {
  const e = new EventEmitter()
  const d = Object.assign(e, {
    attached: !!opts.attached,
    attaches: 0,
    detaches: 0,
    sent: [] as string[],
    attach() {
      if (opts.refuse) throw new Error("Another debugger is already attached to this target")
      d.attached = true
      d.attaches++
    },
    detach() {
      d.attached = false
      d.detaches++
      e.emit("detach")
    },
    isAttached: () => d.attached,
    sendCommand(method: string) {
      if (!d.attached) return Promise.reject(new Error("not attached"))
      d.sent.push(method)
      return Promise.resolve({})
    },
  })
  return d as typeof d & DebugTarget
}

test("two leases: the first attaches, one given back leaves it attached, both given back detach it", async () => {
  const d = stub()
  const finger = leaseDebugger(d)
  const stage = leaseDebugger(d)
  assert.equal(d.attaches, 1, "attached once")
  await finger.send("Emulation.setTouchEmulationEnabled")
  finger.release()
  finger.release() // (twice is once)
  assert.equal(d.attached, true, "the stage still holds it")
  await stage.send("DOM.enable")
  await assert.rejects(finger.send("Emulation.setTouchEmulationEnabled"), /given back/)
  stage.release()
  assert.deepEqual([d.attached, d.detaches], [false, 1])
  assert.deepEqual(d.sent, ["Emulation.setTouchEmulationEnabled", "DOM.enable"])
  // A new lease attaches again.
  const again = leaseDebugger(d)
  assert.deepEqual([d.attached, d.attaches], [true, 2])
  again.release()
})

test("refused (DevTools or another client holds it): each lease fails cleanly and nothing is changed", () => {
  const d = stub({ refuse: true })
  assert.throws(() => leaseDebugger(d), /already attached/)
  assert.throws(() => leaseDebugger(d), /already attached/)
  assert.deepEqual([d.attached, d.detaches, d.sent.length, d.listenerCount("detach")], [false, 0, 0, 0])
})

test("detached under the leases (the renderer gone): every lease is lost and fails cleanly; a new one attaches", async () => {
  const d = stub()
  const a = leaseDebugger(d)
  const b = leaseDebugger(d)
  d.detach()
  assert.equal(a.lost && b.lost, true)
  await assert.rejects(a.send("DOM.enable"), /detached/)
  a.release()
  b.release()
  assert.equal(d.detaches, 1, "nothing to detach again")
  const c = leaseDebugger(d)
  assert.deepEqual([c.lost, d.attached, d.attaches], [false, true, 2])
  c.release()
  assert.equal(d.attached, false)
})

test("attached by someone else (a test driving input): used, and left attached when the last lease is given back", async () => {
  const d = stub({ attached: true })
  const l = leaseDebugger(d)
  await l.send("Emulation.setTouchEmulationEnabled")
  l.release()
  assert.deepEqual([d.attached, d.attaches, d.detaches, d.listenerCount("detach")], [true, 0, 0, 0])
})
