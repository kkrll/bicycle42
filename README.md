<img src="assets/icon.png" width="96" alt="Bicycle42">

# Bicycle42

A bicycle for two: the designer and the agent.

Bicycle42 is a desktop app for reviewing a web page together with a coding agent. The page under
review fills the window. You click or draw on it and type a note, or change it directly in edit
mode (DOM tree, raw CSS, drag), and each note goes to a coding agent, which makes the change in
the code while you keep going: one the app runs over [ACP](https://agentclientprotocol.com)
(Claude Code, Codex, Antigravity, OpenCode, Mistral Vibe, Grok Build, Pi, or any other ACP
agent), on this computer or on another one over ssh.
It is for designers who work with a coding agent, and it is open source.

<picture><source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/annotate-dark.png"><img src="assets/screenshots/annotate.png" alt="Annotate: a note drawn on the page's photo, sent, and the agent at work on it"></picture>

| Edit | Design system | Motion |
| --- | --- | --- |
| <picture><source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/edit-dark.png"><img src="assets/screenshots/edit.png" alt="Edit: the page's tree, an element's styles and its CSS, changed in place"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/design-system-dark.png"><img src="assets/screenshots/design-system.png" alt="DS: the page's variables, a colour changed with the OKLCH picker"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/motion-dark.png"><img src="assets/screenshots/motion.png" alt="Motion: an animation's keyframes, duration and easing on a timeline"></picture> |

## Requirements

- For the packaged app: a Mac with Apple silicon, with macOS 13 or newer. That is the only one
  for now; from source it also runs on Intel Macs, Linux and Windows.
- An agent: one of Claude Code, Codex, Antigravity, OpenCode, Mistral Vibe, Grok Build or Pi
  installed and signed in on this computer (Claude Code, Codex and Pi are reached through their
  ACP adapters, which the app installs the first time, at the version it pins), or on another computer you reach with `ssh` (it
  needs Node 18 or newer there for the app's helper, and 22 or newer for an adapter).
- Node 22 or newer with npm, for the agents that run on this computer. The packaged app opens
  without it and does not bring one.
- git, for the repo's branch and changes when the agent runs on this computer.

## Install

```bash
curl -fsSL https://bicycle42.com/install.sh | sh
```

The script downloads the latest release, checks it against its checksum and puts `Bicycle42.app`
in `/Applications`, or in `~/Applications` when that one can't be written to. An older copy there
is replaced only once the new one is whole. If Node is missing or older than 22 it says so, and
installs the app all the same. Run it again to update, or let the app do it: it looks for a new
release when it starts and every six hours, and offers to restart into it.

The app is not signed with an Apple Developer ID, so macOS (Gatekeeper) blocks a zip you downloaded
with a browser from the [releases page](https://github.com/kkrll/bicycle42/releases): open the app
once, then allow it under **System Settings → Privacy & Security → Open Anyway**. The install script
avoids this, since what `curl` downloads is not marked as coming from a browser.

## Run from source

Needs Node 22 or newer, with npm or Bun.

```bash
cd app
bun install          # or: npm install
bun run start        # or: npm start. Builds, then opens the app
```

`bun run pack` (or `npm run pack`) builds a real app for this computer in `app/release/`, with
its own name (and, on a Mac, its icon). It makes no zip and no installer.

## First launch

1. **Connect.** Under **Agents on this computer** the app lists the agents it knows how to run,
   each with its mark and how it stands: ready, not installed (with the one command that
   installs it, to copy), or needing you to sign in (with the command that signs in, to copy:
   a Start there would only fail). Back in the window after a terminal, those rows are looked at
   again. Press **Start** beside one; **Command**, under the pointer, shows what the app runs. The app
   runs it with your own login of it, and it works in this computer's folders. Any other ACP
   agent works too: type the command that starts it. What an agent can't do (copy a
   conversation, put one away, summarise it) the app leaves out.
   Under **Another computer (ssh)**, type the computer your code is on: `user@host`, or a name
   from your `~/.ssh/config` (a Tailscale name works the same), and press **Connect**. The app uses
   your own `ssh`, keys and config, and never asks for a password: if that computer's key is not
   known here yet, or it wants a password, it says so, and running `ssh <host>` once in a terminal
   sorts it out. It puts a small helper in `~/.bicycle42` there (with that computer's `node`), and
   lists the agents installed there, each with how it stands; **Start** runs one there, in that
   computer's folders. When this computer sleeps or the network drops, the agent keeps working
   there: the banner says the computer can't be reached, notes wait, and the app connects again by
   itself (**Retry** tries at once) and shows what the agent did meanwhile. The site the agent
   starts there on its `localhost` is forwarded over the same connection and opens here; an
   address that is not that computer's own is shown with **Open it here**, never opened by
   itself. Each computer's sites keep their logins and storage apart from every other's.
   If the agent offers more than one model, you then choose the one new conversations start
   with; it can be changed any time under the chat box.
   Every agent you start is remembered: the connect screen lists the ones on other computers and
   those started by a typed command under **Connected before**, and going back to one brings back
   its repo, page and notes.
   An earlier Bicycle42 also connected to an OpenCode server by its address and password. That
   is no longer supported: OpenCode is one of the agents above, and a server's computer is
   reached over ssh. A server saved then is not connected to again, its password is removed, and
   the connect screen says so once; its notes stay on disk.
2. **Open the repo**: the folder that holds the site's code ("Where should Claude Code
   work?", or "… work on dev-box?" for an agent on another computer, whose folders you browse
   then). The agent's own recent folders come first; on this computer, also those another
   agent here worked in. The agent works there, and you can talk to it from then on.

The panel's top row says who works where: the agent's mark with the connection's dot, its name
(and after it the computer it runs on, for an agent there over ssh), and the repo's path, `~`
for your home folder (that computer's, for an agent there) and cut in the middle when the panel
is narrow. Pressing the agent's name lists the agents to switch to, the one in use checked, and
**Connect another agent**; pressing the path
lists the projects; the sliders at the end open the settings.
3. **Open the site.** Type your dev URL in the top bar, for example `localhost:3000`. If the
   site is not running, press **Ask the agent to start it**: it starts the dev server (or serves
   plain HTML), is told whether the app is on its computer or another one so it gives an address
   that opens here, asks when it needs something, and the app opens the address it reports.

A dev server the agent started keeps running after its reply, as long as the agent does: it
ends with the agent's process, when the app quits or uses another agent.

After that, the app reopens the last page with its notes and conversation. An address works in
the repo that is open: the same one (`localhost:3000`) in another project is that project's
site, with notes and a conversation of its own. Within a project the conversation stays where
it is when the page goes to another address (another port, the live site, a sign-in page and
back): only the notes shown are that address's.

**A conversation is a day's.** What is asked here is small and of the moment, so yesterday's
conversation is mostly stale context: the first thing said on a later day (the day turns at
4 am) starts a new one, and the earlier one stays in the list (open the list, `Enter`). Not
while the agent is working, asked something or owed a note, and not in a conversation opened
from the list: that one is gone on in. `/new`, `/clear` or `mod+N` start a new one at any time.
`/undo` in a new conversation reaches the last change an earlier one made, and says so.
Press Enter again to confirm. If a newer change arrives or you switch conversations,
run `/undo` again to see what it would take back.

**Another project:** the project's name in the panel, or the **+** beside the conversation's
name, lists the agent's projects (type to narrow, `↑` `↓`, `Enter`; `mod+1`…`9` for the first
nine; a path starting with `/` opens any folder). Behind the **+** the list starts with a new
conversation in the open project. A project
opens on the page it was last on, with its notes and conversation, or with no page yet. Each row
says which agent and computer the project is on; the projects of agents used before are in the
list too, and choosing one starts that agent first.

**Conversations:** a conversation is named after the first thing you say in it, a note or a
message; `/rename`, or the pencil in the list, gives it a name of your own, which is kept. The
conversation's name (or `mod+shift+K`) opens the list of the project's conversations, newest
first, each with the number of this site's notes that went to it; the open one has its dot filled
and its name heavier. The list starts with **New conversation** (`mod+N` from anywhere), and the
cursor in its search: `Enter` or `↓` from there goes to the newest conversation that is not the
open one, so going back to the one before is the list's key and `Enter`. Picking one leaves the
cursor in the message box. Typing narrows it by name and by what the notes said. A row can be pinned to the top, renamed, archived (it leaves the list and can be brought
back from **Archived**) or deleted for good; archiving or deleting the open one opens the
most recent other one.

**The notes' badges** read the same in the list and on their pins on the page: outlined waits
its turn, a pulsing outline is being worked on, filled is done, red failed, a broken outline is
stopped, taken back or not sent yet, and a grey one (`alt+Enter`) runs in parallel. A note whose
agent asks you something (a permission, a question) moves to **Needs you**, its pin and its turn
stop pulsing and say **Waiting for you**, and the turn's clock stops until you answer. The request
takes the room it needs under the conversation; `Enter` is its **Allow once**, and when the change
it would allow is folded away, the first `Enter` shows it. Holding the key down won't approve
the change or answer the next request. A request from a conversation that is
not the open one says which (in “Pricing page review”), or that it is the background note's. While the agent works, **Stop** stays
to the left of **Send**. You can send a picture on its own with either **Send** or `Enter`.

**Compare:** once a note's turn has ended and the page has settled, the note keeps the whole page
as it was shown when the turn began and as it is then, at the same size and scroll (a turn of chat
alone is not pictured, and the notes that finished in one turn share one pair). **Compare the
page before and after**, in the note, shows them: a line to drag across (`←` `→`), one faded over
the other, or the page greyed out with every pixel that changed marked.

**A note, opened:** click a note in the list and it takes the panel, above the message box,
with **Notes** (or Esc) to go back and arrows to the note before and after. It shows what the
note says and, once the agent is done, what came of it. Its area as it was when
you made the note and as it is now the agent is done (the second picture is taken only on the
page the note was made on, at the same window width); what changed in the code for it (its own
changes only: the agent gets one note at a time, the others wait in the app); and two things to do when it is not right:
**Follow up** on it in the conversation, or **Take back** what the agent did. A result that is
right needs nothing: a done note counts as accepted unless it is taken back. Take back first
says which way it will go. The app keeps its own snapshots of the folder at every turn of the
agent's (on the computer the agent works on), and puts back the lines that note changed,
keeping everything changed since (by the agent or by hand); the conversation keeps the note,
and the agent is told in a line at the start of your next message. When later work changed the
same lines, or another conversation worked in the folder at the same time, the agent is asked to
reverse it. The question names the files the app would put back: anything changed in them
during that turn, by you in your editor too, goes back with it.
A note stays with the conversation it was sent in. When that is not the open one, the note says
which ("In Pricing page review"), Follow up opens it before starting the message, and Take back
acts there.
A note that still waits for its turn is in the list and not in the conversation; opened, it
says so and has **Remove from queue**, which takes it out and leaves it on the list, stopped,
with Retry.

**Follow up** opens an empty reply with the note number and a short quote. Your draft,
including its pictures and mentions, comes back when you send the reply or cancel it with
`Esc` or **×**. Pending edits stay out of the reply. The reply starts a separate turn in
the conversation. The note’s **Take back** still applies to the original turn.

For other messages, choose **Leave out** beside Edit, Motion or Design System changes to
keep that work on the page without sending it. Choose **Include** to send it with your
next message. The choice lasts until you change it or restart the app.

**Checkpoints and commits:** `/checkpoint name` marks a point in the conversation. Its line
has **Return here**, which puts back the files the agent changed since, from the app's own
snapshots (the conversation stays as it is; `/redo` brings the files back until you say
something new). A note the app took back is brought back by `/redo` too, until the next message. When the repo
has uncommitted changes, the conversation's header shows how many lines are added and removed;
open it for the branch, the files and a commit message started from the finished notes, and **Commit**
asks the agent to commit everything, without pushing.

**Model and reasoning** share one button below the message box. The conversation keeps its
model. Click the button to adjust reasoning if the model offers it. To use a different model,
change **Default model** in Settings and start a new conversation.

**Context:** a long review fills what the agent can keep in mind. From half full, the message
box shows how full it is, as a percentage beside the model (hover for the numbers); from 80% it
turns amber. While the agent has nothing left to do it also reads **Compact**, when the agent
offers `/compact`: between rounds of notes is when a summary loses least. Press it and then
**Compact**, or type `/compact`: the agent summarises the conversation so far and continues
from the summary. That cannot be undone, so it asks first.

The app makes three sounds: a rising one when the agent asks something or wants permission, a
falling one when a note fails or the agent is lost, and a single note when the agent has
finished everything you sent. They can be turned off in the settings (the agent's button, in the
panel's conversation row), where reloading the page after a note is switched too.

The top bar has the mode: **Preview** (the page as it is, without the notes' pins), **Annotate** (point at something
and say what to change), **Edit** (change the page itself, then press Send) and **Motion** (see
what moves on the page, change one animation, then send it), with **Draw** (the pencil) beside
them, and **Figma** and **Paper** after the address: each starts that tool's own Chrome extension on the
page, which copies what you pick there to the clipboard, to paste in Figma or Paper as layers.
The page goes to Preview first, since the extension's picker takes the clicks. The extensions are
not shipped with the app: the first press of each downloads it from the Chrome Web Store, checks
its developer's signature and keeps it in the app's data folder. Paper's needs no account;
Figma's asks you to log in with Figma once, in a window of its own (Figma's "Continue with Google"
is likely to be refused there, as Google refuses sign-ins inside apps: use email or SSO). Settings
has a switch for each button: off, the button goes and that extension stops running. In a narrow window the address gives up its width first; past that, each mode's name goes
under its icon. Left of the address, **Desktop | Phone** shows the page as wide as its pane or as a phone
has it; which phone (iPhone SE to iPhone 18 Pro Max, a Pixel, a Galaxy) is the list above the
page. The window draws the phone around the page: its screen's shape with a faint ring and the
status bar above (the time, the camera's island, notch or hole, signal and battery, in the page's
theme-color, else its background, with black or white ink). The page runs to the screen's bottom
edge, as in iOS 26's Safari, and gets the screen less the status bar; the home indicator (dark on
a light page, light on a dark one) and the screen's rounded bottom corners are drawn over it, in
every mode and in no note's picture. In Preview the mouse acts as a finger: no hover, taps, a coarse
pointer; in the other modes it is a mouse again. A phone taller than the window is drawn smaller,
whole, and still laid out at its real size. The notes and the conversation are at the window's left; a phone's page sits next to
them, with the mode's panel on its right: Edit's inspector, Motion's animations, and in Preview
and Annotate what the page is at this phone's size (what sticks out past the screen, tap
targets under 44 px, inputs that make iOS zoom) and the files the agent changed.

### Open in Zed

In Settings, turn on **Zed button** beside Figma and Paper to add a top-bar shortcut.
The button opens the project when nothing is selected. The Zed icon beside a changed
file opens that file. For SSH projects, Zed runs locally and makes its own SSH
connection to the project's computer. Install the Zed CLI (`zed` or `zeditor` on Linux).

In Edit, right-click an element on the page or in the tree and choose **Open in Zed**.
The app tries the component first, then matching CSS rules from last to first. If none
resolve, it opens project file search. The inspector’s Zed icon lets you choose a source directly.
**Review → Open in Zed** (`mod+shift+O`) uses the same lookup or opens the project
when there is no selection.

Locations depend on the development server and framework. Edit reads React development
source locations and creation stacks, Vue component and inspector paths, and Astro source
attributes. A linked stylesheet may only identify the file. Build tools can shift line numbers.

When class names are generated, try a visible label like `Add to cart` in the Zed picker.
In Git projects, four or more characters also search for exact text in source files. Results
include line numbers. Only files inside the open project can be opened.

### Group, insert and move in Edit

- Select an element, then Shift-click another sibling on the page or in the tree. Press
  `mod+G` to group the whole range in one div. The inspector selects the new div for styling.
- Right-click a tree row and choose **Insert div inside** to append an empty div. The dashed
  48 px placeholder helps you select it and stays out of the code sent to the agent.
- Right-click a tree row and choose **Move into…**, then click the destination on the page
  or in the tree. The element goes last inside that container. Esc cancels the move.

These edits preview on the page, support undo and redo, and go to the agent with your CSS.
Delete on the new div or moved element removes that preview and restores the original.

### Another round of variants

Select an element in Annotate and type `/variants` in its note. Bicycle42 asks the agent
to save the original and the first working option together, then add the other four.
On a site with hot reload, you can try the first option in place while the agent
works on the rest. If your agent saves everything at once, all five appear together.
Stars and your selection survive reloads. If your framework recreates a component,
it can reset local state such as text you typed into a preview.
The panel stays at the bottom of the viewport as you switch options. When several
groups are present, use the upper row to move between them.

To see when the first option appeared, when all five were available and when the
agent finished checking them, run `bun run timings` from the `app` directory on the
computer displaying the page. See [local timing logs](app/README.md#how-long-variants-takes).

- **Compare** opens only when requested and shows the live options together. Smaller components sit side by side and
  wider ones stack at their usual width. Use the components as you would on the page,
  including inputs and menus. Actions such as submitting a form still have their usual effect.
  Click an option’s label to select it, then **Done** to see it alone.
- **Remove** hides an option immediately. Press `⌘Z` on Mac or `Ctrl+Z` elsewhere to
  bring it back. Touch users can tap **Undo**. Neither sends a note
  or edits the project. The next round replaces discarded options and Keep removes the
  temporary alternatives from the source.
- **+5** immediately requests five fresh options and keeps the original.
- **☆** pins an option for the next round. Pin options 2 and 4 and click **+3** to
  replace the other three. There’s no annotation to fill in or send.
- **Keep** opens a short `/keep` note for the option on screen, including Original.
  You can edit it or cancel before sending. Pins do not affect which option Keep chooses.

Use **★ Favourites** in Compare to narrow the view to the options you starred.

You can decide while the agent is still working. Sending **Keep** or clicking **+N**
asks Bicycle42 to stop the generation for that group and run your request next.
The agent keeps the files already written so it can work from the option you saw.
Opening or cancelling a Keep note, closing Compare, starring and removing options
all leave generation running.

### Code Mode for local and SSH agents

ACP agents that support stdio MCP get a Bicycle42 tool called `execute`. It runs
short JavaScript programs in a QuickJS sandbox on the computer displaying the page.
For an SSH agent, the existing helper carries requests and replies over the same SSH
connection. There’s no additional sign-in, plugin or network port to configure.

With this tool, `/variants` asks for a quick check of the live options after the
last save and a brief reply. Only visible options can be measured. Open Compare
to see all the options together. On `/keep`, the agent removes temporary alternatives and checks
the chosen version for layout and interaction issues.
`/show-states` and `/knobs` ask it to check the states and controls it creates
and restore your previous choices. `/layout` asks for checks at 320, 390, 768
and 1440 CSS pixels. `/mobile` focuses on the two narrower widths. Agents
without the tool can still use the same slash commands.

| Ask the agent | What it can use |
| --- | --- |
| “Star the editorial variant and compare it with the original.” | `b42.variants` lists, inspects, selects, stars, discards, restores and compares options. |
| “Show the empty state of the feed.” | `b42.states` lists and switches the instances created by `/show-states`. Key `"0"` returns to the live instance. |
| “Set blur to 12 and turn off glow.” | `b42.knobs` lists, sets and resets existing controls from `/knobs`. Values update in the panel and on the page. |
| “What’s clipping the selected card?” | `b42.canvas` reads the current selection in Edit or Annotate, its measurements and computed styles. |
| “Try a little more space inside this card.” | In Edit, `b42.canvas.set("padding", "16px")` previews a change on the selection. `diff()` shows changes and `reset()` reverts the preview. |
| “Let me try this page at four widths.” | `b42.viewport.compare()` opens the responsive board. `compare(false)` closes it. |
| “Check for overflow on phones.” | `b42.viewport.set(390)` changes the layout width. `b42.audit.run()` checks the page at that width. |
| “What if we used a warmer accent throughout this page?” | `b42.tokens.list()` finds existing tokens. `set(name, value)` previews a value wherever that token applies. |
| “Try a quicker transition.” | In Motion, `b42.motion.list()` identifies animations. `set(key, "duration", 180)` tries 180 ms and `play(key)` replays it. |

The responsive board loads the current URL in four interactive panes. They
share your site login, but each starts a fresh page. For an unsaved form or
an active style preview, check the page in place with `viewport.set()`.
You can also end a size check with **Reset** in the top bar.

For a responsive check, run the following in Code Mode. Each resize waits for the
page to lay out before the next command. Use `finally` so a failed check also
restores the original device and viewport.

```js
const reports = []
try {
  for (const width of [320, 390, 768, 1440]) {
    await b42.viewport.set(width)
    reports.push(await b42.audit.run())
  }
  return reports
} finally {
  await b42.viewport.reset()
}
```

Audits flag potential problems for review. A horizontal scrollbar may be
intentional, and a width check alone cannot verify touch behavior or zoom.
Use `b42.audit.run("selection")` to narrow the check to a selection. The report
distinguishes measured contrast and page overflow from likely clipping and
uneven spacing. Check `unmeasured`, `truncated` and `limits` for gaps in coverage.

Token previews use the active rule, so a change in a dark theme may apply
only to that theme. Review changes in Design system or ask the agent to call
`b42.tokens.diff()` and `b42.tokens.reset(name)`. In Motion, use
`b42.motion.diff()` and `b42.motion.reset(key)` to review and revert timing
previews. Neither tool sends a note on its own.

Canvas previews join your unsent edits. You can undo them in Edit and review them
before sending. The agent can style up to 20 selected elements at once. Its
`reset()` removes only Code Mode previews on the current selection and leaves
your own edits in place.

For example, after `/knobs` the agent can look for a control by name and preview a change.

```js
const knobs = await b42.knobs.list()
const blur = knobs.find(k => k.key === "blur" && k.type === "range")
if (blur && blur.min <= 12 && blur.max >= 12)
  return await b42.knobs.set(blur.key, 12, blur.group)
return knobs
```

The commands act on the open project’s preview. They don’t send notes or edit source
files. **Keep** still lets you review the note before the agent writes a design into
the project. If the connection drops during a script, check the page before asking
the agent to repeat it. Some changes may already be visible. The toolbar also works
with agents that don’t support MCP.

### Knobs to tune a change by hand

End a note with `/knobs`: "add a mesh gradient here /knobs". The agent makes the change and
leaves a few controls for it: sliders, choices, colours, switches. A panel at the bottom left
shows them, and the page follows as you move them. `/knobs` alone on an element changes
nothing and only makes what is already there adjustable.

- Drag anywhere along a slider; hold `Shift` for fine steps, or click it to type a value.
  Drag the panel by its name.
- **Reset** puts back the values the agent started with.
- **Add** opens a `/knobs` note to ask for more controls.
- **Keep** opens a short `/bake` note with the values on screen. The agent writes them into
  the code and removes the knobs. You can edit it or cancel before sending.

Values you set last through reloads until the tab closes. The knobs are temporary code in
your project until you send **Keep**.

## Keys

`mod` is `⌘` on macOS and `Ctrl` elsewhere. `?` (outside a text field), or **Help ▸ Keyboard
Shortcuts**, shows the window's keys in a sheet; the **Review** menu has the modes, Draw, the
page's address, the panel, a new conversation, the list of conversations and Stop, each with its key. Once the mode switch
has the keyboard, `←` `→` (and `Home`, `End`) go along it.

| Modes, anywhere | |
|---|---|
| `mod+U` | Preview; again, back to the mode you were in |
| hold `alt+A` | Peek: the page without the layer while held (your unsent edits stay on). Hover reaches the page, clicks don't. From anywhere: the page, the note's box, the chat's box, the address, a panel |
| `H` | Hold hover: what the pointer is over stays hovered (its `:hover` styles, and what the page's scripts opened on it), so a tooltip or a menu can be pointed at for a note or selected. `H` again lets go. Outside a field; in Edit also the tree's right-click **Hold hover** for the row's element |
| `mod+P` / `mod+O` / `mod+I` | Annotate / Edit / Motion |
| `mod+shift+P` | **Draw**: draw on the page |
| `mod+shift+B` | **Board**: a canvas of the site's live frames in rows: the page four ways (a phone's and a desktop's, light and dark, scrolling and following links together; **Show** in its bar chooses which sizes, of Phone, Tablet, Desktop and Wide, and which themes, and the choice is kept), the site's other pages linked from it, the ready takes, and any you add with **+**. A frame's name opens it on its own; again, or `Esc`, back to the page |

| Board | |
|---|---|
| drag, or two-finger scroll / wheel over the canvas | Pan (the wheel over a live frame scrolls its page) |
| pinch, or `mod`+wheel | Zoom about the pointer (over a live frame too) |
| `shift+1` / `shift+0` | Fit everything / 100% |
| double-click a frame | Zoom to it |

| Flow (`/flow`'s map) | |
|---|---|
| `↑` `↓` `←` `→` | The step before, after, or on a branch; the page goes to the one you stop at |
| `Enter` | Bring the page to the step again |
| `F2`, or double-click | Rename the step |
| `Delete` | Take the step out. A branch only it led to goes on from the step before it |
| `mod+Z` / `mod+shift+Z` | Undo / redo: your edits, and the map the agent last changed. A build starts afresh |
| drag / wheel, pinch or `mod`+wheel | Pan, or move a step / pan, zoom about the pointer |

| Annotate mode | |
|---|---|
| click / `shift`+click / drag | Select an element / add one / select an area |
| `alt`+drag, or the pencil button | Draw. A line selects what it crosses, a closed loop what it encloses |
| `↑` / `↓` | Parent / child element, while the note is empty |
| `Enter` / `alt+Enter` | Send the note / send it to the background conversation |
| paste a picture | Attach it as a reference |
| `Esc` | Cancel the note; again for Preview |
| `mod+L` / `mod+K` / `mod+J` (or `mod+\`) | URL bar / chat box / show or hide the panel (notes and conversation) |
| `mod+N` | A new conversation in the open project, the cursor in its box |
| `mod+shift+K` | The project's conversations (the list under the conversation's name); again, closed |
| `mod+shift+C` | Copy the page's address (the whole of it, not what the URL bar shortens it to) |
| `mod+R` / `F5` | Reload the page (from the page, the chat box or the inspector) |

| Edit mode | |
|---|---|
| click, or a row of the tree | Select an element |
| drag an element / an edge / a gap | Move it among its siblings (in flex, grid or a stack of blocks) / resize it / change the gap |
| drag a padding or margin band | Change that side (`shift`: the opposite side too). A side without any shows a short bar to grab |
| hold `mod` while dragging | No snapping |
| `Enter` / `shift+Enter` | Into the selection (the child the way out came through, else its first) / out to its parent, as in Figma. `↑` and `↓` do the same. On an element with words and nothing further in, `Enter` edits the words |
| `mod`+click | Select what is under the pointer whatever is in the way: the selection's own handles and bands, or the page keeping the pointer off it (an icon in a button, a disabled control). Again at the same place: the one behind it (what a link stretched over its card covers). With `mod` held, the hover shows which |
| double-click text | Edit it in place. With elements inside (`Read the <a>docs</a> first`, an image, a line break), the words around them: what is inside stays, and each run of words is its own edit |
| `Delete` | Hide the selection (a copy made in this batch is taken out, with the copies made of it) |
| `mod+G` | Wrap the selected element or Shift-clicked range of siblings in a new div and select the div. Press `Delete` on the new div to unwrap it |
| `mod+D` | Duplicate the selection: a copy right after it (without its ids), selected, to edit like any element. The note asks the agent for the copy, and edits made in it say so |
| `S` | Open the **States** playground. Choose hover, focus, active, disabled or checked when available. Use **Content** to compare text variations alongside the original. Style edits apply across the matrix. Switch the backdrop, arrange states in rows or columns, and zoom or fit. Scroll to pan when zoomed in. Hover that comes from a parent (`.card:hover .btn`) and states the page's script sets (`aria-expanded`, `data-state`) are not shown. `S` again or `Esc` puts the page back |
| `↑` / `↓` in a computed value | Step the number at the caret by 1, as in DevTools (`shift`: 10, `alt`: 0.1, `mod`: 100); on a keyword (`center`), the property's keyword before / after it. `Tab` / `shift+Tab` go from one computed value to the next |
| double-click a number or keyword in the style boxes, then `↑` `↓` | The same in Element styles and Global, for what is selected (it stays selected, so the next press goes on). With a caret alone the arrows move it from line to line, as in any text box |
| drag a computed value's name | Change its number, 1 a pixel (`shift`: 10, `alt`: 0.1); `Esc` puts it back. A click copies the line into Element styles |
| typing CSS in the inspector | A list of property names, then of the property's values and the page's own CSS variables (design tokens) the property takes, as `var(--name)` with their value (`ctrl+Space` opens it too; `--` or `var(` lists only the variables) |
| click the swatch beside `color` or `background-color` | Browse the page’s colour variables when available. Preview with the arrow keys, apply with Enter or cancel with Esc |
| a computed value equal to a page variable | Its name shows after the value (`padding 16px --space-4`; a length only under a name of its kind); a click writes the value as `var(--space-4)` |
| double-click a `var(--space-4)` in the style boxes, then `↑` `↓` | The next step of that token's scale (`--space-1`, `--space-2`, … by size), live; it stops at either end. The note then names the token: `gap: 16px → 24px (var(--space-6))`, and the agent is told to use it |
| `↑` `↓` in that list, then `Enter`, `Tab` or a click | Show each value on the page / take it; `Esc` closes the list and puts back what was typed |
| `mod+Z` / `mod+shift+Z` | Undo / redo |
| `mod+Enter` (`Enter` in the note's field), or **Send** | Send all the edits as one note (`alt` too: to the background conversation) |

**Trying different content in States**

Select a control to compare each text variation across its interaction states. On larger selections such as cards, forms and tables, the original keeps its interaction states and each variation appears once in its default state. Select a whole table to preserve column widths.

- **Short**, **Long** and **Double** change each eligible piece of text separately. Long includes an unbroken word to reveal overflow. **Blank** clears text while keeping the elements and rows in place.
- **Right to left** uses sample Arabic words of comparable length and changes the reading direction. The words are generated locally and do not translate the page.
- **Custom** lets you change up to eight fields. Unchanged fields keep their original text. Content previews disappear when you leave States and never enter the edit batch.

The playground skips hidden text, icons and recognizable numeric values such as prices. It reads ordinary text nodes and supported text fields. Shadow DOM, CSS-generated text, image descriptions and accessible names supplied through attributes are outside the preview.

| Motion mode | |
|---|---|
| click on the page, or a row of the list | Open what moves it (a row's elements are outlined while the pointer is on it) |
| click a grip / drag it | Show that frame / move the keyframe in time (hold `mod`: no snapping to 5%) |
| click a bar | Select the stretch between two keyframes, to change its easing |
| press twice on a lane | Add a keyframe there |
| `Space` / `←` `→` | Play or pause / step (`shift`: bigger steps) |
| `Delete` | Remove the selected keyframe |
| `mod+Z` / `mod+shift+Z` | Undo / redo |
| `↑` `↓` then `Enter` in a property or easing field | Pick from its list |
| `Enter`, or **Send** | Send the open animation as one note, with the words typed for it |
| `Esc` | The keyframe, then the animation, then back to Annotate |

Keyframes belong to their name, so a change to them changes every element that plays them (the
timeline says how many); **Duplicate** gives the element a copy of its own. Duration, delay,
easing and the rest belong to the element.

In the chat box, `/` lists commands: the app's own (`/compact`, `/new` or `/clear`, `/undo`, `/redo`,
`/rename`, `/fork`, `/checkpoint`), then the agent's own. `@` names a file of the site's code.

## Not built yet

- A Developer ID signature and notarisation, Intel Mac builds, and Linux and Windows packages.
- Tabs and device widths.
- Edit mode still lacks arbitrary HTML editing and insertion of elements other than divs and copies.

The full list is in [app/README.md](app/README.md).

## Test

```bash
cd overlay && bun install && bun run test  # the in-page layer, in headless Chromium
cd app && bun install && bun run test    # unit tests, then the app in headless Electron
```

## Licence

MIT, see [LICENSE](LICENSE).
