// Builds the app into dist/:
//   main.cjs      the Electron main process          (esbuild, src/main/index.ts)
//   variant-mcp.cjs  Code Mode's stdio MCP server, always on this computer (Node)
//   code-mode.cjs    QuickJS worker for one script (Node)
//   preload.cjs   the bridge into the app window      (esbuild, src/preload.ts)
//   board-preload.cjs  the board's panes' preload (src/board-preload.ts): their scroll only
//   page-preload.cjs  the isolated bridge for the page under review (src/page-preload.ts)
//   page-overlay.js   the review layer for the top frame and admitted srcdoc frames, minified
//   renderer/     the app window's UI                 (vite + solid, src/renderer)
//   ext-worker-preload.cjs, ext-page-preload.cjs  what Figma's and Paper's extensions are
//                 given of a browser (src/ext-*.ts, see src/main/extensions.ts)
//   helper.cjs    the app's helper on another computer reached over ssh (esbuild, src/helper/helper.ts):
//                 one file, for node 18 or newer there, put at ~/.bicycle42/helper-<version>.js
//   icon.png      the app icon, when there is one     (copied from ../assets)
//   test/         with --tests: every test/*.ts bundled to .cjs
//                 with --unit: the same but for the e2e and real-agent suites, and no renderer/,
//                 which no unit test reads
//
//   node scripts/build.mjs [--tests | --unit] [--watch]
import { build, context } from "esbuild"
import { build as viteBuild } from "vite"
import solid from "vite-plugin-solid"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { build as buildOverlay, buildLookup } from "../../overlay/scripts/build.mjs"

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..")
const dist = path.join(root, "dist")
const flags = new Set(process.argv.slice(2))
const watch = flags.has("--watch")
const unit = flags.has("--unit")

const node = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node22",
  external: ["electron"],
  // Beside the file, not in it: the map is three quarters of main.cjs, read and parsed at every
  // start for nothing (25 ms of 83), and it is only wanted when a stack is looked into.
  sourcemap: "linked",
  logLevel: "warning",
  absWorkingDir: root,
}

// Only the small framework lookup needs to travel with the preload. Build the
// overlay beside it, so unrelated subframes never have to load or parse it.
const pageOverlay = {
  name: "page-overlay",
  setup(b) {
    b.onStart(() => fs.writeFileSync(path.join(dist, "page-overlay.js"), buildOverlay("", { minify: true })))
    b.onResolve({ filter: /^b42:page-overlay$/ }, () => ({ path: "page-overlay", namespace: "b42" }))
    b.onLoad({ filter: /.*/, namespace: "b42" }, () => ({
      contents: `export function lookup() {\n${buildLookup()}\n}\n`,
      loader: "js",
      resolveDir: root,
    }))
  },
}

const entries = [
  { entryPoints: ["src/main/code-mode.ts"], outfile: "dist/code-mode.cjs", sourcemap: false },
  { entryPoints: ["src/main/variant-mcp.ts"], outfile: "dist/variant-mcp.cjs", sourcemap: false },
  { entryPoints: ["src/main/index.ts"], outfile: "dist/main.cjs" },
  { entryPoints: ["src/preload.ts"], outfile: "dist/preload.cjs" },
  // Runs on another computer with its own node: no source map (it would be most of the file).
  { entryPoints: ["src/helper/helper.ts"], outfile: "dist/helper.cjs", target: "node18", sourcemap: false },
  // Runs in the page's renderer, which is Chromium, not Node. Main reads it again for every
  // document the page loads, so it goes without the inline source map.
  { entryPoints: ["src/page-preload.ts"], outfile: "dist/page-preload.cjs", plugins: [pageOverlay], target: "chrome140", sourcemap: false },
  // The board's panes (main/board.ts): their scroll, said and set. No overlay.
  { entryPoints: ["src/board-preload.ts"], outfile: "dist/board-preload.cjs", target: "chrome140", sourcemap: false },
  // Figma's and Paper's extensions (main/extensions.ts): in their background workers, and in the
  // windows they open. Both run in Chromium.
  { entryPoints: ["src/ext-worker-preload.ts"], outfile: "dist/ext-worker-preload.cjs", target: "chrome140", sourcemap: false },
  { entryPoints: ["src/ext-page-preload.ts"], outfile: "dist/ext-page-preload.cjs", target: "chrome140", sourcemap: false },
]
if (unit || flags.has("--tests")) {
  // Built afresh: a test whose source is gone must not stay behind and pass on its own old copy
  // (`npm test` runs every dist/test/*.test.cjs).
  fs.rmSync(path.join(root, "dist/test"), { recursive: true, force: true })
  const tests = fs.readdirSync(path.join(root, "test")).filter((f) => f.endsWith(".ts") && !(unit && /\.(e2e|real)\.ts$/.test(f)))
  if (tests.length)
    entries.push({ entryPoints: tests.map((f) => `test/${f}`), outdir: "dist/test", outExtension: { ".js": ".cjs" } })
}

fs.mkdirSync(dist, { recursive: true })
// The app icon, for the window and the macOS dock. The app runs without it.
const icon = path.join(root, "../assets/icon.png")
if (fs.existsSync(icon)) fs.copyFileSync(icon, path.join(dist, "icon.png"))

const renderer = {
  root: path.join(root, "src/renderer"),
  base: "./",
  plugins: [solid()],
  logLevel: "warn",
  build: { outDir: path.join(dist, "renderer"), emptyOutDir: true, target: "chrome140", ...(watch ? { watch: {} } : {}) },
}

if (watch) {
  const contexts = []
  for (const e of entries) {
    const ctx = await context({ ...node, ...e })
    await ctx.watch()
    contexts.push(ctx)
  }
  await viteBuild(renderer)
  // An edit in ../overlay/src builds dist/page-overlay.js (and page-preload.cjs) again, once the
  // edits pause: esbuild does not watch what its plugin reads. A failed build keeps the last one and the watching.
  const pagePreload = contexts[entries.findIndex((e) => e.outfile === "dist/page-preload.cjs")]
  let timer
  fs.watch(path.join(root, "../overlay/src"), { recursive: true }, () => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      pagePreload.rebuild().then(
        () => console.log("page-overlay.js and page-preload.cjs rebuilt"),
        (e) => console.error(`page-preload.cjs not rebuilt: ${e.message}`),
      )
    }, 100)
  })
  console.log("watching…")
} else {
  await Promise.all([...entries.map((e) => build({ ...node, ...e })), ...(unit ? [] : [viteBuild(renderer)])])
}
