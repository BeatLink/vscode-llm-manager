# Tool and message reference

How Claude and the pane talk to each other: the `tasks` tool Claude calls, and the messages the pane
sends Claude when you act in it.

## The `tasks` tool

Registered as `mcp__vscode-llm-manager__tasks`. One call takes a list of ops, applies them in order, and
answers with a line per op, then the whole pane as text (the outline). A call with no ops just reads
the pane.

```json
{ "ops": [
  { "op": "add", "title": "Fix the login redirect", "status": "active" },
  { "op": "add", "parent": "T.1", "title": "Reproduce it", "status": "active" },
  { "op": "update", "id": "T.1.1", "status": "done", "note": "1a2b3c4" },
  { "op": "note", "parent": "T.1", "title": "Cause", "text": "The redirect drops the query string" }
] }
```

### Ops

| op | Fields | What it does |
|---|---|---|
| `add` | `title` (required), `parent`, `position`, `kind`, `description`, `status`, `note`, `options`, `explanation` | Adds an item. No `parent` makes it a top-level task (once an agent has started, a task has to give `parent`, `''` for the top level). `kind` is `task` or `decision`; giving `options` makes it a decision. A decision starts `waiting`, a task `open`. `position` places it among its siblings (1 is first); absent, last. |
| `update` | `id` (required), `uid`, any of `title`, `description`, `status`, `note`, `options`, `explanation`, `comment`, `by`, `parent`, `position` | Changes an item. `comment` appends to its thread, as Claude's; with `by: "person"` it records words you said in the chat as yours. `parent` moves it (`''` for the top level); `position` reorders it. On a note, `note` or `description` is its new text; it has no status and takes no comments, and a new title or text takes its `uid` (see [Ids](#ids)). |
| `note` | `text` (required), `title`, `parent`, `position`, `kind` | Adds a note under `parent`: a task, a decision or another note, or `''` for what applies to the whole session, which goes under the first top-level task. Without `parent` it goes under the one task its text names, else the active task, else the first one. `kind: "decision"` records a decision once made, as a settled decision item, and the answer shows its whole text. |
| `remove` | `id`, `uid` (both required) | Removes a note with the notes under it. A decision under it moves up. |
| `delete` | `ids` | Asks you to delete items with everything under them. Nothing is removed until you confirm in the pane; the outcome arrives as a message. What comes under them after the request is no part of it: it stays, and moves to the nearest item above that stays (a note with none goes under the first top-level task). |
| `handoff` | `text` (required), `ids` | Opens a sibling session in its own tab with `text` as its first prompt, and hands it the tasks (each with everything under it) and notes (each with the notes under it) that `ids` names. See [Sibling sessions](#sibling-sessions). |

Statuses: `active`, `open`, `waiting`, `done`, `dropped`.

### Rules of the tree

These hold for every call. An op that breaks one is skipped or done in part, and its line says why.

- **One task is active at a time**, its parents aside. A second one keeps its status until the first is
  done, waiting or open. A call counts as a whole, so the order of its ops does not matter. Rows the plugin keeps itself (a pull request, a CI run, a background command) do
  not count.
- **Items nest at most 4 levels below a top task**; the pane's **Nest** setting changes that. The line of a
  refused item names the place where it fits. A note given without `parent`, and the plugin's own rows,
  are exempt. What lies deeper already stays.
- **After the first agent start, a new task names its section** in `parent`, and is marked `added later`.
- **A note holds notes and decisions, no tasks.**

Besides `ops`, a call takes `read` (ids whose texts to show) and `guide` (topics: `tasks`, `ids`,
`delete`, `watch`, `comments`, `decisions`, `notes`, `format`, `handoff`). The tool description holds only the rules
for every turn; each topic's details come with the first call that uses what it covers (once a session,
and again after a compaction), or on request with `guide`.

### Ids

An item's id is its place: `T.1` is the first top-level item, `T.3.6.5` the fifth child of the sixth
child of `T.3`. The letter gives the kind: `T` a task, `D` a decision (`D.2.2`; `T.2.2` still finds it),
`N` a note (`N.2.3` is the third item under `T.2`). A move, an add with `position`, a removed note or a
confirmed delete renumbers what follows. The answer lists every rename:

```
moved T.3 → T.1.1
renumbered T.3 → T.1.1, T.1.1 → T.1.2 (with what is under them)
```

Ids that texts in the pane mention (titles, descriptions, notes, explanations, comments) are
rewritten to match. Panes saved with earlier ids (`a`, `a1`, `b6`; `t3.6.5`, `T-3.6.5`, `n2`) are
converted when they load, and so are the ids of notes from before 0.62 (`N.4` becomes `N.2.3`, the place it
got); Claude is told those changes once.

All ops of one call name items, of every kind, by the ids from before the call, whatever the ops above them
moved or removed. An id that was free before it is the item that an op of the call gave it to, by adding or moving
it, for the rest of the call; given out twice, it is the later one. An item put at an earlier `position` takes an
id that was in use, so its children go into the next call. An `added` line names the parent.

An id read before a renumbering can be another item's by now, for one because another agent removed a note. A
note also has a number that never changes, its `uid`, which the outline shows as `[note 17]`. An `update` with a
new title or text, and `remove`, name it:

```json
{ "op": "update", "id": "N.1.3", "uid": 17, "note": "The redirect drops the query string and the fragment" }
```

When that id is another note's by now, nothing changes, and the answer says where the note is:

```
skipped: N.1.3 is unchanged. It is now "Retry limit" (uid 21), and uid 17 is N.1.2 "Cause"
```

Without a `uid` nothing changes either, and the answer names the note at that id and its `uid`. A move needs none.

### The outline

```
T.1 [active] Fix the login redirect
  T.1.1 [done] Reproduce it (1a2b3c4)
  D.1.2 [decision, waiting] Keep the old URL format?
    > person: only for a release
  N.1.3 [note 17] Cause
T.2 [open] Update the docs
  T.2.1 [open; added later] Mention the redirect

Notes show by title; read: [ids] shows a body.

Awaiting the person's confirmation to delete: T.2
```

Each line is `id [kind, status] title (note)`; a note has its `uid` in place of a status. A note shows by its title; its body shows, indented under it, when the call writes it, or with `read: ["N.1.3"]`, which also shows a decision's or a task's description. The pane handed back after a compaction or a restart shows every note and every settled decision in full. A comment thread follows its item, one level in, oldest
first, as `> author: text` (`person`, `claude` or `agent`); a multi-line comment's later lines are
indented under its text.

### Text in items and notes

Descriptions, explanations, notes and comments are markdown. The pane also draws:

- `![alt](path or https URL)` and plain paths to picture files as pictures;
- ` ```mermaid ` and ` ```svg ` blocks as diagrams;
- file paths (absolute, `~/`, or a markdown link to a path relative to the working directory, with
  `#L12` for a line) as links that open the file in the editor.

The tool's description asks Claude to show decisions visually where it helps: before/after
screenshots, a Mermaid diagram of the architecture as it is and as proposed, a small comparison table.

## Messages the pane sends Claude

Some arrive as a new prompt (they start a turn); others are added to the conversation as a note
Claude reads on its next turn.

| You... | Claude receives |
|---|---|
| pick an option or answer a decision | prompt: `D.1.2 (Keep the old URL format?): only for a release` |
| comment on a task | prompt: `T.1 (Fix the login redirect): <your comment>` |
| answer or comment on an item that is gone | nothing: you are told, and your text comes back to you |
| press ▶ on a task | prompt: `T.1 (title): start working on this task now.`, and which other task is still active |
| press ✓ or ✕ on a task | note: `The person marked T.1 (title) done in the conversation pane.` |
| add a task | prompt: `T.3 (title): new task added in the conversation pane.` |
| add or remove a note | note: `The person added note N.1.4 in the conversation pane: ...` / `removed note N.1.4 ...`, with the ids that moved |
| confirm or decline a delete | note: `The person confirmed deleting T.2, T.2.1 ...`, with the ids that moved / `declined deleting ...` |
| press Sync tasks | prompt: update the tree to match the conversation, changing no code |
| press Summarize | prompt: print About, Done, Open and a one-line Next, changing nothing |
| press Proceed | prompt: carry out the step last recommended, without asking again |
| press Hand off | prompt: pick the open work that can go on apart and hand each piece to its own sibling session with op handoff, without asking first |
| switch an MCP server off or on | note: `The person switched off MCP server docs in the conversation pane: ...` |
| unlock the session, or turn enforcement on or off | note: `The person unlocked this session: ...` / `The person turned enforcement on: ...` |
| press Finalize | note with the close-out rules, then prompt: `Finalize this conversation now.` |

The pane also tells Claude, on its own:

- when a conversation resumes: the restored pane (outline and notes);
- after every compaction, the plugin's or Claude Code's own: the whole pane again (outline and
  notes), so what was saved to it survives whatever the summary dropped;
- when a tracked pull request changes: `T.1.3 (PR #42 ...) is now done: merged.`;
- when a usage limit passes its threshold, and when a decision about it was answered in another
  conversation;
- when a halted conversation's usage limit resets: a prompt to resume the work.

With [enforcement](architecture.md#enforcement) on, a refused call of the main session answers one line that names the role,
such as `Refused: enforcement is on, and the main session edits no files. Hand this to an agent in the builder role.`

## Sibling sessions

Claude can hand work to a new, independent session with `op: "handoff"`: `text` is the new
session's first prompt and `ids` the tasks and notes to give it.

1. The handed tasks and notes are kept in the plugin store, which every session shares, under a
   token such as `h-3k9x0b2m7q`.
2. A new Claude Code tab opens in the same VS Code window, through the companion extension, with the
   prompt in its box and `[handoff h-…]` at the end. Without the extension, the
   `vscode://anthropic.claude-code/open` link opens one; outside VS Code, the `claude-cli://open`
   link opens a terminal window in the same working directory. A prompt over 4,000 characters is cut
   in the box and arrives whole with the handoff.
3. Here, the handed tasks that were still open are dropped, with `handed to a sibling session (h-…)`
   in their note. The notes, those under a handed task among them, are copied and stay.
4. The prompt waits until you send it. Then the new session claims the token (one session only, even
   if the prompt is sent twice) and loads the tasks and notes into its pane, renumbered after its
   own, with the ids their texts mention following them. At most one of them is active there. A note handed without its task goes under the new
   session's first task. Claude there reads the handed pane, and
   the first session's name for `SendMessage` so it can report back.

**Hand off** in the pane's bar asks Claude to choose: it hands each open piece of work that can go on
without this conversation to its own sibling session, keeps the task in progress and what is tied to
it, and says what went where.

An unclaimed handoff is kept for 7 days. If no tab or window can be opened, nothing is handed over
and Claude is told so.

## Subagents

Every subagent Claude starts is told about the tree: to read it first, to add no tasks and change none, and
to save what it finds and decides in one note under the deepest task being worked on (the nearest one above it where that lies too deep for a
note), rewritten as it learns more. The main conversation keeps the tasks. Forks and resumed agents are left as they are.

## Notes as the conversation's memory

A compaction replaces the conversation with a summary, and what the summary keeps is not yours to
choose. The pane is kept apart from the conversation and is never summarized. So Claude is told to
write a note the moment it learns something later work depends on (a finding, a cause, a constraint,
a decision with its reason, what was tried and failed), each written to stand alone, and to treat
what it read to get there (file contents, command output, search results) as throwaway. After every
compaction the pane is handed back whole. **Sync tasks** also saves, as notes and settled decisions, what
the conversation holds and the pane lacks.

## Tracked git and GitHub work

From Claude's `git` and `gh` commands, the pane adds under the item being worked on:

- the CI runs of a push or a release, in a repository with GitHub Actions;
- each pull request it opens, polled every minute with `gh pr view`: CI and review state appear in
  its note, and a merge or close finishes it.
