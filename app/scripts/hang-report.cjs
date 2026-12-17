// Loaded into each unit test file's process by scripts/unit.mjs (`node --test --require`; node
// passes it on to the files' processes, not to what they start). When the run's watchdog finds
// the run hung, it sends SIGURG to them, and each writes down what is still keeping it alive:
// the processes it started and has not seen end, its sockets and servers, its timers. A file that
// passed every test and never exited then says why, instead of "16 of 17 finished".
const fs = require("node:fs")
const path = require("node:path")

const dir = process.env.B42_HANG_DIR
if (dir) {
  // A signal listener does not keep the process alive. Not SIGUSR2: node writes its diagnostic
  // report on that in test files. SIGURG is ignored by any process that does not listen for it.
  process.on("SIGURG", () => {
    const lines = [`pid ${process.pid} ${path.basename(process.argv[1] ?? "?")}`]
    try {
      lines.push(`  resources: ${process.getActiveResourcesInfo().join(", ") || "none"}`)
      for (const h of process._getActiveHandles()) {
        const kind = h?.constructor?.name ?? typeof h
        if (kind === "ChildProcess") lines.push(`  child pid ${h.pid}: ${(h.spawnargs ?? [h.spawnfile]).join(" ").slice(0, 300)}`)
        else if (kind === "Server") lines.push(`  server ${JSON.stringify(h.address?.())}`)
        else if (kind === "Socket" && h._handle?.fd >= 0 && h._handle.fd <= 2) continue // its own stdio
        else if (kind === "Socket") {
          const where = h.remoteAddress ? `${h.remoteAddress}:${h.remotePort}` : h._handle?.fd >= 0 ? `fd ${h._handle.fd}` : "pipe"
          lines.push(`  socket ${where}${h.destroyed ? " (destroyed)" : ""}`)
        } else lines.push(`  ${kind}`)
      }
    } catch (e) {
      lines.push(`  (could not list handles: ${e?.message ?? e})`)
    }
    try {
      fs.writeFileSync(path.join(dir, `${process.pid}.txt`), `${lines.join("\n")}\n`)
    } catch {}
  })
}
