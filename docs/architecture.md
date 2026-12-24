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
  R -- saves, restores --> S[(plugin store)]
  M -- renders, caches --> K[(~/.cache/vscode-llm-manager/media)]
  R -- messages, prompts --> Claude
```

## Files

| File | What it holds |
|---|---|
| `hooks/register.tsx` | The module: hooks, the `tasks` tool, the pane drawing, the store, git and PR tracking, usage. |
| `hooks/media.ts` | Renders pictures and diagrams to files and keeps what is ready in memory. |
| `hooks/debug.ts` | The debug log: Claude Code's debug log and a file per session. |
| `core/types.ts` | The data: items, notes, ops, the saved pane. |
| `core/tree.ts` | Applying ops, ids and renumbering, the tree, the outline Claude reads. |
| `core/rules.ts` | Every text Claude is given: the tool description (the rules for every turn) and schema, the button prompts, Finalize's rules, the subagent brief. |
| `core/guide.ts` | The tool's guide leaves (tasks, ids, delete, watch, comments, decisions, notes, format), which reach Claude with the first use of what they cover or on request, and which notes an answer shows in full. |
| `core/media.ts` | Splitting pane text into markdown, pictures and diagrams; file references and their links. |
| `core/git.ts` | Reading git and gh commands into worktree, commit and PR items; PR status. |
| `core/usage.ts` | Usage window labels, thresholds, the questions asked at a limit. |
| `core/mcp.ts` | MCP servers: which to hold at the start, tool counts per server, the tools left once one is off. |
| `core/debug.ts` | Debug log lines and their file; a watch's *checked … ago* label; when the poll counts as stalled. |
| `core/handoff.ts` | Sibling sessions (op handoff): which tasks and notes go, the prefilled prompt and its token, dropping the handed tasks here and loading them into the new pane. |
| `core/cleanup.ts` | The cleanup tasks of each new worktree and branch, and closing them from git's state. |
| `core/issues.ts` | Items filed as GitHub issues, and issues imported as tasks. |
| `core/store.ts` | Saving and loading a pane per conversation, keeping the most recent 200. |
| `scripts/delete-conversation.py` | Deletes a conversation for Delete and `/delete`: closes its editor tab, stops its session, moves its transcript to the trash, removes its leftovers; `--sweep` for `/sweep`. Tested by `scripts/test_delete_conversation.py`. |
| `core/capabilities.ts` | Host profiles: what each host the core supports can do (Claude Code, and a second agent host). |
| `types/index.d.ts` | The plugin's state contract, checked by `claude plugin validate`. |
| `tests/vscode-llm-manager.test.tsx` | The test suite, run with `claude plugin test`. |

## State

The pane's state is a set of `$.state` atoms (the tree, open rows, folds, section folds, settings,
usage readings). Every change is also written to the plugin store under the conversation's session
id (a burst of changes as one or two saves, since the store is one file for every conversation), and the pane is restored from there when a conversation resumes; Claude is then handed the
restored outline. The store keeps the 200 most recent conversations.

Usage answers are kept separately in the store (`usage-answers`), keyed by window and reset time, so
every conversation shares one answer per limit.

## Ids

Items sit in one array; siblings are ordered as the array holds them. After every op, `renumber()`
walks the tree and gives each item the id of its place (`T.3.6.5`). Each item also carries a hidden
`uid` that never changes, which is how the pane keeps open rows and folds on the right items across a
renumber, and how a rename map is built. The map rewrites `parent` links, a pending delete, and the
ids mentioned in pane texts, and the tool answer lists the renames. A pane saved before path ids
(letter ids such as `a1`) gets uids and t ids on load.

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

A hook on Claude's Bash tool calls reads each command (`git worktree add/remove`, `git commit`,
`gh pr create`, `gh pr merge`, chains and all, ignoring heredocs and quoted text) and, from the command's output,
adds or closes items under the deepest active task. Open PR items are polled every minute with
`gh pr view`; their status and note follow CI, review and merge, and Claude is told of each change.
A `gh pr merge` closes its PR item at once and says so; with `--auto` the item waits instead, since
GitHub merges only once the checks pass, and the poll closes it then.

A new worktree or branch also gets cleanup tasks (`core/cleanup.ts`). Its item keeps `work`: the main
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
   it), and removes the empty transcript a dying session may write back;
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
