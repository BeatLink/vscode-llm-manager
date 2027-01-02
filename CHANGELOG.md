# Changelog

The Claude Code plugin, the VS Code extension and the Antigravity plugin share one version. Each
release is on [GitHub](https://github.com/BeatLink/vscode-llm-manager/releases) with the extension's
`.vsix`; from 0.50.1 the extension is also on [Open VSX](https://open-vsx.org/extension/beatlink/vscode-llm-manager).

## 0.71.0

- **Every repository of the workspace in the VS Code sidebar.** Each one with a `project/PROJECT.md` has its own
  **Repository** block, also when the window is open on a folder that holds many clones. The shown conversation's starts
  open and the others folded, with their running sessions and open decisions counted beside the name.
- **A session started from a block works in that repository.** Its prompt names the repository's folder
  (`[scope <path> in <folder>]`), and the tasks tool reads and writes the tree there, whichever folder the new tab
  opened in.

## 0.70.0

- **A task tree per repository.** A repository can keep its project, deliverables and tasks as markdown under
  `project/`, committed with the work, with its open decisions, notes, changelog and ideas beside them. A session is
  bound to one of them and writes only inside that scope: the tasks tool gains the ops `take`, `record`, `propose`,
  `resolve` and `migrate`. Words listed in `~/.local/share/vscode-llm-manager/private-words.txt` are never written
  into it.
- **The repository in the VS Code sidebar.** A **Repository** block above the conversation shows that tree, the same
  whichever conversation is shown: tasks by deliverable, open decisions, notes, changelog and ideas. **Start project
  session**, **Plan** and **Start** open a new Claude Code tab with its prompt filled in and its scope set; a row that
  a session works on says so instead. An open decision can be answered there. The conversation below it shows its own
  scope.

## 0.69.0

- **The role and enforcement system is gone.** Removed: the enforcement setting, the `/enforcement` command and the
  unlock buttons; the role table and its guards on agents' writes, commands, types and models; rule packs delivered
  to agents; sealed subagents, their tool-call budget and the circuit breaker; and `repository` and `ruleSections`
  on a task. The tasks tool, the tree, notes, decisions and the rest of the pane are unchanged, and an agent still
  leaves a note under its task with its status, tokens and report. Panes saved by earlier versions load as before.

## 0.68.0

- **A recommendation is a decision.** The pane's rules now tell Claude to file every recommendation or suggestion
  it makes as a decision item in the same turn, so it waits for you in the pane and survives a compaction. The
  **Sync** button and the save before a compaction pick up any that were missed.

## 0.67.0

- **Auto-compact is off by default.** Closing a task no longer compacts the conversation unless you turn
  **Auto-compact** on in the tree's header; with it off there is no 150k save turn either. The **Compact** button
  works as before.
- **A task has a finish line.** The pane's rules now tell Claude that a task's description states its finish line,
  to work one task to it, mark it done and say so plainly, and that what the finish line does not need is not
  added to the tree unless you ask.
- **A role table and role-scoped guards** for sessions that turn enforcement on (`#28`), and tasks that carry their
  repository, issue and rule sections so an agent gets its rules with its task (`#29`).
- **`/trash`** lists, restores and empties deleted conversations (`#49`).
- Deep task titles stay readable in a narrow pane (`#59`); hung pane file calls time out and `/resume` reloads are
  guarded (`#44`).

## 0.66.0

- **Working-set pane projection for the model.** The pane view still keeps every finished task and note for you,
  while `pane_text()` returned to Claude folds closed (`done` / `dropped`) subtrees and older completed siblings into
  single-line summaries (`[+N folded]`), and compaction/restore messages project note titles only. Pass
  `includeDone: true` or `read: [ids]` whenever full history or note bodies are needed.
- **No more subagent `Bash` bloat in the task tree.** Subagent shell commands no longer auto-insert background-job,
  PR or CI rows into the pane, while still settling open PRs when a lander merges them.
- **Strictly one-shot disposable subagents.** Completed subagent IDs are sealed on `SubagentHandback` and
  `agent.report`: `SendMessage` and `Agent({ resume })` targeting a sealed subagent are hard-refused so fresh runs
  replace stale 5-minute prompt caches.
- **Automatic run notes and circuit breakers.** Every spawned subagent gets a running note under its task that
  updates on completion with raw and Opus-input-equivalent (OIE) token counts (falling back to `$.agent.list()` when
  the report omits usage). Subagents are capped at 45 tool calls (leaving `SubagentHandback` open to wrap up), and two
  consecutive checker failures on a task trip a `waiting` decision item and block a third builder spawn until settled.
- **Task-Boundary `/compact`, headless VS Code fix, and 150k pre-save.** Auto-compact now defaults to depth 2
  (watching both Level-1 sections and Level-2 atomic tasks) and compacts at turn end when coordinator context is at
  least 60k tokens, skipping trivial smaller contexts. Both auto-compact and the **Compact** button now invoke
  `/compact` through `$.command.run` first (fixing the headless VS Code `"session.compact not available"` error, `#22`),
  falling back to `$.session.compact()` only if unavailable. Crossing 150k tokens triggers one pre-compaction pane-save
  turn before compacting (`#40`).

## 0.65.0

- **Enforcement, off unless you turn it on.** With it on, Claude's main session in every conversation on this machine is
  refused when it edits a file or runs a command itself, with a line that names the role an agent does that work in.
  Reading, starting agents, messages, the pane, questions, the web and skills stay as they are, and agents' own calls are
  not touched. Turn it on in the pane's Session card, with `/enforcement on`, or in `/config`.
- **Unlock this session** lets the main session edit and run commands again, from the next call until the session ends.
  The pane, the VS Code view and `/enforcement unlock` offer it. While it holds, every view says *Unlocked since* with the
  time, and the Session card keeps the times of all unlocks. Claude cannot unlock a session or turn enforcement off through its task tool, a
  prompt it schedules, another session's message or the pane's saved file.
- **A guard that breaks does not lock you out.** It refuses the call it failed on and tells you. After three failures in a
  row it is switched off for that session, and every view and `/enforcement` say what goes through. Turning enforcement off
  and on again puts it back to work.
- **When the setting cannot be read, a session goes on with what it last knew**, and tells you once.
- **The pane, the VS Code view and the commands are there when the session refuses the tasks tool.** The start stopped at the
  refusal before, for example under a managed `allowedMcpServers`. You are told why the tool is missing, and that
  `/reload-plugins` can bring it back.
- **At the top of the VS Code view, something new above the cards no longer scrolls out of sight.**

## 0.64.0

- **The plugin's own pane is one tree too**, in the terminal and wherever else it is drawn. Notes and decisions stand
  under their tasks, and the separate Decisions and Notes cards are gone. A note shows its title, a click opens its
  text; a settled decision has its answer beside its title. The boxes for a new task and a new note are under the tree.
- **Decisions that wait on you are named above that tree**, whatever is folded or filtered. A press there opens the
  question and goes to it.
- **The same filter as in the VS Code view**: everything, only notes, only open decisions, or only decisions.
- **Rows in the terminal are one line each.** The id stood on a line above the title.
- **A second quick press on an answer no longer answers the next question**, in every view.
- **In the plugin's own pane, a second press on a note's ✕ leaves the next note.** 0.63.0 did this in the VS Code view
  only. A press never counts for an item that took the place of the one that was drawn.
- **What you write for an item that is gone comes back to you.** You are told, and your text is put in the prompt box; in
  Antigravity it stays on the page until you put it away.
- **Antigravity: a problem with writing the copy of an older pane is told once**, not at each step of the agent.
- **A note without a title shows its text with formatting and links** when it is opened in the VS Code view.
- **Claude gets its task tool back** at your next prompt if `/reload-plugins` left the session without it.

## 0.63.0

- **Tasks, notes and decisions are one tree in the VS Code view.** A note or a decision stands under its task, and
  the separate Notes and Decisions cards are gone. A note has a page for an icon, an open decision a yellow frame,
  and a settled one scales, with its answer beside its title. Everything the cards could do is on the rows.
- **Decisions that wait on you stand in a strip above the tree.** It stays in view while you scroll, and leads to the
  question whatever is folded or filtered.
- **A filter for notes and decisions**: everything, only notes, only open decisions, or only decisions, each under the
  tasks they belong to.
- **An item added after the first agent started says so** in its row: *added later*.
- **Collapse all, Expand open and Smart expand fold a task that holds only notes** too.
- **The keyboard keeps its place** in the view when the pane changes.
- **A click counts for the item it was made on**, also when it waited and the ids moved since.
- **A double press on a row's button takes one item**, not the next one too.
- **What you typed stays with its conversation.** It showed in another one's box before.
- **A narrow view is easier to read**: an open row shows its whole title, and the counts and boxes fit at 300 px.
- **A click in the plugin's own pane reaches the VS Code view at once**, not with the next change.
- The view shows everything with a plugin of 0.61 or 0.62, and the 0.62 view does with this plugin. Antigravity
  draws the same view, so it has the one tree as well.

## 0.62.0

- **A note belongs to an item of the task tree**, and its id says which: `N.2.1` lies under task `T.2`. Claude
  reads notes in the tree, where they belong; the Notes section still lists them all.
- **A decision once made is a decision.** It stands with the settled ones, and no longer as a note.
- **Your notes move when a pane is opened.** A note goes under the task it names if it names exactly one, and
  else under the first task. A recorded decision becomes the answer of the open question it names, or a settled
  decision. Nothing is dropped, and the file as it was is kept beside the new one, as
  `<session id>.before-line-items.json`.
- **One task is active at a time**, apart from the tasks above it.
- **Items nest at most 4 levels below a top task.** *Nest* in the tree's header changes that. What lies deeper
  already stays.
- **Once Claude has started an agent, a new task names its section**, and is marked as added later.
- **No more rows for commits, worktrees, branches and their cleanup.** Those in your panes stay, and still close
  when git shows them done.
- **A request to delete says what goes along**, notes counted, and Delete removes just that. What came under it since
  stays, and moves up.
- **No note is lost to an id that moved.** Claude names a note by a number of its own when it rewrites or removes
  one, and nothing changes when that is not the note at that id. The ops of one call go by the ids from before it,
  and Claude is told the ids that your clicks move.
- **Agents add no rows.** Each is asked to leave one note under the task it works on.
- **Mentions of nested notes** (`N.10.1`) follow when the notes are renumbered.
- A window that still runs 0.61 shows and keeps the notes of a pane that 0.62 saved.

## 0.61.2

- **`/resume` inside a running session changes the pane at once**, not at the next prompt. A click on a
  pane that was still drawn for the other conversation changes nothing and says so.
- **A click in the drawn pane is saved at once**, and what is not saved yet is saved when the session ends.
- **Work that overlaps is no longer lost.** Calls, clicks and saves that run at the same time, during a
  change of conversation too, each go on from the pane as the one before left it.
- **`/resume` into a conversation without a pane starts an empty one**, not a copy of the one you left.
  `/clear`, `/branch` and `/rewind` still go on with the pane.
- **Work for a conversation is refused while the pane of the one you left cannot be saved.** It was
  added to the wrong pane before.
- **`/resume` into a conversation whose pane file is damaged starts an empty pane**, not a copy of the
  one you left.
- **Every copy kept beside a pane is asked about, once.** The question is no longer missed after a pane
  that could not be read or a failing store, and not repeated while it is open.

## 0.61.1

- **Every saved pane is kept, in a file of its own**: `~/.local/share/vscode-llm-manager/panes/`, one
  file per conversation, with no limit on their number or size. A pane goes only when you delete its
  conversation, and then to the trash with the transcript.
- **Panes saved by earlier versions are copied there** at the next session start. The copies in Claude
  Code's plugin store are left as they are.
- **A save that fails is shown**, and tried again at the next change and when the session ends. A
  damaged pane file is kept beside the new one and reported.
- **Opening a pane never replaces another copy of it.** When a reload of the plugin or an upgrade finds
  a pane that was changed in two places, both are kept, and a waiting decision in the pane says which
  one you see and where the other is.
- **`/resume` inside a running session shows that conversation's own pane**, and saves the one you left.
- The Antigravity plugin keeps every pane too, as files in its data folder.

## 0.61.0

- **Cleanup tasks for every worktree and branch.** One made in Bash (or with Claude Code's worktree
  tool) gets its follow-up tasks at once: land it on the default branch, fast-forward the local one,
  remove the worktree, delete the branch here and on origin. The plugin closes each when git shows it
  done, wherever it was done, and asks GitHub about squash merges. The Worktree task now closes with
  the last of them, not when the worktree goes.

## 0.60.0

- **Left-open work as GitHub issues.** At Finalize (or when asked) Claude offers the items left open;
  you tick the ones to file, with a warning when the repository is public, and the plugin creates one
  issue each, with its steps as a checklist and the notes that go with it. Nothing is filed without
  your press. The tasks tool's new op is `file`.
- **The pane follows issues.** A filed item links to its issue and is checked every minute: it is done
  when the issue closes, dropped when it closes as not planned or a duplicate. `watch` takes
  `issue:owner/repo#12` or the issue's URL.
- **Issues as tasks.** Paste an issue's link (or `owner/repo#12`, or `#12`) in the New task box, or ask
  Claude (op `import`), and it becomes a task that follows the issue.

## 0.59.0

- **Delete takes the leftovers.** Delete and `/delete` also remove the conversation's scratchpad,
  session environment and file history, which piled up outside the transcript.
- **`/sweep`** lists the scratchpads, session environments and file histories of sessions whose
  conversation is gone; `/sweep remove` removes them in the background.
- **The trash moved** to `~/.local/share/vscode-llm-manager/trash` (from claude-chat-manager's
  folder, which this replaces).

## 0.58.0

- **Hand off button.** The pane's bar (and the VS Code view's) has **Hand off**: Claude reads the
  pane, picks the open work that can go on without this conversation, and hands each piece to its own
  sibling session with op `handoff`, keeping the task in progress here. It says what went where.

## 0.57.0

- **Sibling sessions.** The tasks tool's new `handoff` op opens a new session in its own tab, with
  its first prompt filled in, and hands it tasks (with everything under them) and notes (with the
  notes under them). The tasks move: the open ones are dropped here with a note saying where they
  went, and they load into the new session's pane once its prompt is sent; the notes are copied. The
  new session is told how to message the first one back. In VS Code the tab opens through the
  companion extension (new bridge message `POST /open`), else through the `vscode://` link; outside
  VS Code a terminal window opens.

## 0.56.0

- **The tasks tool costs less context.** Its description holds only the rules for every turn (about a
  third of its old length); the rest is split into guide topics (tasks, ids, delete, watch, comments,
  decisions, notes, format) that come with the first call using what they cover, once a session and
  again after a compaction, or on request with `guide: [topics]`. Field descriptions are shorter.
- **Answers list notes by title.** A note's body shows when the call writes it, or with
  `read: [ids]`; the pane handed back after a compaction or a restart still shows every note whole.

## 0.55.0

- **Notes are the conversation's memory.** Claude is told to save each finding, constraint and
  decision as a note the moment it learns it, written to stand alone, and to treat what it read to
  get there (file contents, command output, search results) as throwaway. Subagents are told the
  same, and read-only agents (Explore, Plan, research) now add notes too instead of only reading.
- **The pane comes back after every compaction.** After a compaction, the plugin's or Claude Code's
  own, the whole pane (tasks and notes) is handed back to Claude, so what was saved to it survives
  whatever the summary dropped.
- **Sync tasks** also saves as notes what the conversation holds and the pane lacks.

## 0.54.2

- A pull request merged with `gh pr merge` is said in the conversation (*PR #6 … is now done:
  merged*), as a merge the poll sees is.
- `gh pr merge --auto` no longer marks the PR merged at once: it stays waiting (*auto-merge on*)
  until the poll sees GitHub merge it.

## 0.54.1

- **Watches keep going.** The minute's check of pull requests, runs and commits restarts itself:
  a prompt, a turn, a click in the pane or the view, or a tasks call starts it again (and checks at
  once) when two minutes passed without one. An expanded watched task shows *checked 40 s ago*, or
  why the check failed.
- **Debug log.** The plugin logs its polls, settles, saves, pushes to the VS Code view and the
  view's clicks to `~/.claude/plugins/logs/vscode-llm-manager/<session id>.log` and to
  `claude --debug`.
- A burst of pane changes saves once or twice instead of once per change, and a post to the VS Code
  view that gets no answer in 10 s no longer holds every later one.

## 0.54.0

- **MCP servers.** A new MCP servers card, in the pane and the VS Code view, lists the session's MCP
  servers with their state and tool count. Every server is held at the start of each session (*Off
  at start*, on by default), so none costs context until you switch it on; star a server to let it
  start on. *Switch off* takes a connected server's tools out of the session, *All off* does so for
  every one.
- A usage question has a fourth answer, *Switch off MCP servers and reduce token usage*: Lean mode,
  every MCP server off, and a compaction so their tools leave the context.

## 0.53.2

- A fold or an opened row in the VS Code view stays as you set it: a pane the plugin read before your
  click can no longer arrive after it and undo the click. The plugin sends one pane at a time and says
  with each how many clicks it has applied; the view keeps showing a click until a pane that has it comes.
- Smart expand opens a branch you folded when new work lands under it (an item added there, or one
  started or reopened); otherwise your folds stay. It still folds a branch when it finishes and opens a
  new decision, and it never opens or closes a task's details.

## 0.53.1

- The extension's marketplace page has a full description, and this changelog ships with it.

## 0.53.0

- **Work that waits.** The plugin follows what Claude starts and closes the task when it ends:
  pull requests (CI, review, merged or closed), every GitHub Actions run on a pushed commit or a
  release tag, and commands left running in the background (done on exit 0, open with the exit code
  when they fail).
- The tasks tool takes a `watch` field, so Claude can have the plugin follow any pull request,
  Actions run, or the runs on a commit or tag.

## 0.52.0

- A click in the view stays shown until the plugin's next update includes it, so folds and answers
  no longer flick back; the same answer sent twice is taken once.
- **Smart expand** is its own toggle (folds finished branches and opens new decisions as Claude
  works); **Expand open** is a one-off command again.
- Commits are recorded as done, titled by their message's first line, instead of open
  "Commit Commit" tasks someone had to close.

## 0.51.0

- A parent task shows the most pressing status under it (pending decision, active, waiting, open,
  done, dropped), its icon ringed when the status comes from below.
- A Dropped badge in the task counts.

## 0.50.1

- The view keeps the row you are reading in place while rows are added or opened above it.

## 0.50.0

- Notes have titles, open like tasks, and form a tree filed by topic.
- New decisions open on their own; an answer shows only inside its opened decision.
- Total and Notes counts; "✓ N done" rows for what the status filter hides; "No description yet.".
- Usage bars turn green, blue, yellow and red as they near your Ask-at threshold.
- `svg` code blocks draw as pictures; the hint line under the cards is back.
- A click shows at once while Claude is busy, with a note that it waits.

## 0.49.0

- A Session card: session id, transcript file, scratchpad folder, peer name and address, each with Copy.
- A comment on an answered decision keeps its answer; decisions lose the start/done/drop buttons.

## 0.48.1

- Lean mode reaches Claude as a conversation message, repeated after each compaction.

## 0.48.0

- The Decisions card's Open and Settled blocks fold as a whole.

## 0.47.0

- Pacing in Claude Code: lean mode, a pause for a time or until a time, and an automatic resume a
  minute after a usage limit resets.

## 0.46.0

- Antigravity support: the same pane, core and view as an Antigravity plugin.

## 0.45.0 – 0.45.2

- A status filter replaces Hide done; the task counts are linked badges under the header.
- Auto-compact moved to the Usage card under the context bar.
- 0.45.2 fixed the Nix build.

## 0.44.0 – 0.44.4

- Ids read `T.1.1` for tasks, `D.2.2` for decisions and `N.1` for notes; saved panes convert.
- The view takes its colours from the editor theme, with status icons and an expanded row joined to
  its details.

## 0.43.0 – 0.43.1

- The view's rows match the plugin pane; your own stylesheet can be laid over the built-in one.

## 0.42.1 – 0.42.3

- The first release of the VS Code extension: the Conversation pane in VS Code's sidebar.
- The repository is a Nix flake with the extension as a package.
- The plugin's own pane hides while the VS Code view shows the conversation; `/pane` toggles it.
