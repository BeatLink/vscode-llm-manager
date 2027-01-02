# Companion extension: design

The Conversation pane's interface moves into a VS Code extension, drawn as a webview with ordinary
HTML, CSS and JavaScript. The Claude Code plugin stays as the engine. This page is the plan both
halves are built to; it changes with them.

## Why

A plugin draws its pane from a fixed set of elements that VS Code styles itself: button chrome and
padding can't be changed, there's no CSS, and pictures and diagrams have to be turned into SVG
first. A webview has none of those limits. But only a plugin can talk to the Claude session: give
Claude the `tasks` tool, send a prompt into the conversation, compact, brief subagents, watch git
calls, read usage. So each half does what only it can.

```mermaid
graph LR
  Claude -- tasks tool --> P[Plugin: state, rules, git, usage]
  P -- state --> S[(Unix socket)]
  S -- state --> E[Extension host]
  E -- postMessage --> W[Webview: HTML, CSS, JS]
  W -- clicks --> E
  E -- actions --> S
  S -- actions --> P
  P -- prompts, compact --> Claude
```

## Repo layout

One repo, one version number for both halves:

```
vscode-llm-manager/
├── .claude-plugin/marketplace.json   source: ./plugin
├── plugin/                            the plugin
│   ├── core/protocol.ts               the bridge's messages and rules, bundled by the extension
│   └── core/act.ts                    pane_act: what each click in a pane does, for every host
├── extension/                         the VS Code extension
├── antigravity/                       the Antigravity plugin: MCP server, hooks, and the view as an MCP App
└── docs/
```

The bridge's types live in `plugin/core/protocol.ts` rather than a top-level folder: an installed
plugin carries only `plugin/`, and the extension's bundler reads the file from there, so both halves
build from the same text.

Moving the plugin under `plugin/` changes the marketplace entry's `source`. The plugin's name and
store stay the same, so installs update in place.

## The bridge

The extension serves HTTP on a Unix domain socket; the plugin connects to it with `$.http.fetch`
and its `socketPath` option.

- **Where:** `$XDG_RUNTIME_DIR/vscode-llm-manager/<pid>.sock` (falling back to
  `~/.claude/vscode-llm-manager/run/`), `<pid>` the window's extension host process. The folder is
  created `0700` and refused if it is a symlink or another user's; the socket is `0600`. A
  `<pid>.json` beside it names the window's workspace folders and the extension's version. On start
  the extension removes the files of windows whose process is gone. A socket's path must stay under
  about 100 bytes (the system's `sun_path` limit), which is why the folder and names are short.
- **No network listener.** Nothing binds a TCP port. The traffic is plain HTTP inside a private
  socket file; TLS would add nothing a filesystem permission doesn't already give, and the plugin's
  `https:` over a socket is verified against a host name a socket doesn't have.
- **Finding the socket:** Claude Code's extension starts the session's `claude` process from the
  window's extension host, so the plugin walks its process's parents (`ps -o ppid=`) and takes the
  window whose pid is among them: exact, even with one folder open in two windows. Failing that
  (a session started in a terminal), the window whose workspace folder holds the session's working
  directory, the deepest first. No match, no bridge: the plugin's own pane stays, and it looks again
  every 10 seconds.

### Messages

All bodies are JSON; every message carries `v` (the protocol version) and `session` (the session id).

| Direction | Request | Body | Meaning |
|---|---|---|---|
| plugin → ext | `POST /hello` | `{ v, session, pluginVersion, cwd }` | A session connects or reconnects. The answer carries the extension's version. |
| plugin → ext | `POST /state` | `{ v, session, seq, pane, taken }` | The whole pane after a change: tasks, notes, decisions, usage, context, settings, git items. `pane.scope` is what of the repository's tree the session is bound to (`''` for the project), and absent when it is not. The notes are a list beside the items, as in the pane's file ([How it works](architecture.md#notes-in-the-file)), so an extension of an earlier version shows them too. `seq` grows by one each time; the extension ignores an older one. The plugin posts one at a time, reading each pane after the last post, so a higher `seq` is never an older pane. `taken` is how many of the view's actions (counted as `/actions` counts them) the plugin had applied when it read the pane; after a batch of actions it posts a pane even when they changed nothing. |
| plugin → ext | `POST /activity` | `{ v, session, at, kind }` | The person worked in this session: `kind` is `prompt`, `turn`, `press` or `focus`, `at` a timestamp. Feeds the view's second layer (below). |
| plugin → ext | `GET /actions?session=&after=` | `{ v, next, actions }` | A long poll: answered at once when actions wait after the `after`-th, else held up to 25 s. The plugin asks again with `after=next`; an action is dropped only once a later ask shows it arrived, so a lost answer is sent again. (The mods API's fetch resolves once the body is read, so a held stream can't be read line by line.) |
| plugin → ext | `POST /bye` | `{ v, session }` | The session ends. |
| plugin → ext | `POST /open` | `{ v, session, prompt }` | Opens a new Claude Code tab in this window (`claude-vscode.editor.open`) with `prompt` in its box, for op handoff. Answers `{ v, opened }`; `opened` is false (with `error`) when Claude Code is missing or the command failed, and extensions before 0.57 answer 404. Either way the plugin falls back to the `vscode://` link. |

A message for a session that hasn't said hello is answered 404, and the plugin says hello again; a
different `v` is answered 409.

Actions:

| `type` | Fields | The plugin does |
|---|---|---|
| `answer` | `id, uid?, text` | What a decision's option or the reply box does: settles a decision, sends the words to Claude |
| `comment` | `id, uid?, text` | A task's comment box: records the person's words and sends them to Claude |
| `run`, `done`, `drop` | `id, uid?` | ▶, ✓, ✕ on a row |
| `fold`, `expand` | `id, uid?, on` | Shows or hides a row's children (`fold`) or its details (`expand`); `on` says which way, so a repeated click can't flip it back |
| `foldAll` | `section`: `tasks` or `decisions`; `mode`: `expand`, `collapse` or `open` | Expand all, Collapse all, Expand open: of the tree's branches, or of the details of decisions while the filter shows those |
| `shut` | `section, on` | Shuts or opens a card (Tasks, Usage, Session, MCP servers) |
| `addTask` | `text` | The New task box; an issue's URL, `owner/repo#12` or `#12` is imported |
| `addNote` | `text, kind?` | The Add a note box, as a note or a decision |
| `removeNote` | `id, uid?` | A note's bin. |
| `ref` | `id, uid?` | Pressing an id: puts `<id> (<title>) ` into the prompt box |
| `bar` | `name`: `sync`, `summarize`, `proceed`, `handoff`, `finalize`, `delete` | The top bar's buttons; the view asks before `delete` |
| `compact` | | Compact now |
| `setting` | `key, value`: `autoCompact`, `autoClose`, `showDone` (true/false); `compactDepth`, `maxDepth`, `threshold`, `weeklyThreshold` (numbers from the pane's own choices); `noteKind` | The pane's settings; a value outside the choices is ignored |
| `confirmDelete` | `uids?` | Delete, on Claude's request to delete items. `uids` are the items of the request as it was drawn; what was added to it since goes on waiting |
| `keepDelete` | | Keep, on that request |
| `tickIssue` | `uid, on` | Ticks an item offered as a GitHub issue |
| `fileIssues` | `repo` | Files the ticked items; ignored when the offer is now for another repository |
| `keepIssues` | | Files none and drops the offer |

`uid` is the item's own number, which never changes, while an id can be another item's by the time a waiting click is
taken. The click counts for the item that was drawn, wherever it is by then, and for none once that is gone. The plugin
adds the `uid` to a click that has none, from the pane it posted last.

Links in the view (files and web addresses) are opened by the extension itself and never reach the
plugin.

The plugin is the only writer of state: the webview shows what the last `/state` said, and a click
becomes an action the plugin applies and answers with a new `/state`.

## Which conversation the view shows

The view follows the conversation you're working in. VS Code's tab API gives the active tab's title
and its webview type, but not its session id, so the extension picks the session in three layers,
each one used only when the one above it gives no answer:

1. **The tab in front, through Claude Code's tab list.** Claude Code keeps each editor's open
   conversation tabs (title and session id) in its workspace state (`state.vscdb`, key
   `Anthropic.claude-code`, field `panelTabSessions`). This is Claude Code's private data, not an
   API, so the extension treats it as a hint: it opens the database read-only, checks the shape it
   expects (an array of objects with a string title and a session id), and accepts a session only if
   that session is connected to the bridge. A title that matches more than one session, a missing
   or changed field, or a read error falls through to the next layer silently, with one line in the
   extension's output channel.
2. **The conversation last typed in or acted on.** The plugin reports activity to the extension
   (`POST /activity`, below) when a prompt is submitted, a turn starts, a pane control is pressed or
   the plugin's pane gets focus. The newest activity wins.
3. **A picker.** When neither layer names a session (no tab list, nothing connected has been active
   yet), the view shows a dropdown of the window's connected sessions, by title.

The view's header says which layer chose the conversation (tab, last active, or picked) and keeps
the dropdown, so a wrong pick is one click from right. When the active tab isn't a conversation, the
view keeps showing the last one.

## The Repository blocks

Above the conversation, the view shows each repository's own tree ([How it
works](architecture.md#the-repository-tree)), the same whichever conversation is shown, and also with none connected.

- **Its data comes from the files**, not from a session: `src/repo.ts` reads each `project/`, again on each change
  there, and `src/view/repo.ts` turns it into rows with the functions of `plugin/core/repo.ts`.
- **Which repositories:** each workspace folder with a `project/PROJECT.md`, or, for a folder that has neither that nor
  a `.git`, the folders right below it that have one. The shown session's repository is there without a tree too when it
  is a git repository, and the first workspace folder when there is nothing else. The shown session's block starts open, the others folded.
- **Start project session, Plan and Start** open a new Claude Code tab as `/open` does. The prompt ends with
  `[scope <path> in <folder>]`, which binds the session to that repository when the person sends it: a new tab cannot be
  opened in a chosen folder.
- **● running** stands in for the button while a connected session's `pane.scope` is that row's; pressing it picks that
  conversation. A session that has not asked for actions for 90 s was killed without a `/bye`: its row offers the
  button again.
- **An open decision** opens to its text and an answer box. The extension writes the answer itself, with the same op
  `resolve` and word guard as the plugin; a refusal is shown as a warning and the text stays in the box.
- Anything else opens its file in the editor. What is folded is kept by the page, not by a session.

## Where the view lives

A webview view in the secondary (right-hand) sidebar: beside a full-tab conversation, where the
plugin's pane sits today, resizable, and it stays as tabs change. VS Code lets the person drag it
elsewhere and remembers. It is the **LLM Manager** tab there (*LLM Manager: Focus on Conversation
View* from the command palette opens it).

The tab list is read from the window's workspace state (`state.vscdb` beside the extension's own
workspace storage) with Node's built-in `node:sqlite`, read only; a VS Code whose extension host has
no `node:sqlite` skips that layer. Claude Code cuts a long title to 24 characters and an ellipsis,
so a tab's label matches a listed title whole or by that cut form.

## Rendering in the webview

- Markdown with [marked](https://github.com/markedjs/marked) (GitHub flavour, line breaks kept),
  sanitized with [DOMPurify](https://github.com/cure53/DOMPurify) before it reaches the page.
- Mermaid diagrams with mermaid.js in the page (no mermaid-cli, no ImageMagick), `securityLevel:
  strict`, in the editor's light or dark theme. Mermaid writes a `<style>` into each diagram, so the
  page's policy allows inline styles; scripts stay locked to the page's nonce.
- Pictures by path through `webview.asWebviewUri`, limited to the workspace and the person's home
  (the webview's `localResourceRoots`); `https` pictures as they are. A markdown image or a bare
  picture path both draw; pressing one opens the file. A picture outside those folders, or missing,
  shows as a link saying so.
- File links open through `vscode.open` at the line: markdown links to paths and bare absolute or
  `~/` paths, found by the plugin's own `file_refs` and resolved against the session's working
  directory; web links open in the browser.
- Tasks, decisions and notes are one tree, in the Tasks card. `src/view/lines.ts` builds it from the posted
  items and the list of notes, and keeps the ids that were posted, since a click names an item by the id its
  plugin knows. A note from a plugin before 0.62 holds no place, so it is drawn where 0.62 would file it. An item
  whose parent is missing stands at the top.
- Three kinds of row are told apart by their icon and by the letter of the id: a task has a status icon, a note
  a page and a muted title, a decision a filled diamond with a question mark while it is open and scales once it is
  settled. An open decision has a yellow frame. Beside a decision's title stands its answer, or, while it is open
  and its details are closed, what there is to choose from (left out in a view under 380 px).
- A note's row opens its text and any comments; its button is a bin, not the ✕ that drops a task, because it
  removes the note at once. An open row shows its whole title, over more lines where needed. An item added after the
  first agent started carries the mark *added later*.
- **Open decisions stand above all cards**, in a yellow strip that names each one and stays at the top while the
  page scrolls. It does not depend on the tree: folds, both filters and a shut Tasks card leave it as it is. A press
  opens the card, the branches above the decision and its details, takes a filter off that hides it, and puts the
  focus on it.
- Each row has its ▸/▾, and the header has Expand all, Collapse all and Expand open, each acting once. They fold
  every item with something under it, a task with only notes too; Expand open folds what is finished and no notes. A plugin before 0.63 leaves those out, so the
  view sends it a `fold` for each. Smart expand (✓ when on; setting
  `autoClose`) is the standing behaviour: while the agent works, a branch folds when it finishes (a task with only notes when it is done), a
  folded branch opens when new work lands under it (an item added, started or reopened there), and a
  new decision opens. It acts only on those changes: a fold or open row the person set stays until one
  comes, and it never opens or closes a task's details. Off, the tree stays as the person leaves it. Fold state lives in the plugin, so
  the plugin pane and the view agree.
- A click shows at once. The extension tells the view how many clicks the plugin hasn't been sent yet
  (`queued`, shown as a line under the bar) and how many it should keep showing (`holding`: those plus
  the ones the plugin has taken but not yet answered with a pane whose `taken` covers them, for up to
  3 s), so a pane that comes in between doesn't undo the click.
- A status filter (a dropdown of checkboxes: active, open, waiting, done, dropped) picks which rows the
  tree shows; a row whose status is filtered out still shows while work under it is shown. A note has no status and
  shows where the item it lies under does. An open decision always shows. It
  is saved with the conversation (setting `hidden`); the plugin pane's Hide done follows it.
- A kind filter beside it shows everything, only notes, only open decisions, or only decisions. A match stands under
  the items it belongs to, which are greyed, in italics and without an arrow: they are always unfolded, and only a note's own fold counts there.
  Their icon and buttons go by the whole item, not by what the filter shows of it. The status filter
  does not apply meanwhile. The page keeps this filter itself, for the conversation shown and while the view is
  hidden; another conversation starts with everything. A plugin of an earlier version would ignore it as a setting.
- A redraw keeps the focus where it was: on the same control of the same item, or on the item's title when the
  control is gone, or on the line that came in its place. Controls are known by the item's `uid`, since ids move. The
  strip of open decisions keeps its scroll place. What is typed and not sent is kept for its conversation and item.
- After a press that can take a row away (the bin, ✓, ✕ or an answer), a second one on the same spot counts for no
  other item for 0.7 seconds, and as long after the redraw that moved the rows (`plugin/core/presses.ts`). Presses by keyboard are not held
  back: the focus goes to a title.
- Auto-compact (on/off and its depth) sits in the Usage card under the context bar it frees.
- The Tasks header is two lines. The first holds the title, with Expand all, Collapse all, Expand open,
  Smart expand and the two filters right-aligned after it. The second holds the counts as linked badges, full width
  and of equal width: Active, Pending decision (open decisions), Waiting (on CI, a review or another outside event), Open and
  Done.
- Each tree row reads: fold arrow (or the tree's line), the bare status icon (Material Design, 14px: a dot
  for open, an hourglass for waiting, a check for done, a cross for dropped, a ringed question mark for a task with an open
  decision under it, a running figure for work in progress), the full id, smaller and lighter than the title (T.1.3.2, D.2.2; a click puts it in the
  prompt), then the title. ▶ ✓ ✕ show on hover at the right.
  Titles are all one weight. A folded branch shows `+N`.
- The icon's colour carries the state: blue for open and active work, yellow for anything waiting on
  the person (an open decision, or a branch holding one), purple for a task waiting on something outside
  (CI, a review), green for done, grey for dropped.
- An expanded row becomes the header of its details card: a faint fill and a hairline frame that the
  details continue below; the details drop their own copy of the title and give the description, note,
  thread and reply box room to breathe.
- Entry boxes (new task, add a note, a comment or answer) are linked controls: the text box and its
  button (and the note kind before it) share edges and one height.
- Every horizontal line (the branch, a leaf's stub) is drawn the same way and lands on the same pixel
  row at any font size; each level indents 16px.
- Colours come from the editor's theme wherever it has one (`foreground`, `editor.background`,
  `charts.blue`, `charts.green`, `charts.purple`, `charts.red`); waiting on the person is a true yellow,
  not the theme's amber. No other colour is fixed in the stylesheet except as a fallback, so light, dark
  and high-contrast themes all follow.
- A stylesheet of the person's own (`$XDG_CONFIG_HOME/vscode-llm-manager/view.css`, or the
  `vscode-llm-manager.customCss` setting) is laid over the built-in one and reloaded live when saved,
  so the look can change without reinstalling the extension.
- The tree drawn with CSS, its lines exact; the editor's theme colours through VS Code's CSS
  variables, so light and dark both work.

## Installing each other

Either half offers to install the other, once, with a confirm:

- **The extension**, a few seconds after start, runs `claude plugin list --json` (the `claude` on
  PATH, else the one Claude Code's extension carries). Missing the plugin: "Install it?" with
  *Install*, *Not now* and *Don't ask again*. *Install* runs
  `claude plugin marketplace add BeatLink/vscode-llm-manager` and
  `claude plugin install vscode-llm-manager@vscode-llm-manager`, then asks for `/reload-plugins` in
  open conversations. A plugin that is installed but turned off is pointed out.
- **The plugin**, in a session drawn in VS Code with no view linked 20 seconds after start, shows a
  card in its pane: *Install* or *No thanks* (remembered). *Install* runs
  `scripts/install-extension.sh`, which finds the editor's own command line beside its main process
  (`VSCODE_PID`), so the extension goes into the editor in use, and installs
  `beatlink.vscode-llm-manager` from its marketplace, else the `.vsix` from the GitHub release
  matching the plugin's version.
- **Versions:** the two halves belong together when their major and minor numbers match. Either
  half says when they don't and names the one to update: the extension in a notice (with *Update
  the plugin* when the plugin is older) and at the top of the view, the plugin at the top of its
  pane. The bridge still runs as long as the protocol version `v` matches.

## The plugin pane beside the view

While the view is linked for a session and VS Code is the only place the session draws, the plugin
closes its pane: the view is the one place to look. The pane opens again when the link drops (the
extension is gone or the window closed), when a terminal or the desktop app attaches, or when the
person runs `/pane`, which toggles it (the pane then carries *Show it only there*). In VS Code with
another surface attached, the VS Code copy shrinks to one line pointing to the view, with *Show it
here too*.

## Antigravity

Antigravity has no hooks modules or engine to draw a pane, so its half is an MCP server
(`antigravity/server/`), command hooks (`antigravity/hooks/`) and an MCP App page. Three rules keep it
the same pane as Claude Code's:

- **One reducer.** Every view `Action` goes through core's `pane_act(saved, action, host)`, which
  answers the new saved pane and the effects for the host to carry out: `submit` (a message the agent
  acts on now), `tell` (a note it reads with its next turn), `fill`, `compact`, `deleteConversation`, and
  `undelivered` (the person's words for an item that is gone: Claude Code puts them in the prompt box, and
  Antigravity's page keeps them, with *Copy*, until they are put away).
  The Claude Code plugin runs them with `$.prompt`, `$.session` and its own compact and delete; the
  Antigravity server queues `tell` for its `PreInvocation` hook and the next `tasks` answer, and hands
  `submit` and `fill` to the page, which sends them with the MCP App's `ui/message` and
  `ui/update-model-context`. Only usage-question answers stay in the Claude Code plugin.
- **One view.** The page is `extension/src/view/main.ts` unchanged, bundled with
  `antigravity/ui/bridge.ts`, which defines `acquireVsCodeApi` over the MCP App: `ready` and `pick`
  read the `pane_state` tool, `act` calls `pane_act`, `open` asks the host to open the link.
  `ui/host.css` fills the view's `--vscode-*` variables from the host's `--color-*` ones.
- **One host profile.** `PaneState.host` names the agent and its capabilities (core's
  `HostProfile`). The view names the agent from it. With `manualUsageControls` it shows the pacing
  rows: Lean mode and a Pause that resumes at a time, under the usage bars on Claude Code and in a
  Session card where `usageBars` is off. A host with `scheduledResume` (Claude Code: `$.clock.after`)
  times the resume itself; elsewhere the open page sends `resume` when it comes. Claude Code also
  resumes after a turn stops with `rate_limit` (`classic.StopFailure`), a minute after the full
  window resets, while the `autoResume` setting is on. Lean mode reaches Claude as a message in the
  conversation when it is turned on or off, said again after each compaction (`session.compact`)
  while it is on; not the system prompt, since a plugin seated ahead can send `prompt.compose` past
  ours. With `compactReminder` the view shows a reminder toggle and a banner when a task
  closes at the depth. A plugin from before `host` existed is drawn as Claude Code, without pacing.

Antigravity's saved panes are files in `panes/` in the plugin's data folder, one per conversation and
without a limit, and what conversations share is in `store.json` beside it. A problem found when a pane is
opened is told once for as long as it is found: `store.json` holds what was told (`notices:<conversation>`), since each hook
is a process of its own. Panes from the older
Conversation plugin (`plugin_data/conversation`) are copied over on first start and get today's ids
on load.

## Stages

1. This design.
2. The bridge in the plugin (connect, `/state`, activity, the actions long poll) and a bare extension
   that serves the socket and logs what arrives. Done in 0.37.0.
3. A read-only view: the tree, decisions, notes, usage. Done in 0.38.0: texts are shown as written
   (markdown arrives in stage 5) and folds are kept by the page until stage 4 sends them to the plugin.
4. Every control, as actions. Done in 0.40.0: folds, cards and settings show at once in the view
   and are confirmed by the next `/state`.
5. Markdown, mermaid, pictures and file links in the page. Done: markdown, mermaid and links in
   0.39.0, pictures in 0.41.0.
6. The install offers both ways, the version check, the plugin pane stepping aside. Done in 0.42.0.
7. Packaging: the `.vsix` on GitHub releases and Open VSX; README and screenshots. The `.vsix` on
   GitHub releases from 0.42.1; Open VSX waits on a publisher account.
