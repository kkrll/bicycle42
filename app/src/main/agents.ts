// The ACP agents a computer can run for the app (this one, or another over ssh: `Machine`), and
// how each is started.
//
// An agent here is a program that speaks ACP (the Agent Client Protocol) on its stdin and
// stdout; acp.ts starts it and talks to it. Some speak it themselves (`opencode acp`, `agy
// acp`); Claude Code, Codex and Pi need an adapter from npm, which the app installs
// at its first start on that computer from a lockfile of its own (adapters.ts), and which then
// uses the person's own login of that tool.
//
// What is on the PATH of an app started from the desktop is often not what a terminal has
// (mise, nvm, npm's global folder are set up by the shell's profile), so a command is looked
// for on both: this process's PATH, then the one the person's login shell has.
//
// An adapter is pinned (agent-pins.json): the version that was tested, the same on every
// computer, never whatever npm has newest at that start; and so is every package under it, by the
// lockfile it is installed from (adapter-locks/), with no package's install script run. The
// reviewer can ask for the newest per agent instead ("Always the newest" on the connect screen:
// `latest` below), which has no lockfile and goes through npx, as a version forced with
// B42_PIN_<ID> does. `npm run agents:check` (scripts/agents-check.mjs) says when there is a newer
// one, tests it, and pins it with its lockfile.
import path from "node:path"
import type { LocalAgent } from "../shared/types"
import pins from "./agent-pins.json"
import { ADAPTER_LOCKS, adapterInstalled, installAdapter, lineOf, lockOf, markUsed, tidyAdapters, type AdapterLock } from "./adapters"
import { thisMachine, type Machine } from "./machine"

/** An adapter from npm, as agent-pins.json keeps it: its package, the program it installs, the
 *  version the app starts, and when that version passed test/acp.real.ts in full (absent: it was
 *  not, `checks` says how far it was). `overrides` are written into its lockfile (agent-pins.mjs:
 *  lockManifest): packages of the tree lifted over what the adapter asks for. */
export type Pin = { package: string; bin: string; version: string; tested?: string; checks?: string; overrides?: Record<string, string> }
export const PINS: Readonly<Record<string, Pin>> = pins

/** The variable that runs another version of an agent's adapter than its pin (B42_PIN_CLAUDE=0.110.0):
 *  how `npm run agents:check --test` tries the newest before it is pinned. */
export const pinEnv = (id: string) => `B42_PIN_${id.toUpperCase()}`

/** What decides how an agent is started beyond what is installed: the agents whose adapter is
 *  the newest on npm (the reviewer's choice, kept in the settings), and the environment the pin
 *  override is read from (this process's). */
export type StartPrefs = { latest?: (id: string) => boolean; env?: Record<string, string | undefined> }

/** The lockfile the pin of `id` is installed from, undefined when the app has none of that
 *  version (a pin moved by hand without `agents:check`): that pin then goes through npx. */
export function adapterLock(id: string): AdapterLock | undefined {
  const pin = PINS[id]
  const files = ADAPTER_LOCKS[id]
  if (!pin || !files) return undefined
  // Made once per lockfile and pin (its hash is of a 60 KB text, and every row of the connect
  // screen asks): a lockfile replaced (the tests do) is another.
  const key = `${pin.package}@${pin.version}#${pin.bin}`
  let made = lockCache.get(files)
  if (!made) lockCache.set(files, (made = new Map()))
  if (!made.has(key)) made.set(key, lockOf(id, pin, files.manifest, files.lock))
  return made.get(key)
}
const lockCache = new WeakMap<object, Map<string, AdapterLock | undefined>>()

/** Which version of a known agent's adapter is to start, and why: `lock` when it is the pin,
 *  installed from the app's lockfile; else (the newest, a version forced, a pin with no lockfile)
 *  it is npx's. Undefined for an agent with no adapter (OpenCode, Antigravity: the person's own CLI). */
export function adapterOf(
  id: string,
  prefs: StartPrefs = {},
): { pin: Pin; version: string; tested: boolean; latest: boolean; env?: string; lock?: AdapterLock } | undefined {
  const pin = PINS[id]
  if (!pin) return undefined
  const name = pinEnv(id)
  const forced = (prefs.env ?? process.env)[name]?.trim()
  if (forced) return { pin, version: forced, tested: false, latest: false, env: name }
  if (prefs.latest?.(id)) return { pin, version: "latest", tested: false, latest: true }
  const lock = adapterLock(id)
  return { pin, version: pin.version, tested: !!pin.tested, latest: false, ...(lock ? { lock } : {}) }
}

/** What a check of a sign-in looks at, on the computer the agent is on. */
type Probe = {
  env: Record<string, string | undefined>
  home(...parts: string[]): string
  exists(file: string): Promise<boolean>
  read(file: string): Promise<string>
  platform: NodeJS.Platform
  join(...parts: string[]): string
}

type Known = {
  id: string
  name: string
  /** How to start it when it speaks ACP itself. One with an adapter (PINS) has none here: its
   *  adapter installed on its own, else the pin from its lockfile, else npx (`waysOf`). */
  commands?: string[][]
  /** The program it needs to be of any use (the CLI whose login the adapter uses). */
  needs: string
  /** What to tell the person who does not have it. */
  install: string
  /** The one command that installs it, for the connect screen to copy. */
  installCommand: string
  /** The mode of its own a conversation is put in, when it has it and its own first one asks
   *  about every command (Mistral Vibe's asks before each grep): the one that runs what is safe
   *  by itself and asks only about the rest. */
  mode?: string
  /** How to sign in to it, in a terminal; absent when it needs no sign-in of its own. */
  login?: string
  /** Whether a sign-in of it is on that computer: true when one is found, false when none is,
   *  undefined when it can't be told from here (a macOS keychain, a keyring). */
  signedIn?: (p: Probe) => Promise<boolean | undefined>
}

function probe(m: Machine, env: Record<string, string | undefined>): Probe {
  return {
    env,
    home: (...parts) => m.path.join(m.home, ...parts),
    exists: (file) => m.stat(file).then((s) => s.kind === "file", () => false),
    read: (file) => m.readFile(file).catch(() => ""),
    platform: m.platform,
    join: (...parts) => m.path.join(...parts),
  }
}
const anyEnv = (p: Probe, ...names: string[]) => names.some((n) => !!p.env[n])

/** Checked on 2026-11-21: Claude Code's adapter is @agentclientprotocol/claude-agent-acp (the
 *  @zed-industries one is deprecated), Codex's is @agentclientprotocol/codex-acp (it brings its
 *  own Codex, and uses the person's `codex login`), OpenCode has `opencode acp`.
 *  On 2026-12-09, from ACP's registry and each one's own first answer: Antigravity CLI has
 *  `agy acp` (Gemini CLI, which it took over from for all but enterprise licences in June 2026,
 *  is no longer one of these: a saved one goes on as the command it was saved with), Mistral
 *  Vibe installs `vibe-acp`, Grok Build has `grok agent stdio`, and Pi is reached through the
 *  pi-acp adapter, which runs the person's `pi`. OpenCode 2 is @opencode/cli on npm (opencode-ai
 *  stops at 1.x). */
export const KNOWN_AGENTS: readonly Known[] = [
  {
    id: "claude",
    name: "Claude Code",
    needs: "claude",
    install: "Install Claude Code and sign in: npm install -g @anthropic-ai/claude-code, then claude",
    installCommand: "npm install -g @anthropic-ai/claude-code",
    login: "claude",
    // Linux keeps the login in a file; macOS in the keychain, which is not looked into.
    signedIn: async (p) => {
      const dir = p.env.CLAUDE_CONFIG_DIR || p.home(".claude")
      if (anyEnv(p, "ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN") || (await p.exists(p.join(dir, ".credentials.json"))) || (await p.read(p.home(".claude.json"))).includes('"oauthAccount"')) return true
      return p.platform === "darwin" ? undefined : false
    },
  },
  {
    id: "codex",
    name: "Codex",
    needs: "codex",
    install: "Install Codex and sign in: npm install -g @openai/codex, then codex login",
    installCommand: "npm install -g @openai/codex",
    login: "codex login",
    signedIn: async (p) => {
      const dir = p.env.CODEX_HOME || p.home(".codex")
      if (anyEnv(p, "OPENAI_API_KEY", "CODEX_API_KEY") || (await p.exists(p.join(dir, "auth.json")))) return true
      // A login kept in the system's keyring leaves no file.
      return /credentials_store\s*=\s*"(keyring|auto)"/.test(await p.read(p.join(dir, "config.toml"))) ? undefined : false
    },
  },
  {
    id: "antigravity",
    name: "Antigravity",
    commands: [["agy", "acp"]],
    needs: "agy",
    install: "Install Antigravity CLI and sign in: curl -fsSL https://antigravity.google/cli/install.sh | bash, then agy acp --login",
    installCommand: "curl -fsSL https://antigravity.google/cli/install.sh | bash",
    // Its sign-in is in the system's keyring: can't be told from here.
    login: "agy acp --login",
  },
  {
    id: "opencode",
    name: "OpenCode",
    commands: [["opencode", "acp"]],
    needs: "opencode",
    install: "Install OpenCode: npm install -g @opencode/cli",
    installCommand: "npm install -g @opencode/cli",
  },
  {
    id: "vibe",
    name: "Mistral Vibe",
    commands: [["vibe-acp"]],
    mode: "smart-approve",
    needs: "vibe-acp",
    install: "Install Mistral Vibe and sign in: curl -LsSf https://mistral.ai/vibe/install.sh | bash, then vibe",
    installCommand: "curl -LsSf https://mistral.ai/vibe/install.sh | bash",
    login: "vibe",
    // A key is found; a sign-in with a Mistral account is kept where it can't be told from here.
    signedIn: async (p) => (anyEnv(p, "MISTRAL_API_KEY") || (await p.exists(p.join(p.env.VIBE_HOME || p.home(".vibe"), ".env"))) ? true : undefined),
  },
  {
    id: "grok",
    name: "Grok Build",
    commands: [["grok", "agent", "stdio"]],
    needs: "grok",
    install: "Install Grok Build and sign in: npm install -g @xai-official/grok, then grok login",
    installCommand: "npm install -g @xai-official/grok",
    login: "grok login",
    signedIn: async (p) => anyEnv(p, "XAI_API_KEY") || (await p.exists(p.home(".grok", "auth.json"))),
  },
  {
    id: "pi",
    name: "Pi",
    needs: "pi",
    install: "Install Pi and sign in: npm install -g @earendil-works/pi-coding-agent, then pi",
    installCommand: "npm install -g @earendil-works/pi-coding-agent",
    login: "pi",
    // Its own sign-ins are in a file; a provider's key in the environment can't be told apart
    // from one it does not use.
    signedIn: async (p) => ((await p.exists(p.join(p.env.PI_CODING_AGENT_DIR || p.home(".pi", "agent"), "auth.json"))) ? true : undefined),
  },
]

/** A command typed by hand, as the connect screen's "Other" field takes it. */
export const CUSTOM = "custom"

/** This computer's environment with its login shell's PATH: what a started agent is given. */
export const agentEnv = () => thisMachine().agentEnv()

/** Where `program` is on that PATH, or undefined. */
export const which = (program: string, env?: Record<string, string | undefined>) => thisMachine().which(program, env)

/** A way to start a known agent: its line, and for the pin from its lockfile, that lockfile
 *  (installed on that computer at its first start: `prepareStart`). */
type Way = { line: string[]; lock?: AdapterLock }

/** The ways to start a known agent, the one to use first first: its adapter installed on its
 *  own (the person's: no pin applies to it), then the pin from the app's lockfile (node and the
 *  adapter's program in its folder), or npx for the newest and a pin with no lockfile. A version
 *  forced with B42_PIN_<ID> is npx's only: it is what is asked for, whatever is installed. */
function waysOf(known: Known, m: Machine, prefs: StartPrefs): Way[] {
  const adapter = adapterOf(known.id, prefs)
  if (!adapter) return (known.commands ?? []).map((line) => ({ line }))
  if (adapter.lock) return [{ line: [adapter.pin.bin] }, { line: lineOf(m, adapter.lock), lock: adapter.lock }]
  const npx = { line: ["npx", "-y", `${adapter.pin.package}@${adapter.version}`] }
  return adapter.env ? [npx] : [{ line: [adapter.pin.bin] }, npx]
}

/** Whether a way can start there: its program is on the PATH; for the pin from its lockfile, node
 *  is (npm, to install it, is asked for at its start, which says so when it is not there). */
async function usable(way: Way, m: Machine, env: Record<string, string | undefined>): Promise<boolean> {
  return !!(await m.which(way.lock ? "node" : way.line[0]!, env))
}

/** How to start a known agent on that computer (this one unless said), as `commandOf` says, with
 *  the lockfile to install it from first when that is the way. Undefined when it can't start. */
export async function startOf(id: string, m: Machine = thisMachine(), prefs: StartPrefs = {}): Promise<Way | undefined> {
  const known = KNOWN_AGENTS.find((a) => a.id === id)
  if (!known) return undefined
  const env = await m.agentEnv()
  if (!(await m.which(known.needs, env))) return undefined
  for (const way of waysOf(known, m, prefs)) if (await usable(way, m, env)) return way
  return undefined
}

/** How to start a known agent on a computer (this one unless said): its own adapter if one is
 *  installed, else the first way whose program is there. Undefined when what it needs is not
 *  installed. Its adapter's version is decided here, the same for another computer as for this. */
export async function commandOf(id: string, m: Machine = thisMachine(), prefs: StartPrefs = {}): Promise<string[] | undefined> {
  return (await startOf(id, m, prefs))?.line
}

/** The oldest Node an adapter from npm runs on (their `engines`). */
export const ADAPTER_NODE = 22

/** Rejects with a sentence when the node an adapter would run with there is too old for it: npm
 *  only warns of that at the install, and the adapter then ends as it starts with an error of
 *  its own. Asked at every start (a PATH changes); a node that does not say its version is let
 *  through, and what goes wrong then is the adapter's to say. */
const asking = new WeakMap<Machine, Promise<{ node: string | undefined; said: RegExpExecArray | null }>>()
async function nodeFits(m: Machine, name: string, env: Record<string, string | undefined>): Promise<void> {
  // One asking for the starts under way together, which then go on in the order they came (the
  // first one's words are the ones the install says).
  let asked = asking.get(m)
  if (!asked) {
    asked = (async () => {
      const node = await m.which("node", env)
      const r = node ? await m.run(node, ["--version"], { timeout: 10_000 }).catch(() => undefined) : undefined
      return { node, said: /^v?(\d+)\.\d+\.\d+/.exec(r?.out.trim() ?? "") }
    })()
    asking.set(m, asked)
    void asked.finally(() => asking.delete(m)).catch(() => undefined)
  }
  const { node, said } = await asked
  if (!said || Number(said[1]) >= ADAPTER_NODE) return
  throw new Error(`The ${name} adapter needs Node ${ADAPTER_NODE} or newer, and ${m.local ? "this computer" : m.where} has Node ${said[0].replace(/^v/, "")} (${node}). Install a newer one there (nodejs.org, nvm, or your package manager) and start it again.`)
}

/** The line to start a known agent with, once what it needs is there: the pin's adapter is
 *  installed from its lockfile on that computer first when it is not yet (`onStep` says so), and
 *  older installs of it are tidied after. Undefined when it can't start; rejects with a sentence
 *  when the install fails. */
export async function prepareStart(
  id: string,
  m: Machine = thisMachine(),
  prefs: StartPrefs = {},
  o: { onStep?(text: string): void; log?: (level: "info" | "warn" | "error", msg: string, data?: unknown) => void } = {},
): Promise<string[] | undefined> {
  const way = await startOf(id, m, prefs)
  if (!way?.lock) return way?.line
  const known = KNOWN_AGENTS.find((a) => a.id === id)!
  const env = await m.agentEnv()
  await nodeFits(m, known.name, env)
  // Marked used now (that computer's clock), and the other installs of it there not used for 14
  // days go (never one running). Another app's tidying may take this one away between its install
  // and its mark (it had been unused for 14 days): then it is installed again, once.
  for (let tries = 0; ; tries++) {
    await installAdapter(m, way.lock, { name: known.name, env, ...(o.onStep ? { onStep: o.onStep } : {}), ...(o.log ? { log: o.log } : {}) })
    if ((await markUsed(m, way.lock, o.log)) && (await adapterInstalled(m, way.lock))) break
    if (tries) throw new Error(`The ${known.name} adapter on ${m.local ? "this computer" : m.where} was taken away as it started (another app tidying its old installs). Start it again.`)
  }
  void tidyAdapters(m, way.lock, o.log)
  return way.line
}

/** The known agents, each with whether it can run on that computer, for the connect screen. */
export async function localAgents(m: Machine = thisMachine(), prefs: StartPrefs = {}): Promise<LocalAgent[]> {
  const p = probe(m, await m.agentEnv())
  return Promise.all(KNOWN_AGENTS.map((a) => describeAgent(a, m, p, prefs)))
}

/** One known agent as `localAgents` says it (the connect screen's row after its toggle). */
export async function localAgent(id: string, m: Machine = thisMachine(), prefs: StartPrefs = {}): Promise<LocalAgent | undefined> {
  const known = KNOWN_AGENTS.find((a) => a.id === id)
  return known && describeAgent(known, m, probe(m, await m.agentEnv()), prefs)
}

async function describeAgent(a: Known, m: Machine, p: Probe, prefs: StartPrefs): Promise<LocalAgent> {
  const way = await startOf(a.id, m, prefs)
  const command = way?.line
  const signIn = command && a.login && (await a.signedIn?.(p)) === false ? { signIn: a.login } : {}
  const adapter = adapterOf(a.id, prefs)
  const own = !!command && command[0] === adapter?.pin.bin
  const version = adapter && {
    adapter: {
      version: adapter.version,
      tested: adapter.tested,
      latest: adapter.latest,
      own,
      ...(adapter.env ? { env: adapter.env } : {}),
      // From the app's lockfile, unless the person's own install is what starts: and whether its
      // first start installs it there.
      ...(adapter.lock && !own ? { locked: true as const, ...(way?.lock && !(await adapterInstalled(m, way.lock)) ? { firstStart: true as const } : {}) } : {}),
    },
  }
  return {
    id: a.id,
    name: a.name,
    command: (command ?? waysOf(a, m, prefs).at(-1)!.line).join(" "),
    installed: !!command,
    ...version,
    ...(command ? signIn : { needs: a.install, install: a.installCommand }),
  }
}

/** A command line split into words, as a shell would for the simple cases: spaces separate,
 *  quotes ("…" or '…') keep spaces in, a backslash keeps the next character. No variables, no
 *  globs, no pipes: it is run as one program with its arguments, never through a shell. */
export function splitCommand(line: string): string[] {
  const words: string[] = []
  let word = ""
  let quote: string | undefined
  let started = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!
    if (quote) {
      if (c === quote) quote = undefined
      else if (c === "\\" && quote === '"' && i + 1 < line.length) word += line[++i]
      else word += c
    } else if (c === '"' || c === "'") (quote = c), (started = true)
    else if (c === "\\" && i + 1 < line.length) (word += line[++i]), (started = true)
    else if (/\s/.test(c)) {
      if (started) words.push(word)
      word = ""
      started = false
    } else (word += c), (started = true)
  }
  if (quote) throw new Error("A quote in the command is not closed.")
  if (started) words.push(word)
  return words
}

/** A short name for a custom command: its program's name ("my-agent" for /opt/my-agent --acp). */
export const customName = (command: string[]) => path.basename(command[0] ?? "agent") || "agent"

/** The folder an agent is started in: the person's home (on this computer unless said). Its
 *  conversations each say their own. */
export const agentHome = (m: Machine = thisMachine()) => m.home
