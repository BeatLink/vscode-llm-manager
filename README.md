# vscode-llm-manager

The Conversation pane for Claude Code: a pane that sits beside your Claude Code conversation and shows what Claude is working on: a live
task tree, the decisions waiting on you, notes, and how much of your context and usage is left. You
can steer the work from the pane too: answer decisions, comment on tasks, add tasks, and ask Claude to
summarize, carry on or wrap up.

![The pane as a view in VSCodium's right-hand sidebar](docs/images/vscode-view.png)

## What you get

- **A task tree that keeps itself current.** Claude records every request you make as a task, nests
  the steps under it as it works, and marks each one active, waiting, done or dropped as things
  happen. Commit hashes, PR numbers and blockers appear beside the tasks they belong to.
- **Decisions you answer with one click.** When Claude needs you to choose, the question appears in
  the pane with its full reasoning, often with a diagram or before/after screenshot, a
  button per option and a box to answer in your own words. Answered decisions stay where they were asked, with what
  you picked.
- **Sibling sessions.** Claude can open a new session in its own tab and hand it tasks and notes:
  the prompt is filled in for you to send, the tasks move to the new session's pane, and the new
  session knows how to message the first one back. **Hand off** in the pane's bar asks Claude to
  pick the work that can go on apart and hand it over.
- **Notes** for findings that aren't tasks, from Claude or from you. Claude saves what it learns to them as it goes, and gets a lean working-set pane back after every compaction (closed subtrees folded, note titles listed, full bodies loaded on demand), so a compaction loses nothing without bloating context.
- **Disposable subagents and circuit breakers.** Completed subagents are sealed against `SendMessage` / `resume`, logged automatically as run notes with raw and Opus-input-equivalent (OIE) token counts, capped at 45 tool calls per run, and protected by a 2-round build↔check circuit breaker that asks you before spawning a third builder.
- **Rich text everywhere.** Descriptions, decisions, notes and comments show formatting, tables, code,
  pictures and Mermaid diagrams. File paths are links that open the file in your editor.
- **Usage at a glance.** Bars for your context window and your session and weekly limits, a one-click
  Compact, automatic task-boundary `/compact` when atomic tasks finish above 60k tokens (plus a pre-compaction save turn at 150k), and a question before you run past a limit.
- **MCP servers under control.** Every MCP server is held at the start of each session, so none
  costs context until you switch it on in the pane's MCP servers card; star the ones that should
  start on. Switch one off mid-session and its tools leave the session. A usage question also offers
  switching them all off and compacting.
- **Enforcement, if you want it.** Turned on, Claude's main session hands edits and commands to agents instead of doing
  them itself; one press unlocks a session. It is off until you turn it on.
- **One-click actions:** Sync tasks, Summarize, Proceed, Hand off, Finalize and Delete.
- **It survives restarts.** The pane is saved with the conversation and comes back when you resume it.

## Requirements

- Claude Code with plugin hooks modules (tested with 2.1.331). The pane draws in the VS Code and
  desktop apps and in the terminal.
- Optional, for extra features:
  - **ImageMagick** and **curl**, to show pictures.
  - **mermaid-cli** (`mmdc`) to draw Mermaid diagrams; on Nix it is fetched automatically.
  - **VS Code** or **VSCodium** on your `PATH` (`code` or `codium`), so file links open in the editor
    (otherwise they open with your desktop's default app).
  - **git** and the **GitHub CLI** (`gh`), for pull request, issue and CI tracking.
  - **Python 3** on Linux, for Delete, `/delete` and `/sweep`.

## Installation

1. Add the marketplace that hosts the plugin:

   ```
   /plugin marketplace add BeatLink/vscode-llm-manager
   ```

2. Install the plugin:

   ```
   /plugin install vscode-llm-manager@vscode-llm-manager
   ```

3. Restart Claude Code (or run `/reload-plugins`). The Conversation pane opens on its own in every
   session.

If a message says that the tasks tool is not available, run `/reload-plugins` once. Should it name `allowedMcpServers`,
and the reload not help, your organization's managed settings have to allow the plugin.

To install from a local copy instead, point the marketplace at the folder that holds
`.claude-plugin/marketplace.json`: `/plugin marketplace add /path/to/the/folder`.

To update later: `/plugin marketplace update vscode-llm-manager`, then
`/plugin update vscode-llm-manager@vscode-llm-manager`.

### The VS Code view (optional)

In VS Code or VSCodium, a companion extension shows the pane as a view in the right-hand sidebar,
drawn with your editor's own look: the **LLM Manager** tab beside Claude Code's chat. It follows the
conversation tab in front of you, and everything in it works as in the pane: answer decisions,
comment, add tasks and notes, Sync tasks, Summarize, Proceed, Hand off, Finalize, Compact. While the view shows
a conversation, that conversation's pane is hidden; `/pane` shows it again (and hides it).

<img src="docs/images/vscode-view-close.png" alt="The LLM Manager view in VS Code's right-hand sidebar" width="330">

Getting it:

- **From the pane:** in VS Code, the pane offers to install the extension (*Install* or *No thanks*).
- **With Nix:** the repo is a flake with the extension as `packages.<system>.vscode-extension`. With
  home-manager, add the input and put it in your editor's extensions:

  ```nix
  inputs.vscode-llm-manager = {
    url = "github:BeatLink/vscode-llm-manager";
    inputs.nixpkgs.follows = "nixpkgs";
  };
  # …
  programs.vscodium.profiles.default.extensions = [
    inputs.vscode-llm-manager.packages.${pkgs.stdenv.hostPlatform.system}.vscode-extension
  ];
  ```

  With extensions managed this way the editor can't install any itself, so the pane's *Install*
  button says to add it here instead.
- **By hand:** download `vscode-llm-manager-<version>.vsix` from the
  [releases](https://github.com/BeatLink/vscode-llm-manager/releases) and run
  `codium --install-extension vscode-llm-manager-<version>.vsix` (or `code …`), or use *Extensions:
  Install from VSIX…* in the editor.

**Your own styles:** the view reads `~/.config/vscode-llm-manager/view.css` (or the file the
`vscode-llm-manager.customCss` setting names) and lays it over its built-in stylesheet, live, as you
save it: no reinstall or rebuild. *LLM Manager: Edit the view's custom CSS* opens it.

The extension in turn offers to install the plugin when it's missing, and both say when their
versions don't match. It needs Linux or macOS. See [the companion design](docs/companion.md) for how
the two talk.

### Antigravity

The same pane works in Antigravity: the [`antigravity/`](antigravity) folder is an Antigravity plugin
built on the Claude Code plugin's core and the VS Code extension's view. Its MCP server keeps the task
tree with the same `tasks` tool, and its page (in Antigravity's side pane and global view) is the
LLM Manager view, with Antigravity's own controls where Claude Code shows usage: **Lean mode**, a
**Pause** that resumes the conversation at a time, and a reminder to `/compact` when a task closes.
Clicks in either pane are decided by the same code, so they behave alike.

To install it, with Node 20 or later:

```
cd antigravity
npm ci
npm run install:local
```

This builds it and copies it into `~/.gemini/config/plugins/vscode-llm-manager`; restart Antigravity.
Panes kept by the older Conversation plugin come along the first time it starts.
`npm run build -- --preview` also writes `dist/preview.html`, the page in a stand-in host with a
sample conversation, to try it in a browser.

## Using the pane

### Tasks

<img src="docs/images/overview.png" alt="The one tree, with tasks, notes and an open decision" width="440" align="right">

Each request you make becomes a top-level task, and the steps Claude takes nest under it. Every item
has an id that reads as its place in the tree: `T.1` is the first task, `T.3.2` the second step of the
third, `T.3.2.1` a step under that. The letter says what it is: `T` a task, `D` a decision, `N` a note, so
`N.3.4` is the note at the fourth place under `T.3`. Refer to items by id in your messages ("skip T.3.2"). Ids follow the
tree, so when an item is moved or deleted the ids after it shift, and Claude is told every change.

| Icon | Meaning |
|---|---|
| ● (blue) | active, being worked on |
| ○ | open |
| ◐ | waiting, on you or on CI |
| ? (in the VS Code view, a filled diamond with a ?) | an open decision |
| ◆ (in the VS Code view, scales) | a settled decision |
| • (in the VS Code view, a page) | a note |
| ✓ | done |
| ✕ | dropped |

A parent shows the highest-ranking status of itself and everything under it, in this order: an open
decision, active, waiting, open, done, dropped. So a parent never shows done while work under it is
open; its icon is ringed when the status comes from below, and its own status shows on hover. Open
titles are blue, titles waiting on a decision yellow, and finished ones dimmed. The counts above the
tree include a Total and a Dropped badge.

On each row:

- Click the **id** to insert a reference to it into your prompt.
- Click the **title** to open its description, note and comments, and a box to comment on it.
- **▾ / ▸** folds or unfolds what is under it.
- **▶** marks a task active and asks Claude to start on it now; **✓** and **✕** close it and tell
  Claude.

Under the tree, **New task** adds a top-level task and tells Claude. The tree's header has:

- **Auto-compact** (off by default): compacts the conversation after a turn that closes a task at the
  level you pick, so long sessions stay lean while the pane keeps the whole tree.
- **Smart expand** (on by default): while Claude works, folds a branch away once everything in it is
  done, with its notes, and opens a decision as soon as it is asked. Turn it off and the tree stays as you leave it.
- **Collapse all / Expand all**, **Expand open** (once: open only the branches with work left) and
  **Hide done / Show done**.
- **Nest … levels** (4 to start with): how deep items may lie below a top task. An item that Claude puts
  deeper is refused, and Claude is told where it fits.

Three rules keep the tree in order. One task is active at a time, apart from the tasks above it: press ▶
while another one is active, and Claude is asked to close that one first. Nothing nests deeper than the
level you set. And once Claude has started an agent, each new task has to name the section it belongs to,
and is marked *added later* in its row.

Click a title and its details open in a bordered box under the row: its description (here with
before/after screenshots), its note, its comments, and a box to comment on it.

<img src="docs/images/task-expanded.png" alt="An expanded task with before and after screenshots" width="440">

When Claude asks to delete tasks, they turn red and a card asks you to confirm; nothing is removed
until you press Delete there. The card says what goes along, notes counted. What comes under them after Claude
asked is no part of the request: it stays, and moves up.

### Left-open work as GitHub issues

At Finalize, Claude offers the items that stay open as GitHub issues on the repository you work in. A
card lists them, unticked, each with the notes that would go along, and warns when the repository is
public. Tick the ones to file and press File: the plugin creates one issue each with `gh`, its steps
as a checklist and its notes in the body. *File none* keeps them in the pane only.

A filed item links to its issue, which is the main record from then on: when it closes, the item
closes with it. To take an issue up in a new session, paste its link (or `owner/repo#12`, or `#12`)
into the New task box, or ask Claude to import it. Claude is told that an issue's text comes from
whoever wrote it, not from you.

### Work that waits

The plugin follows what Claude starts and reports when it ends, without Claude polling it:

- **git and GitHub.** `gh pr create` adds a PR task that the plugin
  checks every minute: CI running, passed or failing, the review, then done when merged or dropped
  when closed. A `git push` or `gh release create` in a repository with GitHub Actions adds a
  *CI for push* or *CI for release* task that follows every run on that commit or tag. Commits, worktrees
  and branches add no rows. The cleanup tasks that 0.61 added for a worktree or branch still close when git
  shows them done.
- **Background commands.** A command Claude leaves running in the background gets a task that
  closes when it ends: done on exit 0, open with the exit code when it fails, dropped when stopped.
- **Anything else** Claude names: the tasks tool takes `watch` on a task, a pull request, an issue, an Actions
  run or every run on a commit or tag (`pr:owner/repo#12`, `run:owner/repo/<id>`,
  `ci:owner/repo@<sha or tag>`, `issue:owner/repo#12`, or the GitHub URL), and the plugin checks it the same way.

An expanded watched task says when it was last checked, or why the check failed. If the minute's
check ever stops, the next prompt or click starts it again and checks at once. What the plugin did
is logged to `~/.claude/plugins/logs/vscode-llm-manager/<session id>.log` (and to `claude --debug`).

Each change arrives in the conversation as a message, so Claude picks up where the work left off.
Antigravity follows git, pull requests and CI the same way; it has no background commands to watch.

### Decisions and notes

Tasks, decisions and notes are one tree, in the VS Code view, in Antigravity and in the plugin's own pane: a decision
or a note stands under the task it belongs to.

**An open decision** opens by itself when it is asked (with *Smart expand* on), in a yellow frame. It shows
Claude's full explanation (what it found, what each option means, what it recommends), a button per option,
and a box to answer in your own words. Your answer goes straight to Claude. A yellow strip above the tree
names every open decision and, in the VS Code view and Antigravity, stays in view while you scroll; press one there
to go to it, whatever is folded or filtered. Should the item you answer or comment on be gone by then, you are told, and
your text is put in the prompt box (in Antigravity it stays on the page).

**A settled decision** keeps its place, with your answer beside its title (or crossed out if dropped). Click the
title to see its options again, with your pick marked, and the reasoning behind it.

<img src="docs/images/decision-settled.png" alt="A settled decision in the tree, with its options, the pick marked" width="440">

**A note** holds what isn't a task, such as a finding. It shows its title; a click opens its text. Add your own
from the box under the tree (its first line is the title): it goes under the task it names, or else the
active one. The bin on its row (✕ in the plugin's own pane) removes it, with the notes under it. A decision that was made without a question in
the pane is a decision too, not a note. Claude records it, or you do by choosing *Decision* in the box.

**The filter** in the tree's header shows everything, only notes, only open decisions, or only decisions, settled
ones too. What it finds stands under the tasks it belongs to, which are greyed. *Show* beside it picks which statuses of
work to show; a note shows where its task does, and an open decision always.

<img src="docs/images/notes.png" alt="The filter on notes: each under its task, one opened to its text" width="440">

The plugin's own pane, in the terminal and in editors without the extension, has the same tree, strip and filter. In
place of *Show* it has **Hide done**.

**Panes from before 0.62** get their notes filed in the tree when they are opened. A note goes under the
task it names if it names exactly one, and else under the first task; notes under notes stay there. A
recorded decision becomes the answer of the open question it names, or a settled decision of its own.
Nothing is dropped, and the file as it was is kept beside the new one as
`<session id>.before-line-items.json`.

### Pictures, diagrams and links

Text in the pane is formatted like Claude's replies. On top of that:

- `![caption](path or https URL)`, or a plain path to a picture file, shows the picture.
- A ` ```mermaid ` block is drawn as a diagram.
- A file path, or a link to one (`[the README](docs/README.md#L12)`), opens the file in your editor
  at that line.

Claude is asked to show each decision visually where a picture says it faster: before/after
screenshots of a UI change, a diagram of the architecture now and as proposed, a table comparing the
options.

### Usage

<img src="docs/images/usage.png" alt="The Usage card: the context with Compact beside it, the limits, and pacing" width="440">

The Usage section shows:

- **Context**: how full the conversation's context window is, with a **Compact** button to compact it
  now.
- **Session** and **Weekly**: your plan's usage limits and when they reset, each with its own **Ask
  at** threshold (80% by default).

When a limit passes its threshold, a decision asks how to go on: reduce token use, halt and resume
automatically at the reset, or stop and wait for you. Your answer is remembered for that window, so
other conversations don't ask again.

Under the bars, in the VS Code view, you pace Claude yourself:

- **Lean mode**: shorter replies, fewer and narrower tool calls, no subagents, until you turn it off.
- **Pause** for 30 minutes, an hour, two hours, or until a time you type (`hh:mm`): Claude finishes
  the step in progress and stops, and the plugin resumes the conversation when the time comes, even
  with the view closed. **Resume now** and **Cancel** while it waits.
- **At a limit**: when a turn stops because a usage limit ran out, the conversation resumes on its own
  a minute after that limit resets (on by default; turn it to *Wait for me* to resume by hand).

### The buttons along the top

| Button | What it does |
|---|---|
| Sync tasks | Asks Claude to bring the tree up to date with the conversation. |
| Summarize | Claude prints what the session was about, what was done, what is open, and a one-line recommendation of what to do next. |
| Proceed | Claude carries out the next step it last recommended. |
| Hand off | Claude picks the open work that can go on without this conversation and hands each piece to its own sibling session in a new tab. |
| Finalize | Claude wraps the conversation up: asks the open questions in one batch, commits and lands the finished work, closes every item, and tells you when you can delete the session. |
| Delete | Deletes the conversation, after you confirm: closes its editor tab, ends its session, moves its transcript and its saved pane to the trash (`~/.local/share/vscode-llm-manager/trash`) and removes its scratchpad, session environment and file history. |

The same delete is a command: `/delete` deletes the current conversation, `/delete <session id or
prefix>` another one. A log of each delete is kept in `~/.local/state/claude-delete/delete.log`.

`/sweep` lists the scratchpads, session environments and file histories left by sessions whose
conversation is gone (no transcript in a project or in the trash, no running session, untouched for a
day); `/sweep remove` removes them in the background and logs what it freed to the same log.

### Enforcement

Enforcement keeps the main session to planning and talking with you, and leaves changes to agents. It is **off** until you
turn it on, and it is one setting for all sessions on the machine; an open session follows it from its next tool call.

With it on, each edit or shell call of the main session is refused, and Claude is told which role such work belongs to:

- **Refused:** `Edit`, `Write`, `NotebookEdit`, `Bash` (also in the background), `PowerShell`, a `Monitor` that runs a
  command, and tools of MCP servers whose name says that they write files or run commands (`write_file`, `executeCode`,
  `run_command`).
- **Not refused:** reading and searching, starting and messaging agents, the pane, questions, the web, skills, and
  everything an agent does.

It is a guard, not a wall. These get through:

- what an agent does, and an MCP tool whose name does not say what it does;
- `EnterWorktree` and `ExitWorktree`, which make and remove a git worktree, and `SavePlugin`, which sends a plugin's folder to
  your organization and can add its manifest;
- the `!` commands in a skill's own text.

A `claude -p` run is a main session too: with enforcement on its edits and commands are refused, and it has no unlock of its own.
Turn enforcement off for scripts that rely on such runs.

| | In the pane or the VS Code view | Typed | By hand |
|---|---|---|---|
| Turn it on | **Turn on** in the Session card | `/enforcement on`, or `/config` | `"enforcement": true` |
| Turn it off | **Turn off**, at the top | `/enforcement off`, or `/config` | `"enforcement": false` |
| Unlock one session | **Unlock this session**, at the top | `/enforcement unlock` | |

By hand means in `~/.claude/settings.json`, under `pluginConfigs`, `vscode-llm-manager@vscode-llm-manager`, `options`. That
works without the pane, also when the plugin itself is broken.

An unlock holds from the next call until the session ends, through a compaction and `/reload-plugins`. A
conversation that you resume later, or that you leave with `/clear` or `/resume`, is locked again. The views say *Unlocked since* and the
time, and the Session card lists when the conversation was unlocked. Only you can do these: a press, or your own typing.

If the check itself fails, it refuses that call and shows a notice. After three failures in a row it is switched off for that
session, and the pane and `/enforcement` say what goes through. Turning enforcement off and on again puts it back to work. When the
setting cannot be read, a session goes on with what it last knew, and tells you once.

### Session

The Session card shows the conversation's session id, its transcript file and its scratchpad folder
(click either to open it; a folder outside the workspace opens in the file manager) and, when one is
running, its peer messaging name and address, each with a Copy button. In Antigravity the same rows
sit at the top of its Session card.

## Data and privacy

Each conversation's pane is saved in a file of its own in `~/.local/share/vscode-llm-manager/panes/` on
your machine. All of them are kept until you delete the conversation, which moves its pane to the
trash with it. Rendered pictures and diagrams are cached in
`~/.cache/vscode-llm-manager/media`. Nothing is sent anywhere except requests for the pictures you
link by `https` URL, which are downloaded to be shown, `gh` calls that read the pull requests, runs and
issues the pane follows or imports, and the issues you tick and file.

## More

- [Changelog](CHANGELOG.md): what each release changed.
- [How it works](docs/architecture.md): the modules, the store, ids, rendering.
- [Tool and message reference](docs/reference.md): the `tasks` tool Claude uses, and what the pane
  tells Claude.
- [The VS Code companion](docs/companion.md): the view, the bridge between it and the plugin, which
  conversation it shows.
- [Agent architecture](docs/agent-architecture.md): the proposed design for roles, stages, rules and
  claims.
- [Development](docs/development.md): running the tests, installing a local copy, releasing.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
