// Opens a project (and maybe one file in it, at a line) in Zed, on this computer or, through Zed's
// own remote development, on an ssh host: `zed ssh://[user@]host[:port]/abs/path`. Zed's CLI is run
// directly with an argv (never a shell). It goes back once Zed has the paths, so a slow or failed start
// comes back as an error the reviewer can act on.
import { execFile } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

/** Where Zed's CLI may be. Apps opened from the Finder get a short PATH, so the Mac app's own CLI is
 *  named outright. On Arch and others the CLI is `zeditor`. */
export function zedCandidates(platform = process.platform, env = process.env, home = os.homedir()): string[] {
  const names = platform === "win32" ? ["zed.exe"] : platform === "linux" ? ["zeditor", "zed"] : ["zed"]
  const dirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean)
  dirs.push(path.join(home, ".local", "bin"))
  if (platform === "darwin") dirs.push("/opt/homebrew/bin", "/usr/local/bin")
  const out = dirs.flatMap((d) => names.map((n) => path.join(d, n)))
  if (platform === "darwin")
    out.push("/Applications/Zed.app/Contents/MacOS/cli", path.join(home, "Applications", "Zed.app", "Contents", "MacOS", "cli"))
  return [...new Set(out)]
}

export function findZed(candidates = zedCandidates()): string | undefined {
  for (const c of candidates) {
    try {
      fs.accessSync(c, fs.constants.X_OK)
      if (fs.statSync(c).isFile()) return c
    } catch {}
  }
  return undefined
}

/** A host that can sit in an ssh:// URL: `[user@]name[:port]`, nothing that could change the URL's
 *  meaning or be read as an option. A name from ~/.ssh/config is fine; Zed's ssh resolves it. */
export function checkZedHost(host: string): string {
  const h = host.trim()
  if (!/^(?:[A-Za-z0-9._][A-Za-z0-9._-]*@)?[A-Za-z0-9_][A-Za-z0-9._-]*(?::\d{1,5})?$/.test(h))
    throw new Error(`"${host}" can't be opened in Zed: give the host as user@host, host:port, or a name from your ~/.ssh/config.`)
  const port = h.match(/:(\d+)$/)?.[1]
  if (port && (Number(port) < 1 || Number(port) > 65535)) throw new Error(`"${host}" has no such port: ${port}.`)
  return h
}

function checkAbsolute(p: string, what: string) {
  if (!p || !p.startsWith("/") && !path.win32.isAbsolute(p)) throw new Error(`Zed needs a full path for the ${what}, not "${p}".`)
  if (/[\0\n\r]/.test(p)) throw new Error(`The ${what}'s path has characters Zed can't be given.`)
}

const at = (file: string, line?: number, column?: number) => {
  if (line === undefined || !Number.isInteger(line) || line < 1) return file
  return column !== undefined && Number.isInteger(column) && column >= 1 ? `${file}:${line}:${column}` : `${file}:${line}`
}

/** The arguments to Zed's CLI: the folder, then the file at `path:line:column` (Zed's own syntax). */
export function zedArgs(directory: string, host?: string, file?: string, line?: number, column?: number): string[] {
  checkAbsolute(directory, "folder")
  if (file !== undefined) checkAbsolute(file, "file")
  if (host === undefined || host.trim() === "") return file === undefined ? [directory] : [directory, at(file, line, column)]
  const h = checkZedHost(host)
  const url = (p: string) => `ssh://${h}${p.split("/").map(encodeURIComponent).join("/")}`
  return file === undefined ? [url(directory)] : [url(directory), at(url(file), line, column)]
}

export async function openZed(directory: string, host?: string, file?: string, line?: number, column?: number): Promise<void> {
  const args = zedArgs(directory, host, file, line, column)
  const zed = findZed()
  if (!zed)
    throw new Error(
      process.platform === "darwin"
        ? "Zed isn't installed, or its command isn't set up: install Zed from zed.dev, or in Zed run \"cli: install\" from the command palette."
        : "Zed isn't installed, or isn't on your PATH as zed or zeditor: install it from zed.dev (or your package manager).",
    )
  await new Promise<void>((resolve, reject) => {
    execFile(zed, args, { timeout: host ? 120_000 : 15_000, windowsHide: true }, (err, _out, stderr) => {
      if (!err) return resolve()
      const said = String(stderr).trim().split("\n").filter(Boolean).at(-1)
      const why = (err as NodeJS.ErrnoException & { killed?: boolean }).killed ? `it didn't answer within ${host ? 120 : 15} seconds` : said ?? err.message
      reject(new Error(`Zed couldn't open ${host ? `${host}:` : ""}${directory}: ${why}`))
    })
  })
}

// A hint from the inspected page is never a path to pass straight to an editor.
// Resolve and check it on the computer that owns the project, including symlinks.
export async function projectFile(m: import("./machine").Machine, directory: string, file: string): Promise<string> {
  const p = m.path
  if (typeof file !== "string" || !file || file.length > 4096 || /[\0\r\n]/.test(file) || /:\d+(?::\d+)?$/.test(file))
    throw new Error("Choose a project file to open in Zed.")
  const inside = (root: string, candidate: string) => {
    const rel = p.relative(root, candidate)
    return rel !== ".." && !rel.startsWith(".." + p.sep) && !p.isAbsolute(rel)
  }
  const candidate = p.resolve(directory, file)
  const root = await m.realpath(directory)
  if (!inside(directory, candidate) && !inside(root, candidate)) throw new Error("This file is outside the open project.")
  const missing = new Error(`Can't find ${p.basename(file)} in this project. Choose a source file in Edit.`)
  const real = await m.realpath(candidate).catch(() => { throw missing })
  if (!inside(root, real)) throw new Error("This file points outside the open project.")
  if ((await m.stat(real)).kind !== "file" || /:\d+(?::\d+)?$/.test(real)) throw missing
  return real
}

/** Literal matches only. The picker gets locations, never the contents of matching lines. */
export async function sourceLines(m: import("./machine").Machine, dir: string, query: string) {
  if (query.length < 4 || query.length > 100 || /[\0\r\n]/.test(query)) return []
  const globs = ["tsx", "jsx", "ts", "js", "vue", "svelte", "astro", "html", "erb", "html.erb", "php", "css", "scss"].map(ext => "*." + ext)
  // Asked of the machine itself, not through vcs.ts's git() (which throws): git grep prints each
  // matching line whole, so a common word in a big file outgrows the buffer and it is stopped
  // partway. What it printed by then is the first hits, which is what the picker shows.
  const r = await m.run("git", ["-C", dir, "grep", "--no-color", "-n", "-z", "-I", "-F", "--untracked", "--exclude-standard", "--no-textconv",
    "-e", query, "--", ...globs, ":(exclude)**/node_modules/**", ":(exclude)**/dist/**", ":(exclude)**/.next/**"], { timeout: 10_000, maxBuffer: 512 * 1024 })
  const records = r.out.split("\n")
  // Stopped partway (its output too long, or its time up): the last record may be cut in two.
  if (r.error || r.signal) records.pop()
  const hits = []
  for (const record of records) {
    const [file, n] = record.split("\0", 2)
    if (!file || !n || !/^[1-9]\d*$/.test(n)) continue
    hits.push({ file, line: Number(n) })
    if (hits.length >= 20) break
  }
  return hits
}
