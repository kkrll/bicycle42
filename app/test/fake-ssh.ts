// A stand-in for the system's `ssh`, for the tests of another computer (src/main/ssh.ts): the
// "other computer" is this one, under a home folder of its own, so the helper, its daemon, attaching,
// a connection that drops, the agent's output kept meanwhile and every Machine call are tested end
// to end without an sshd. The app is pointed at it with B42_SSH (a script that runs this file).
//
//   B42_FAKE_SSH_ROOT   its folder: home/ is the other computer's HOME; `master` is there while the
//                       shared connection is; `down` makes every call fail as an unreachable host
//                       does; sessions/<pid> for each command running "there" (kill them to drop
//                       the connection); forwards/<port>.pid for each port forward
//   B42_FAKE_SSH_FAIL   what ssh says on stderr before it fails (exit 255): a host key not known…
//   B42_FAKE_SSH_PATH   the other computer's PATH (no node on it, say)
//   B42_FAKE_SSH_SHELL  its login shell's name in SHELL (/bin/sh), what the probe asks for a PATH
//   B42_FAKE_SSH_LOGIN  the login shell that runs the command line, as sshd runs it (`<it> -c
//                       <command line>`; /bin/sh unless said): one that reads only some syntax
//                       (fish's, csh's) or none (Windows's) shows what the app's command lines need
//   B42_FAKE_SSH_BIND   "there=here" pairs, ";"-separated: the other computer sees folder `here`
//                       at path `there` (a mount namespace, `unshare -rm`), so the same path is two
//                       folders, one on each computer
//   <root>/mute         while it is there, what commands print never reaches the app (a link
//                       gone half-open: an answer lost on its way back)
//   <root>/sent         when it is there, what the app writes to commands is added to it
//   <root>/commands     every command line run there, one per line (a newline in it as "\n")
//
// What it understands of ssh: -o, -O check|exit|forward|cancel, -L, -f -N (a master), -T, --,
// a host, and the command, run with `sh -c` there. It refuses a call without BatchMode=yes, or
// without agent and X11 forwarding turned off.
import { spawn } from "node:child_process"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"

const argv = process.argv.slice(2)

if (argv[0] === "__proxy") proxy(Number(argv[1]), argv[2]!, Number(argv[3]), argv[4]!)
else main()

/** A port forward: the local port's connections go to host:port. */
function proxy(local: number, host: string, port: number, pidFile: string) {
  const server = net.createServer((sock) => {
    const to = net.connect(port, host === "localhost" ? "127.0.0.1" : host)
    sock.pipe(to).pipe(sock)
    to.on("error", () => sock.destroy())
    sock.on("error", () => to.destroy())
  })
  server.listen(local, "127.0.0.1", () => {
    fs.writeFileSync(pidFile, String(process.pid))
    process.stdout.write("listening\n")
  })
  server.on("error", (e) => {
    process.stdout.write(`failed ${e.message}\n`)
    process.exit(1)
  })
}

function main() {
  const root = process.env.B42_FAKE_SSH_ROOT
  if (!root) {
    process.stderr.write("fake-ssh: B42_FAKE_SSH_ROOT is not set\n")
    process.exit(255)
  }
  const home = path.join(root, "home")
  const opts: string[] = []
  let control: string | undefined
  const forwards: string[] = []
  let background = false
  let i = 0
  for (; i < argv.length; i++) {
    const a = argv[i]!
    if (a === "--") {
      i++
      break
    }
    if (!a.startsWith("-")) break
    if (a === "-o") opts.push(argv[++i]!)
    else if (a === "-O") control = argv[++i]
    else if (a === "-L") forwards.push(argv[++i]!)
    else if (a === "-f") background = true
    else if (["-p", "-i", "-F", "-l", "-J"].includes(a)) i++
  }
  const host = argv[i++]
  const command = argv.slice(i).join(" ")
  if (!host) {
    process.stderr.write("usage: ssh host\n")
    process.exit(255)
  }
  if (!opts.includes("BatchMode=yes")) {
    process.stderr.write("fake-ssh: the app must ask for BatchMode\n")
    process.exit(255)
  }
  // Nothing of the reviewer's is lent to the other computer, whatever their config says.
  for (const want of ["ForwardAgent=no", "ForwardX11=no", "ForwardX11Trusted=no"])
    if (!opts.includes(want)) {
      process.stderr.write(`fake-ssh: the app must ask for ${want}\n`)
      process.exit(255)
    }
  const fail = (said: string) => {
    process.stderr.write(`${said}\n`)
    process.exit(255)
  }
  if (process.env.B42_FAKE_SSH_FAIL) fail(process.env.B42_FAKE_SSH_FAIL)
  if (fs.existsSync(path.join(root, "down"))) fail(`ssh: connect to host ${host} port 22: Network is unreachable`)
  const master = path.join(root, "master")
  fs.mkdirSync(path.join(root, "forwards"), { recursive: true })

  if (control === "check") return process.exit(fs.existsSync(master) ? 0 : 255)
  if (control === "exit") {
    fs.rmSync(master, { force: true })
    for (const f of fs.readdirSync(path.join(root, "forwards"))) {
      try {
        process.kill(Number(fs.readFileSync(path.join(root, "forwards", f), "utf8")))
      } catch {}
      fs.rmSync(path.join(root, "forwards", f), { force: true })
    }
    return process.exit(0)
  }
  if (control === "forward") {
    if (!fs.existsSync(master)) fail("Control socket connect: No such file or directory")
    // [bind:]local:host:port, an IPv6 host in brackets ([::1]); one without them is refused, as
    // ssh reads its colons as the separators.
    const m = /^(?:[^:]+:)?(\d+):(\[[^\]]+\]|[^:[\]]+):(\d+)$/.exec(forwards[0]!)
    if (!m) fail(`Bad local forwarding specification '${forwards[0]}'`)
    const [local, there, port] = [m![1]!, m![2]!.replace(/^\[|\]$/g, ""), m![3]!]
    const pidFile = path.join(root, "forwards", `${local}.pid`)
    const child = spawn(process.execPath, [__filename, "__proxy", local, there, port, pidFile], { detached: true, stdio: ["ignore", "pipe", "ignore"] })
    child.stdout!.once("data", (d: Buffer) => {
      if (!String(d).startsWith("listening")) fail(`bind [127.0.0.1]:${local}: Address already in use`)
      child.unref()
      ;(child.stdout as unknown as { destroy(): void }).destroy()
      process.exit(0)
    })
    return
  }
  if (control) fail(`fake-ssh: -O ${control} is not known here`)
  if (background) {
    // A master: it is there until -O exit (or the test takes it away). Each one made is counted.
    fs.writeFileSync(master, String(process.pid))
    fs.appendFileSync(path.join(root, "masters"), `${process.pid}\n`)
    return process.exit(0)
  }

  // A command, run "there".
  const login = process.env.B42_FAKE_SSH_LOGIN ?? "/bin/sh"
  // A version manager's shims (mise, asdf, volta) find their node by the HOME they run under,
  // which "there" is not this computer's: they would install or pick another one. Left out, as
  // that computer would not have them.
  const shim = /[\\/](?:mise|asdf|rtx)[\\/]shims$|[\\/]\.volta[\\/]bin$/
  const PATH = (process.env.B42_FAKE_SSH_PATH ?? process.env.PATH ?? "").split(path.delimiter).filter((d) => !shim.test(d)).join(path.delimiter)
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, SHELL: process.env.B42_FAKE_SSH_SHELL ?? process.env.B42_FAKE_SSH_LOGIN ?? "/bin/sh", PATH }
  fs.mkdirSync(home, { recursive: true })
  fs.appendFileSync(path.join(root, "commands"), `${command.replace(/\n/g, "\\n")}\n`)
  const binds = (process.env.B42_FAKE_SSH_BIND ?? "").split(";").filter(Boolean).map((p) => p.split("=") as [string, string])
  const run = binds.length
    ? spawn("unshare", ["-rm", "sh", "-c", `${binds.map(([there, here]) => `mount --bind '${here}' '${there}'`).join(" && ")} && exec sh -c "$0"`, command], { cwd: home, env, stdio: "pipe", detached: true })
    : spawn(login, ["-c", command], { cwd: home, env, stdio: "pipe", detached: true })
  const sessions = path.join(root, "sessions")
  fs.mkdirSync(sessions, { recursive: true })
  const mine = path.join(sessions, String(process.pid))
  // The connection dropped: what ran there for it ends (its stdin closes, and it is hung up on).
  // Listened for before the session is said to be there: ended in between, it would stay said.
  process.on("SIGTERM", () => {
    try {
      process.kill(-run.pid!, "SIGHUP")
    } catch {}
    fs.rmSync(mine, { force: true })
    process.exit(255)
  })
  fs.writeFileSync(mine, command)
  const sent = path.join(root, "sent")
  process.stdin.on("data", (d: Buffer) => {
    if (fs.existsSync(sent)) fs.appendFileSync(sent, d)
  })
  process.stdin.pipe(run.stdin)
  run.stdin.on("error", () => undefined)
  const mute = path.join(root, "mute")
  run.stdout.on("data", (d: Buffer) => {
    if (!fs.existsSync(mute)) process.stdout.write(d)
  })
  run.stderr.pipe(process.stderr)
  run.on("close", (code, signal) => {
    fs.rmSync(mine, { force: true })
    process.exit(code ?? (signal ? 255 : 0))
  })
}
