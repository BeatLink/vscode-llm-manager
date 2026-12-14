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
├── plugin/                            today's plugin, moved
├── extension/                         the VS Code extension
├── protocol/                          the bridge's message types, imported by both
└── docs/
```

Moving the plugin under `plugin/` changes the marketplace entry's `source`. The plugin's name and
store stay the same, so installs update in place.

## The bridge

The extension serves HTTP on a Unix domain socket; the plugin connects to it with `$.http.fetch`
and its `socketPath` option.

- **Where:** `$XDG_RUNTIME_DIR/vscode-llm-manager/<window-id>.sock` (falling back to
  `~/.claude/vscode-llm-manager/run/`), in a folder created `0700`, the socket itself `0600`. One
  socket per VS Code window; a `<window-id>.json` beside it names the window's workspace folders and
  the extension's version.
- **No network listener.** Nothing binds a TCP port. The traffic is plain HTTP inside a private
  socket file; TLS would add nothing a filesystem permission doesn't already give, and the plugin's
  `https:` over a socket is verified against a host name a socket doesn't have.
- **Finding the socket:** the plugin lists the run folder and picks the window whose workspace
  folders contain the session's working directory (the same rule the delete script uses for editor
  windows). No match, no bridge: the plugin's own pane stays.

### Messages

All bodies are JSON; every message carries `v` (the protocol version) and `session` (the session id).

| Direction | Request | Body | Meaning |
|---|---|---|---|
| plugin → ext | `POST /hello` | `{ v, session, pluginVersion, title, cwd }` | A session connects or reconnects. The answer carries the extension's version. |
| plugin → ext | `POST /state` | `{ v, session, seq, pane }` | The whole pane after a change: tasks, notes, decisions, usage, context, settings, git items. `seq` grows by one each time; the extension ignores an older one. |
| plugin → ext | `GET /actions?session=` | streamed lines | Held open; each line is one action from the webview, in order. Reopened on any drop. |
| plugin → ext | `POST /bye` | `{ v, session }` | The session ends. |

Actions (one JSON object per line):

| `type` | Fields | The plugin does |
|---|---|---|
| `answer` | `id, text` | What a decision's option or the reply box does today |
| `comment` | `id, text` | Adds the person's comment to an item |
| `run`, `done`, `drop` | `id` | ▶, ✓, ✕ on a row |
| `fold`, `expand` | `id` | Folds or opens a row (kept in the pane's state) |
| `addTask`, `addNote`, `removeNote` | `text` / `id` | As the boxes and ✕ do |
| `bar` | `name`: `sync`, `summarize`, `proceed`, `finalize`, `delete` | The top bar's buttons |
| `compact` | | Compact now |
| `setting` | `key, value` | Auto-compact, depth, auto-close, thresholds |
| `openFile` | `path, line?` | Opens a file in the editor (the extension can also do this itself) |
| `confirmDelete`, `keepDelete` | | The delete card's answers |

The plugin is the only writer of state: the webview shows what the last `/state` said, and a click
becomes an action the plugin applies and answers with a new `/state`.

## Which conversation the view shows

The view follows the conversation tab in front of the main editor area.

- VS Code's tab API gives the active tab's title and its webview type.
- Claude Code keeps each editor's open conversation tabs (title and session id) in its workspace
  state; the extension reads that to turn the title into a session id. When a title is ambiguous, the
  session that most recently sent `/state` wins.
- When the active tab isn't a conversation, the view keeps showing the last one, marked as such, with
  a dropdown of the window's other connected sessions.

## Where the view lives

A webview view in the secondary (right-hand) sidebar: beside a full-tab conversation, where the
plugin's pane sits today, resizable, and it stays as tabs change. VS Code lets the person drag it
elsewhere and remembers.

While the extension is connected for a session, the plugin draws a one-line pane pointing to the
sidebar (or closes its pane); the terminal and the Desktop app keep the full plugin pane.

## Rendering in the webview

- Markdown with a real renderer; code highlighted.
- Mermaid diagrams with mermaid.js in the page (no mermaid-cli, no ImageMagick).
- Pictures by path through `webview.asWebviewUri`, limited to the workspace and the person's home;
  `https` pictures as they are.
- File links open through `vscode.open` at the line.
- The tree drawn with CSS, its lines exact; the editor's theme colours through VS Code's CSS
  variables, so light and dark both work.

## Installing each other

Either half offers to install the other, once, with a confirm:

- **The extension** runs `claude plugin list` on start. Missing the plugin: "Install the Claude Code
  plugin?" On yes, `claude plugin marketplace add BeatLink/vscode-llm-manager` and
  `claude plugin install vscode-llm-manager@vscode-llm-manager`, then a note to run
  `/reload-plugins`.
- **The plugin**, in a VS Code session with no socket after a few seconds, offers to run
  `code --install-extension` (or `codium`) with the extension from Open VSX, or the `.vsix` from the
  matching GitHub release.
- **Versions:** `/hello` carries both versions. A different minor version shows a notice naming the
  half to update; the bridge still runs when the protocol version `v` matches.

## Stages

1. This design.
2. The bridge in the plugin (connect, `/state`, the actions stream) and a bare extension that serves
   the socket and logs what arrives.
3. A read-only view: the tree, decisions, notes, usage.
4. Every control, as actions.
5. Markdown, mermaid, pictures and file links in the page.
6. The install offers both ways, the version check, the plugin pane stepping aside.
7. Packaging: the `.vsix` on GitHub releases and Open VSX; README and screenshots.
