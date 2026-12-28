# How it works

The plugin is a Claude Code hooks module: one TypeScript module that registers hooks on the engine's
events, a `tasks` tool, and a pane it draws. It lives in `plugin/`; the paths below are relative to it. Everything that does not need the engine lives in `core/`
as plain functions, so it is tested without a session.

```mermaid
graph LR
  Claude -- tasks tool --> R[hooks/register.tsx]
  You -- presses, answers --> P[Pane]
  R -- draws --> P
  R -- pure logic --> C[core/*]
  R -- pictures, diagrams --> M[hooks/media.ts]
  R -- saves, restores panes --> F[(~/.local/share/vscode-llm-manager/panes)]
  R -- shared settings --> S[(plugin store)]
  M -- renders, caches --> K[(~/.cache/vscode-llm-manager/media)]
  R -- messages, prompts --> Claude
```

## Files

| File | What it holds |
|---|---|
| `hooks/register.tsx` | The module: hooks, the `tasks` tool, the pane drawing, saving and restoring, git and PR tracking, usage. |
| `hooks/pane-files.ts` | The saved panes' file calls through `$.fs`, in parts over its 4 MiB a call. |
| `hooks/media.ts` | Renders pictures and diagrams to files and keeps what is ready in memory. |
| `hooks/enforcement.ts` | Enforcement in a session: the setting, the owner's unlock, and the one place that runs guards. |
| `hooks/debug.ts` | The debug log: Claude Code's debug log and a file per session. |
| `core/types.ts` | The data: items, notes as they are saved, ops, the saved pane. |
| `core/ids.ts` | Ids and mentions of them, and renumbering. |
| `core/saved.ts` | The tree to and from its saved form, and notes from before they were items of the tree. |
| `core/tree.ts` | Applying ops and the rules of the tree, the tree, the outline Claude reads. |
| `core/filters.ts` | What a pane shows of the tree: the status filter, the kind filter, and a decision's words beside its title. The VS Code view and the plugin's pane both use it. |
| `core/presses.ts` | Telling the second half of a double press from a press on another item. |
| `core/rules.ts` | Every text Claude is given: the tool description (the rules for every turn) and schema, the button prompts, Finalize's rules, the subagent brief. |
| `core/guide.ts` | The tool's guide leaves (tasks, ids, delete, watch, comments, decisions, notes, format), which reach Claude with the first use of what they cover or on request, and which notes an answer shows in full. |
| `core/media.ts` | Splitting pane text into markdown, pictures and diagrams; file references and their links. |
| `core/git.ts` | Reading git and gh commands into PR and CI items; PR status. |
| `core/usage.ts` | Usage window labels, thresholds, the questions asked at a limit. |
| `core/mcp.ts` | MCP servers: which to hold at the start, tool counts per server, the tools left once one is off. |
| `core/guards.ts` | What enforcement refuses: the guards, which tools edit or run commands, and what is said of it. |
| `core/debug.ts` | Debug log lines and their file; a watch's *checked … ago* label; when the poll counts as stalled. |
| `core/handoff.ts` | Sibling sessions (op handoff): which tasks and notes go, the prefilled prompt and its token, dropping the handed tasks here and loading them into the new pane. |
| `core/cleanup.ts` | Closing, from git's state, the cleanup tasks that panes saved by 0.61 hold. |
| `core/issues.ts` | Items filed as GitHub issues, and issues imported as tasks. |
| `core/store.ts` | Saving, loading and listing the panes, a file per conversation; copying the panes earlier versions kept in the plugin store. |
| `scripts/delete-conversation.py` | Deletes a conversation for Delete and `/delete`: closes its editor tab, stops its session, moves its transcript and saved pane to the trash, removes its leftovers; `--sweep` for `/sweep`. Tested by `scripts/test_delete_conversation.py`. |
| `core/capabilities.ts` | Host profiles: what each host the core supports can do (Claude Code, and a second agent host). |
| `types/index.d.ts` | The plugin's state contract, checked by `claude plugin validate`. |
| `tests/*.test.tsx` | The test suite, run with `claude plugin test`; `enforcement.test.tsx` holds what concerns enforcement. |

## State

The pane's state is a set of `$.state` atoms (the tree, open rows, folds, section folds, settings,
usage readings). Every change is also saved to the conversation's own file,
`~/.local/share/vscode-llm-manager/panes/<session id>.json` (a burst of changes as one or two saves),
and the pane is restored from there when a conversation resumes; Claude is then handed the restored
outline. There is no limit on the number of saved panes or on their size. A pane goes only when its
conversation is deleted.

- **A save is whole or not there.** The pane is written to a file with a name of its own (`.tmp`),
  flushed to the disk with `sync`, and renamed over the old one. A flush that fails fails the save; only
  where there is no `sync` command is the pane saved without one. What a cut-off save leaves behind is
  removed by a later session, once it is a day old.
- **A session id is checked before it names a file**: letters, digits, `-` and `_`, at most 128.
- **The list of panes is the folder**, in the order the panes were last saved.
- **Nothing is saved before the saved pane was read.** A file that cannot be read stays as it is, and
  saving waits until it can be read. A damaged file is renamed to `<session id>.damaged-<mark>.json`,
  and the conversation starts an empty pane.
- **Opening a pane writes nothing**, unless it is first taken over from the plugin store (below). A pane
  is saved when it differs from what was last loaded or saved.
- **A problem is shown** as a toast, once until saving works again. The next change tries again, and
  so does the end of the session.
- **A click in the drawn pane saves by itself**, and posts the pane to the VS Code view. The `state.set` hook
  that does both for every other change does not hear what a button's own handler writes. The end of the session saves whatever is still unsaved.

**One turn at a time.** Loading a pane, changing its tasks and notes, and writing a pane file happen only
inside `in_turn()`, which runs one after the other. All state reads of one engine dispatch answer from one
moment, whatever other hooks write meanwhile, and an own write moves that moment to now. So each turn
starts with a write to `held` that changes nothing, and then works on the pane as it is. A click can wait
minutes for its prompt to be taken; saving after it writes the pane of that moment, not of the click. The
`state.set` hook does not wait for a save while a turn runs, since that save needs a turn itself: the
change is marked and saved after the turn.

The atom `held` says which conversation the pane in memory belongs to and which file texts it knows (as
digests). It outlives a reload of the plugin, as the pane in memory does.

- After a reload the pane in memory stays. If the file holds other tasks or notes that memory does not
  know, it is renamed to `<session id>.other-<mark>.json` before the pane is saved. An earlier version
  leaves no `held`, so then only a file that is an unchanged copy of the store entry counts as known.
- When the conversation changes inside the process (heard as `session.load`, else at the next prompt,
  tool call or click), what was unsaved is saved for the conversation that was left, and the pane file of
  the new one is loaded and drawn. Where there is no such file, a `/resume` starts an empty pane, which
  gets a file once something is added; `/clear`, `/branch` and `/rewind` go on with the pane in memory,
  in a file of the new conversation. So does a change that `session.load` did not tell of. A
  conversation whose file is damaged starts an empty pane.
- While the pane that was left cannot be saved, it stays in memory. A `tasks` call and a click are then
  refused with the reason, nothing is tracked, and a handoff stays claimable.
- A click made on a pane whose place another conversation's pane took changes nothing, and a toast says
  so. The module counts these swaps, and remembers the count for the pane drawn here and for the one last
  posted to the VS Code view. Clicks that come from the view together are refused together.
- While a pane cannot be read, what is added is kept in memory and `held.unread` is set. The next pane
  file that memory meets is then set aside, never taken as known. A `held` left by 0.61.1 has no
  `unread`, so its file is set aside too.
- Whenever a copy with other tasks or notes is kept beside the pane, a waiting decision in the pane says
  which file is shown and where the other one is, and offers to have Claude compare them. While that
  decision is open, the same copy is not asked about again.

These checks run when a pane is opened, not at each save: of two windows that show the same
conversation at the same time, the last one to save is the one in the file.

The plugin store (`$.store`) holds only what conversations share: usage answers (`usage-answers`,
keyed by window and reset time, so every conversation shares one answer per limit), the MCP choices,
handoffs not yet claimed, and the answer to the extension offer. Claude Code limits it to 4 MiB in
all.

### Notes in the file

In memory a note is an item of the tree, like a task or a decision. In the pane's file, and in what the
plugin posts to the view, the notes are a list of their own beside the items (`tasks.notes`), which every
version reads and shows. `core/saved.ts` does both directions:

- `to_lists()` writes each note with its place: the `uid` of the item it lies under (`under`) and of the item
  before it (`after`), and the id it has (`at`). A decision under a note gets the nearest item above that is
  no note as its parent, and the note's `uid` in `under`. `counters.layout` marks this layout.
- `to_tree()` puts them back. The same tree comes out, with the same ids.
- A window on an earlier version keeps those fields. A note it added has none, and one it moved no longer has
  the id in `at`: both are filed by the migration rules below when this version reads the pane.
- A request to delete holds ids (`pendingDelete`). A note among them is found by its `at`, so one that an earlier
  version removed or moved passes its id to no other.

**Migration.** `to_tree()` also takes the panes of every earlier version, when they are opened:

- A note under a note stays there. Any other goes under the task it names when it names exactly one, else
  under the first top-level task, and without a task it stands at the top. It goes after what is there, so
  tasks and decisions keep their ids.
- A note of kind decision becomes the answer of a decision when it names that one alone, the decision has no
  answer, and no other note names it. Its whole text goes into the decision's description. Otherwise it
  becomes a settled decision: under its note, else under the one item it names, else as above.
- A note that answers a decision which a request to delete names stays apart from it, as a decision of its own.
- Ids that texts mention follow. An item whose parent is gone stands at the top, and
  so does one of the items whose parents form a circle. A missing field gets its default.

Before the first save in this layout the file is kept, word for word, as
`panes/<session id>.before-line-items.json`. This happens once; without that copy the pane is not saved. It is
never listed as a pane, and goes to the trash with the conversation. To go back, rename it to
`<session id>.json` while no window shows the conversation.

### Panes in the plugin store

Versions up to 0.61.0 save panes in the plugin store, as `session:<id>` entries with an index,
`saved`. They are copied into files and the entries are left as they are. **They still count towards the
store's 4 MiB, so a store that is full refuses to save settings, usage answers and handoffs until entries
are removed from it. Saving a pane does not depend on that room.** `imported/<session id>.json`, beside
`panes/`, holds each entry as it was last taken over.

- Each session start copies, in the background, every entry that has no file in `imported/`, whether
  the index lists it or not. This only adds files, so sessions can do it at the same time, and one
  that is stopped is finished by the next.
- A conversation compares its own entry with the one in `imported/` when it opens. A difference means
  that a session on an earlier version saved it since. The entry then replaces the pane file if the file
  has not changed since it was copied. If both changed, the file is shown, the entry is kept in
  `imported/`, and the waiting decision asks about it.
- A deleted conversation keeps its file in `imported/`, so its entry is not copied again.

## Ids

Items sit in one array; siblings are ordered as the array holds them. After every op, `renumber()`
walks the tree and gives each item, notes included, the id of its place (`T.3.6.5`). Each item also carries a hidden
`uid` that never changes, which is how the pane keeps open rows and folds on the right items across a
renumber, and how a rename map is built. The map rewrites `parent` links, a pending delete, and the
ids mentioned in pane texts, and the tool answer lists the renames. A pane saved before path ids
(letter ids such as `a1`) gets uids and path ids on load.

The ops of a call name items by the ids from before it: `apply()` keeps the uid of each, and
of each id that the call gives out. The tool shows a note's
`uid`, and refuses to rewrite or remove a note without it (`wrong_note()` in `core/tree.ts`). A click in the view
carries the uids of what was drawn. In the plugin's pane, the buttons and boxes that change an item have its uid in their
key, so a press never reaches the item that has its id by now.

## The plugin's pane

`ui.render` in `hooks/register.tsx` draws the tree that is in memory, notes and decisions in their places.

- The kind filter is the atom `kindFilter`: not saved, and back to everything when another conversation's pane is
  shown. A match stands under the items it belongs to, which are dimmed and have no arrow.
- Hide done leaves out what is done or dropped, and says at the end of each level how many. A note shows where the item
  it lies under does.
- The strip above the tree names every open decision. A press takes a filter off that hides it, unfolds what is above
  it, opens its details, scrolls to it (`$.ui.scroll`) and puts the focus on it.
- After a press that takes a row away, a press on the row that came in its place counts only after 0.7 seconds, and so
  does an answer to another question. A press here tells no pointer, so the row's place in the tree stands for it.
- A title and the answer beside it are cut to the width that the row leaves them. JSX fragments are not used in rows:
  the drawing makes a column of one.
- An answer or a comment for an item that is gone comes back as the effect `undelivered` (`pane_act()` in `core/act.ts`):
  the words go into the prompt box, or into the message where there is none.

The `tasks` tool is registered at `session.start`. Each prompt looks whether the session still lists it and registers
it again if not, at most three times in a row. A session can refuse the tool, for one where managed settings hold an
`allowedMcpServers`. The start then goes on without it: the pane, the view's link and the commands do not depend on it, and a
toast gives the reason and suggests one `/reload-plugins`. Claude Code's plugin declarations (2.1.358, `Tier`) say why that can help: a
plugin that the managed settings list runs in an ordinary plugin's tier until its installed copy was compared with its
release, and gets the organization's tier at the next start or reload.

## Enforcement

`core/guards.ts` says what is refused and `hooks/enforcement.ts` does it, on `tool.call`.

**The setting** is the plugin's `userConfig` field `enforcement`, a boolean that is off by default. So Claude Code itself
keeps it, in the settings file, and shows it in `/config`, whatever state the plugin is in. Each guarded call asks
`$.config.list()` anew, so an open session follows a change from its next call. An answer is waited for two seconds. When the
setting cannot be read, the last known value stays in force, and a toast says which that is, once until it can be read
again. Before any reading, that is the value Claude Code handed the plugin when it loaded it: off, unless someone had
turned it on. So an install that never used enforcement is never locked by settings that cannot be read.

**The main session's guard** refuses a call without an `agentId` that the engine raised, for a tool that edits files or runs
commands (`work_of()`), PowerShell among them. An agent's call has an `agentId`, and `next.origin` names a plugin that made a call itself. An
MCP server's tool is told by the words of its own name, not of the server's, since nothing a hook can read says what it does.

**The unlock** is the atom `unlocked`: the session's id and the time. It is in memory only, so it outlives a reload of the
plugin and a compaction, and ends with `session.end` (also on `/clear` and on `/resume` to another conversation) or with
the process. The pane's file keeps only the times (`unlocks`), and what is written there unlocks nothing. A conversation
that goes on with the pane of another one, as after `/clear`, starts without its times. A window on 0.64 or earlier
that saves the pane drops the times, and nothing else.

**How the owner's act is told from the model's:**

| Way in | What tells it |
|---|---|
| A button in the plugin's pane | `ui.press`, raised by the engine alone; a press from any other origin is dropped |
| A button in the VS Code view | It comes over the extension's own socket (mode 0600 in a 0700 folder), from the page's click |
| `/enforcement` and `/config enforcement=…` | `e.origin.kind`, which the engine stamps: `composer`, or `sdk` where VS Code is one of the session's surfaces |
| A change of the row in `/config` | `config.set` with the origin `composer`; another plugin's change and one from a bridge are refused |
| The settings file | Nothing tells it. With enforcement on, the main session's own edit and shell calls are refused; an agent's are not |

The `tasks` tool has no op for either, and a prompt's text is never read for one. The presses need no pane: they work while
its file cannot be read.

**Running a guard.** Every guard is registered as

```ts
on('<event>', <matcher>, ($, e, next) => run_guard(GUARD, $, e, next)).catch(($, e, next) => guard_failed(GUARD, $, e, next))
```

A `Guard` says what it stops, whether the unlock lifts it, which calls concern it, and judges them. `run_guard()` lets
the call through when enforcement is off, when the guard is switched off, or when it is unlocked, and else answers with
the guard's refusal. An error or an overrun reaches `guard_failed()`: it refuses that call, shows a notice, and counts. The
third failure in a row switches the guard off for the session, and `enforcement_lines()`, which every view and
`/enforcement` show, then says what goes through in place of what is refused. A judgement that was reached, a refusal too, sets the count
back to 0, and so does turning enforcement off and on again. The count is an atom, so a reload keeps it, and is kept in the module too, for when the state is what fails.

## Rendering text

Every description, explanation, note and comment goes through `parts()`:

1. ` ```mermaid ` and ` ```svg ` fences and `![alt](src)` images are split out of the markdown; other
   code fences stay as code.
2. In the markdown that is left, `file_refs()` finds file references (absolute and `~/` paths,
   markdown links to paths). On remote surfaces (VS Code, desktop, mobile) each becomes an inline link
   to `https://open.file.invalid/<path>`: those surfaces draw only `https:` links as links, and the
   pane answers the link's press itself, opening the file with `codium -r -g` or `code -r -g` (else
   `xdg-open`). The terminal reports link presses only in fullscreen, so there each file gets a ↗
   button under the block instead. A reference to a picture file is drawn as the picture.
3. Pictures and diagrams are drawn by `hooks/media.ts`:
   - an image (local file, or an `https` URL fetched with curl) is resized with ImageMagick until it
     fits an `Svg` as a data URI (an `Svg` source is limited to 128 KiB); an SVG file under the limit
     is used as is;
   - a Mermaid diagram is rendered by mermaid-cli (`mmdc` from `PATH`, else
     `nix shell nixpkgs#mermaid-cli`) without its embedded font, which would push it past the limit;
   - the terminal, which has no `Svg`, gets a PNG `Image`.

   Each result is cached under `~/.cache/vscode-llm-manager/media` by a hash of its source. While it
   renders the pane shows "drawing …" and draws itself again when the result is ready.

## Git and pull request tracking

A hook on Claude's Bash tool calls reads each command (`git push`, `git worktree remove`,
`gh pr create`, `gh pr merge`, `gh release create`, chains and all, ignoring heredocs and quoted text) and, from the command's output,
adds or closes items under the deepest active task. Open PR items are polled every minute with
`gh pr view`; their status and note follow CI, review and merge, and Claude is told of each change.
A `gh pr merge` closes its PR item at once and says so; with `--auto` the item waits instead, since
GitHub merges only once the checks pass, and the poll closes it then.

Commits, worktrees and branches add no items. Panes saved by 0.61 hold an item per worktree or branch with
cleanup tasks under it, which `core/cleanup.ts` closes. The item keeps `work`: the main
checkout, the default branch, the worktree's path, the branch and its last commit. After each git or
gh command, and on every poll, the repository is read again. Work has landed when `git cherry` finds
every commit on the default branch (so a rebase counts), or when GitHub has a merged pull request for
that very commit (a squash). A branch counts only once it was seen with commits of its own, so one that
merely follows the default branch never reads as landed.

The poll is a `$.clock.every`, and the engine ends one for good when a period is refused and stops
it at a hot reload. So each prompt, turn, click in the pane or the view, and `tasks` call checks the
last tick: two minutes without one arms the poll again and checks at once. Each open watch's last
check (`watchChecks`, live, not saved) shows on the item when it is expanded: *checked 40 s ago*, or
*check failed … : <gh's error>* in red.

## GitHub issues

`core/issues.ts` holds both directions; the hosts give it a function that runs `gh`.

- **Filing.** Op `file` looks up the repository and stages items in `tasks.pendingIssues` (by `uid`,
  so a renumber leaves the offer alone). The press on File makes the drafts, so what is filed is what
  the person confirmed, and each item gets its `issue:` ref as soon as its issue exists: a failure
  halfway leaves the rest offerable. Pane ids in the text become titles, and `@name` outside code gets
  a zero-width space so nobody is notified.
- **Following.** The poll reads `state` and `stateReason`. A closed issue also closes the unfinished
  steps under its item that follow nothing of their own. Closing the item does not close the issue.
- **Importing.** Op `import` and the New task box read an open issue into a task. Its text reaches
  Claude marked as written by the issue's author.

## Debug log

`hooks/debug.ts` logs what the plugin does that the person cannot see: each poll tick and watch
answer, settles, saves slower than 250 ms, pushes to the VS Code view that fail or take over a
second, the view link coming and going, and the view's clicks. Each line goes to Claude Code's debug
log (`claude --debug`) and to `~/.claude/plugins/logs/vscode-llm-manager/<session id>.log`, the last
2000 lines, written at most every 2 s.

## MCP servers

The engine raises `mcp.connect` for each server it is about to connect at a session's start; the
plugin's hook answers without `next` for every server the person keeps off (all of them by default,
but those starred to start on, and never the plugin's own), so it never connects and `/mcp` lists it
as held by the plugin. Switch on calls `$.mcp.connect`, which brings a held server in.

There is no disconnect. Switch off marks the server off and invalidates `tool.list`; the plugin's
`tool.list` hook leaves that server's tools (`mcp__<server>__*`) out of the session's tool pool, for
the model and every agent. Tools a thread already declared stay declared until a compaction, so the
usage question's *Switch off MCP servers* option compacts after switching them off.

The list itself is the plugin's: the servers seen at `mcp.connect` (with the engine's answer:
connected, sign-in needed, failed, off in `/mcp`, ...), and the session's tools read with
`$.tool.list()` at the start and after a connect, which also finds servers a reload brought in. The
choices (*Off at start*, the starred servers) are kept in the plugin store, across sessions; which
servers are on is the session's own.

A server switched off in `/mcp` (`disabledMcpServers` in `~/.claude.json`) stays off: `$.mcp.connect`
answers `disabled` for it and the card says so.

## Deleting a conversation

Delete and `/delete` run `scripts/delete-conversation.py` with the session id. The script:

1. finds the transcript under `~/.claude/projects/*/<id>.jsonl` (a prefix of the id is enough);
2. finds the editor tab showing it, from the Claude Code extension's state in VS Code's or VSCodium's
   workspace storage, and asks that editor window to close it over the extension's local MCP
   connection (the lock files in `~/.claude/ide`);
3. stops the session's process if it is still running, since it would write the transcript back;
4. moves the transcript and its sidecar folder to `~/.local/share/vscode-llm-manager/trash`, named
   `<time>-<project>-<session id>.jsonl` (moving it back into `~/.claude/projects/<project>/` restores
   it), and removes the empty transcript a dying session may write back. The saved pane goes there too,
   as `<time>-pane-<session id>.json`, with its copies set aside and its unfinished drafts (moving it back to
   `~/.local/share/vscode-llm-manager/panes/<session id>.json` restores it);
5. removes what the session left outside the transcript: its scratchpad
   (`~/.claude/tmp/claude-<uid>/<project>/<id>`), `~/.claude/session-env/<id>` and
   `~/.claude/file-history/<id>`. Scratchpads are removed, not trashed.

`--sweep` (the `/sweep` command) finds the same three kinds for sessions whose conversation is gone:
no transcript in a project or in the trash (claude-chat-manager's old trash counts too), no running
session in `~/.claude/sessions`, and nothing written for a day. It lists them by kind; with
`--remove` it removes them in the background and logs the space freed.

It detaches from the session before stopping it and logs each step to
`~/.local/state/claude-delete/delete.log`. It reads `/proc`, so it runs on Linux.

## Hosts

`core/` is written against a host profile (`core/capabilities.ts`): the agent's name, its tool names,
and which features it has (usage bars, auto-compact, PR polling, ...). Claude Code is the profile this
plugin runs with; the other profile is for running the same core in a second agent host.
