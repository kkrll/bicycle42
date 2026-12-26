// Opening a project in Zed (src/main/zed.ts): the argv, and hosts that must not reach it.
import assert from "node:assert/strict"
import { test } from "node:test"
import { execFileSync } from "node:child_process"
import { sourceLines, checkZedHost, zedArgs, zedCandidates } from "../src/main/zed"

test("a local folder, and a file in it at a line and column", () => {
  assert.deepEqual(zedArgs("/home/a/site"), ["/home/a/site"])
  assert.deepEqual(zedArgs("/home/a/site", undefined, "/home/a/site/src/App.tsx", 12, 4), ["/home/a/site", "/home/a/site/src/App.tsx:12:4"])
  assert.deepEqual(zedArgs("/home/a/site", "", "/home/a/site/a.css", 3), ["/home/a/site", "/home/a/site/a.css:3"])
  assert.deepEqual(zedArgs("/home/a/site", undefined, "/home/a/site/a.css", 0, 5), ["/home/a/site", "/home/a/site/a.css"], "no line, no position")
})

test("a remote folder is an ssh:// URL, its path escaped", () => {
  assert.deepEqual(zedArgs("/srv/site", "me@box"), ["ssh://me@box/srv/site"])
  assert.deepEqual(zedArgs("/srv/my site", "box:2222", "/srv/my site/a#b.ts", 7, 1), ["ssh://box:2222/srv/my%20site", "ssh://box:2222/srv/my%20site/a%23b.ts:7:1"])
  assert.deepEqual(zedArgs("/srv/site", " devbox "), ["ssh://devbox/srv/site"], "a ~/.ssh/config name, trimmed")
})

test("hosts that could be an option or change the URL are refused", () => {
  for (const bad of ["-oProxyCommand=x", "a b", "box/evil", "box?x", "box#x", "me@box@other", "box;rm", "[::1]", "box:99999", "box:", "@box", "a\nb"])
    assert.throws(() => checkZedHost(bad), /can't be opened in Zed|no such port/, bad)
  assert.equal(checkZedHost("user.name@host-1.example.com:22"), "user.name@host-1.example.com:22")
})

test("relative paths are refused", () => {
  assert.throws(() => zedArgs("site"), /full path/)
  assert.throws(() => zedArgs("/srv/site", undefined, "src/a.ts"), /full path/)
  assert.throws(() => zedArgs("/srv/site", "-x"), /can't be opened in Zed/)
})

test("where the CLI is looked for", () => {
  const linux = zedCandidates("linux", { PATH: "/usr/bin" }, "/home/a")
  assert.deepEqual(linux, ["/usr/bin/zeditor", "/usr/bin/zed", "/home/a/.local/bin/zeditor", "/home/a/.local/bin/zed"])
  const mac = zedCandidates("darwin", { PATH: "/usr/bin" }, "/Users/a")
  assert.ok(mac.includes("/Applications/Zed.app/Contents/MacOS/cli"))
  assert.ok(mac.includes("/opt/homebrew/bin/zed"))
})

test("source hints can only open files within the project on its own machine", async (t) => {
  const { createLocalMachine } = await import("../src/main/machine")
  const { projectFile } = await import("../src/main/zed")
  const fs = await import("node:fs/promises")
  const path = await import("node:path")
  const os = await import("node:os")
  const m = createLocalMachine()
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "b42-source-")))
  t.after(() => fs.rm(folder, { recursive: true, force: true }))
  const project = path.join(folder, "site")
  const outside = path.join(folder, "other.ts")
  await fs.mkdir(project)
  await fs.writeFile(outside, "")
  const file = path.join(project, "card styles.css")
  await fs.writeFile(file, "")
  execFileSync("git", ["init", "-q", project])
  await fs.writeFile(path.join(project, "Offer.tsx"), '\n<button className={styles.cta}>Get started</button>')
  assert.deepEqual(await sourceLines(m, project, "Get started"), [{ file: "Offer.tsx", line: 2 }])
  assert.deepEqual(await sourceLines(m, project, "Get .*"), [])
  assert.equal(await projectFile(m, project, "card styles.css"), file)
  assert.equal(await projectFile(m, project, file), file)
  for (const bad of [outside, "../other.ts", ".", "missing", "https://example.org/other.ts", "bad\0path", "card styles.css:12"])
    await assert.rejects(projectFile(m, project, bad))
  if (process.platform !== "win32") {
    const alias = path.join(folder, "alias")
    await fs.symlink(project, alias)
    assert.equal(await projectFile(m, alias, file), file)
    await fs.symlink(outside, path.join(project, "link"))
    await assert.rejects(projectFile(m, project, "link"), /outside/)
  }
})

test("a text search with more matches than fit in a buffer shows its first hits", async (t) => {
  const { createLocalMachine } = await import("../src/main/machine")
  const fs = await import("node:fs/promises")
  const path = await import("node:path")
  const os = await import("node:os")
  const m = createLocalMachine()
  const project = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "b42-grep-")))
  t.after(() => fs.rm(project, { recursive: true, force: true }))
  execFileSync("git", ["init", "-q", project])
  // A common word in a big file: git grep prints every line whole, far beyond the 512 KB asked for.
  await fs.writeFile(path.join(project, "big.ts"), "const value = 1 // a line the search for a common word finds, over and over\n".repeat(8000))
  const hits = await sourceLines(m, project, "const ")
  assert.equal(hits.length, 20, "the first hits are shown, not none")
  assert.deepEqual([hits[0], hits[19]], [{ file: "big.ts", line: 1 }, { file: "big.ts", line: 20 }])
})

test("a text search finds its lines in a repository where git is told to colour its output", async (t) => {
  const { createLocalMachine } = await import("../src/main/machine")
  const fs = await import("node:fs/promises")
  const path = await import("node:path")
  const os = await import("node:os")
  const m = createLocalMachine()
  const project = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "b42-grep-colour-")))
  t.after(() => fs.rm(project, { recursive: true, force: true }))
  execFileSync("git", ["init", "-q", project])
  execFileSync("git", ["-C", project, "config", "color.ui", "always"])
  await fs.writeFile(path.join(project, "Offer.tsx"), "\n\n<p>Get started now</p>\n")
  assert.deepEqual(await sourceLines(m, project, "Get started"), [{ file: "Offer.tsx", line: 3 }])
})
