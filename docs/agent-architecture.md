# Agent architecture: design

This page proposes how the plugin runs a coordinator and its agents. It is for the owner to approve.
Build issues are opened after approval. The brief is
[issue #18](https://github.com/BeatLink/vscode-llm-manager/issues/18).

## Summary

- Four roles: coordinator, researcher, builder, checker. A landing script lands finished work.
- Each role's tools come from its agent file. The plugin's hook limits what a tool may touch.
- Each task carries its repository. The agent gets that repository's rules when it starts.
- Stages run in order: research, build, check, land. A short lane skips research. Check is never skipped.
- Notes and decisions become line items in the task tree. Each agent run is one line under its task.
- A second view, "Roles and rules", manages roles, rule sections, packs, stages and scripts.
- Agent reports are filed as notes. A close-out check lists what is not yet saved.
- The session saves to the pane before compaction. Background jobs are rows with live output.
- Sessions claim the work they own. One lock keeps heavy jobs to one at a time.
- X-Dev is retired. Its notifications are kept, in a small form.
- The store size fault ([#20](https://github.com/BeatLink/vscode-llm-manager/issues/20)) is fixed first.

### Words used here

- **Coordinator:** the main session. It talks to the owner and hands work to agents.
- **Agent:** a subagent the coordinator starts. Its **agent file** sets its prompt, tools and model.
- **Hook:** plugin code that Claude Code calls at an event. It can allow, change or refuse.
- **Pack:** the rule files of one project. A **rule section** covers one kind of work, such as tests.
- **Resolver:** the script that turns a role, a repository and section names into rule text.
- **Stage:** one step of a task. A **lane** is the list of stages a task goes through.
- **Run:** one agent doing one stage of one task.
- **Claim:** a record that a session owns a piece of work.

### How to read the status marks

Statements about how Claude Code or the plugin behaves carry one of these:

- **tested live:** tested live on Claude Code 2.1.358 (`claude -p`).
- **declared:** read from the plugin API declarations, not run.
- **read:** read from the source or files at the named path, not run.
- **unverified:** not checked.

Plugin paths are in this repository, at version 0.61.0.

## 0. Answers to confirm

### The management view

A second view, "Roles and rules", sits beside the Conversation view. It is served from the files on
disk. Small controls change the structured parts, such as a role's model. The text of a file opens in
the editor. Section 4 gives the rules for the view.

```text
ROLES AND RULES
─────────────────────────────────────
▾ Roles
  coordinator   Opus    7 tools  [on]
  researcher    Sonnet  7 tools  [on]
  builder       Opus    …        [on]
  checker       Opus    …        [on]
  landing       Haiku   …        [on]
▾ Rule sections     app-a  app-b  all
  code               ●      ●      ●
  docs               ●      ·      ●
  tests              ●      ●      ●
  UI checks          ●      ·      ·
  review             ·      ·      ●
▾ Packs
  app-a    user/app-a
  app-b    user/app-b
     differs from main   [open]
▾ Stages
  full    research › build › check › land
  short              build › check › land
▾ Scripts
  check      Tests, types and lint;
             prints only failures
```

The names and counts are sample data.

### Decisions

"Authorised session" means the session the owner authorised on 2026-12-27 to answer for them.

| Decision | What was chosen | Who answered |
| --- | --- | --- |
| Role limits | Split: tool lists in the agent files, conditional limits in the plugin's hook | Owner, directly |
| Push guard | The hook refuses push, pull-request and merge commands from every role; only the landing script does them; an OS sandbox is a later investigation | Owner, directly |
| X-Dev pipeline | The session manager keeps its own stage order; X-Dev is retired | Owner, directly |
| Stage runner | The coordinator starts each stage's agent; the session manager checks the order and records each run | Authorised session |
| Rule delivery | The task carries the repository; the agent-start hook adds the rules; the start script is the fallback | Authorised session |
| View form | A second view, with the real file opened in the editor | Authorised session |
| Claims | One claim per piece of work; the second session is refused | Authorised session |
| A typed `/compact` | Save to the pane first, then compact; the notice says how to skip the save turn | Authorised session |
| Background jobs | The job script's jobs and Claude Code's own background commands both get a row | Authorised session |
| X-Dev keep-or-ditch | The table in section 3, accepted as marked with one change: notifications are kept | Owner, through the authorised session |

**For the owner to confirm with this page**, proposed by the design (section 6, Notifications):

- The notification channels in this build: a desktop notification, and a phone push through ntfy
  (section 6).
- Switching off the notification for "a run passed and the next stage follows", so that only runs
  that need the owner notify (section 6).
- A rule file's text is edited in a worktree and landed from the view (section 4).
- Closing issue #9 as superseded when build issue 8 lands (section 8).

The brief also carries the owner's rulings used here: landing without asking when the conditions
hold, mechanical work without pauses, four roles and a model per role. Approving this page confirms
them as written.

## 1. Roles and enforcement

There are four roles and a landing script. The script is not a role. Until the session manager can
start it, a thin runner on Haiku runs it.

Two kinds of limit apply.

- **Which tools a role has** is the `tools:` line of its agent file. The main session is started as
  the coordinator agent.
- **What a tool may touch** is enforced by the plugin's hook. It reads one role table in code, tested
  with the plugin test kit (`claude plugin test`).

<details><summary>Why split</summary>

A tool list cannot say "only inside the worktree"; a hook can. The list stays in the file Claude Code
reads and the view edits, so it holds with the plugin off. Each limit has one home.

</details>

### Role table

| Role | Model | Tools (`tools:` line) | What the hook refuses | Test status of the mechanism |
| --- | --- | --- | --- | --- |
| coordinator | Opus; Fable only when the owner selects it | `Agent`, `Read`, `Grep`, `Glob`, `Skill`, `AskUserQuestion`, the pane tool. No edit or shell tool | Starting any agent but the three roles and the landing runner; push, pull-request and merge commands; writes in a main checkout | Main session as an agent, and limiting which agents it starts: tested live from the command line. In the editor: **unverified** |
| researcher | Sonnet | `Read`, `Grep`, `Glob`, `Bash`, `WebFetch`, `WebSearch`, the pane tool | Writes outside a scratch folder; push, pull-request and merge commands; writes in a main checkout | Refusing a call by agent: tested live. Spotting a write inside a shell command: a guard only |
| builder | Opus; Sonnet for docs-only work | Read, edit and shell tools; exact list **open** | Writes outside its task's worktree; push, pull-request and merge commands; writes in a main checkout | Refusing a call by agent: tested live. Path check against the worktree: **unverified** |
| checker | Opus | Read and shell tools; exact list **open** | Writes outside a scratch folder; push, pull-request and merge commands; writes in a main checkout | As for the researcher |
| landing runner (interim) | Haiku | A shell to run the script; exact list **open** | Push, pull-request and merge commands other than through the landing script; writes in a main checkout | Refusing a command: tested live. Telling the script from a typed command: **unverified** |

- The coordinator and researcher tool lists are the `tools:` lines of today's
  `~/.claude/agents/coordinator.md` and `researcher.md` (read).
- No agent ever runs on Fable. The hook refuses such a start (refusing a start: tested live;
  reading a start's model before it runs: **unverified**).
- The coordinator may raise one run from Sonnet to Opus and states why. The reason is recorded on
  the run line. How the coordinator passes it is left to the build.
- The checker is never the run that built.
- The **scratch folder** is the session's scratchpad directory that Claude Code provides. The
  `SubagentStart` hook input carries it as `scratchpad_dir` (tested live).
- A **main checkout** is a repository's first working folder, as opposed to a worktree.

### How the hook works

- `tool.offer` hides a tool from one agent type, or from the main session only (tested live).
- `tool.call` refuses or rewrites a call (tested live). The call carries the agent's id, but not its
  type or folder (tested live). The plugin looks those up in `$.agent.list()` (tested live at the
  report event) or in a map it keeps from `agent.spawn`.
- `agent.spawn` refuses a start or rewrites its prompt (tested live). It returns the model and the
  agent's id (tested live).
- `agent.report` sees an agent's final report before the coordinator does, and can rewrite it
  (tested live).
- A guard that throws **lets the call through** unless it has a `.catch` (tested live). Every guard
  has a `.catch` that refuses. `claude plugin validate plugin` lists guards without one (tested
  live), and a test holds that list empty.

The role table replaces `READ_ONLY_AGENTS` in `plugin/core/rules.ts` (read).

### Honest limits

- A command matcher is a guard, not a wall. A command spelled another way gets past it (declared).
  Every agent runs as the same user, with the same SSH agent and `gh` login (read: the git
  configuration and environment).
- The hooks exist only while the plugin is loaded, so there are none under `--bare` or `--safe-mode`
  (read: `claude --help`). With the plugin off, only the `tools:` lines hold.
- The `main` branch of this repository is protected on the server: pull request required, no force
  push, required check (read with `gh api` on 2026-12-27). Other repositories were not checked.
- A real wall needs an OS sandbox around agents' shells. It is a later, separate investigation.
- A `permissions.deny` entry removes a tool from the whole session, agents included (tested live), so
  it cannot limit the main session alone.
- If the `agent` setting does not work in the editor, the plugin hides the main session's tools with
  `tool.offer` instead (tested live).

<details><summary>Why a guard and not a wall</summary>

The guard stops an agent that drifts from its rules. A sandbox is the only real wall, and its effect
on builds and tests is not tested.

</details>

## 2. Rules and packs

Each pane task carries its repository. The coordinator sets it when it plans the task. The same field
serves packs, worktrees and claims.

At an agent's start:

1. The plugin's agent-start hook calls the resolver.
2. The resolver is `~/.claude/scripts/agent_rules.py`, run as a command. It takes a role, a
   repository path and the wanted sections. It prints text. This command form does not exist yet.
3. The hook appends the text to the agent's prompt (rewriting a prompt: tested live).
4. The hook sets the agent's folder to the task's worktree (the field is declared; setting it from
   the hook is **unverified**).
5. The plugin marks the start as delivered.

The plugin does not look packs up itself. One resolver serves both delivery points.

- The settings hook on `SubagentStart` stays as the fallback. It matches on the git repository of the
  agent's folder. It prints nothing when it sees the plugin's mark. How the mark reaches it, and
  which hook runs first, is **unverified**.
- With the plugin off, an agent gets the whole pack, never none.
- Universal rules and the role file arrive through Claude Code itself (tested live).
- The coordinator's own pack follows the repository of its top task. The plugin adds it as context
  when that repository is set or changes (adding context at a prompt: declared).
- A handoff carries the repository, so the receiving session gets the right pack.
- The coordinator names the task id on the first line of the agent's prompt. The hook refuses a
  start without one (reading the prompt and refusing: tested live). The plugin does not guess the
  task from the deepest active item.
- The coordinator sets a run's rule sections on the task. When a task names none, the resolver gives
  the role's default set.

The section names, the repository key in `packs/index.json` and the resolver's command line are
**open** until they are posted on issue #18.

<details><summary>Why from the task</summary>

A run is given only the rule sections its task needs. Only a delivery point that sees the task can do
that. Today the script picks the pack from the folder, by path prefix (read:
`~/.claude/scripts/agent_rules.py`).

</details>

## 3. Stages

The stage order is data: a small JSON file beside `packs/index.json`, shown and edited in the view.
Its name is left to the build.

| Lane | Stages |
| --- | --- |
| full | research, build, check, land |
| short | build, check, land |

- Check is never skipped.
- The coordinator sets the lane when it plans the task. The task shows its lane.
- The coordinator starts each stage's agent. The hook refuses a start that is out of order (refusing
  a start: tested live).
- A failed check sends the task back to build: the same task, a new run.
- The owner can override a refusal with a written reason, recorded on the task. A button on the
  refused task's row has a reason field. Only the pane can give an override, so a model cannot.
- The session manager records the model and token use of each run (model: tested live; tokens from
  `$.agent.list()`: declared).

<details><summary>Why the coordinator and not a workflow script</summary>

The report hook does not fire for a workflow's agents (tested live), and a workflow has no stopping
point between stages for a question to the owner. A workflow lane is a possible later issue.

</details>

### The landing stage

The end state: when the checker's report passes and the landing conditions hold, the session manager
starts the landing script itself, with no coordinator turn and no model. In the interim a thin Haiku
runner runs it.

The landing conditions: nobody's work is overwritten, no force push, and the change is immaterial or
non-disruptive, or, where it could disrupt, a mechanism such as CI stands behind it.

The session manager lands with no model when the checker's verdict is pass and the landing script's
own checks hold: the expected files match, the checks are green, nothing is forced. No machine can
decide whether a change is disruptive with no mechanism behind it. Where the coordinator has flagged
a task as needing that judgement, landing waits for a decision item.

The script is `~/.claude/scripts/land.py`. It takes the worktree, a message file and a list of the
files expected to change, and stops with `LAND-FAILED <name>`. It was not on this machine on
2026-12-27. The plugin does not rebuild it.

### The report shape

Every report has these parts. The hook checks them at the agent's report.

| Part | Content |
| --- | --- |
| Done | What was done |
| Evidence | Output, log line or link for each claim |
| Not checked | What was left unchecked |
| Questions for the owner | Decisions the agent did not take |
| Verdict (checker only) | Pass, or numbered findings |

A report without the shape is returned to the agent once, then filed as malformed. How the plugin
returns it is **unverified**.

### X-Dev: keep or ditch

The session manager keeps its own stage order and does not connect to X-Dev. X-Dev is retired
([X-Dev#126](https://github.com/x-tech-laboratories/X-Dev/issues/126)). The table is read from
X-Dev's source at `origin/main` 2ef0ccd. X-Dev was not built or run. The only record of use found is
a development profile with runs of 2026-11-20.

Marks: **taken over** (the session manager builds it for this retirement), **covered** (exists in the
rules or tools), **planned** (already in this design), **dropped**.

| # | X-Dev provides | Mark | Where it goes, or why |
| --- | --- | --- | --- |
| 1 | Triage stage | planned | researcher; the coordinator plans the tree; short lane |
| 2 | Plan stage | covered | coordinator and researcher rules |
| 3 | Specify stage (failing tests first) | dropped | as a stage; see default 1 |
| 4 | Implement stage | covered | builder |
| 5 | Verify stage | covered | checker and its UI-check rules |
| 6 | Extract stage (move code to X-App) | covered | build and check rules |
| 7 | Docs stage | covered | builder's docs section |
| 8 | Review stage | covered | checker; landing script; see default 2 |
| 9 | Release stage | dropped | contradicts current release rules |
| 10 | Deploy stage | covered | X-Nix brings releases by itself; host-work rules |
| 11 | Close stage | covered | landing script, issue closing, save-before-end rule |
| 12 | Stage files and their editor | planned | role files, stage order as data, the view |
| 13 | Next stage, model and effort per stage | planned | model per role; no per-run effort setting |
| 14 | Headless runner | dropped | the coordinator starts agents |
| 15 | Run record | planned | run line with model and tokens; no commits or money cost |
| 16 | Stage report format | planned | report shape check |
| 17 | Status sheet per item | covered | task tree, notes, the issue; see default 3 |
| 18 | Questions with reasons and choices | covered | decision items; questions in reports |
| 19 | Live run view and steering | dropped | Claude Code has its own views |
| 20 | Permission modes and per-call approval | dropped | Claude Code's prompts; role limits |
| 21 | Retry and discard | dropped | discarding resets work |
| 22 | A worktree per item | covered | builder rules; a start-work script is planned |
| 23 | Send back, and override a failed gate with a reason | **taken over** | send-back and owner override, above |
| 24 | Short path for small changes | planned | X-Dev has none; the short lane is new |
| 25 | X-App checks | covered | they live in X-App and stay |
| 26 | Report, status, worktree, scope and CI gates | planned | report check, path limits; CI watch exists |
| 27 | Test, type and lint gates | planned | the check script; CI |
| 28 | Tests-fail-first, tests-kept and size gates | dropped | see default 1 |
| 29 | `x-dev-check` command | dropped | ships only inside the private X-Dev package |
| 30 | Items (features and bugs) | covered | GitHub issues; `file` and `import` ops |
| 31 | Proposals inbox | covered | GitHub issues; the issue offer |
| 32 | New item from free text | dropped | the coordinator writes the issue |
| 33 | In-run tools over local HTTP | dropped | the pane tool |
| 34 | MCP server `x-dev` (60 tools of its own) | dropped | the pane tool; `gh` for issues |
| 35 | `/advance` command | dropped | the coordinator and the stage order |
| 36 | HTTP API, tokens, sign-in | dropped | not needed |
| 37 | Board across repositories | dropped | see default 4 |
| 38 | Item and repository pages | dropped | GitHub issue pages |
| 39 | Runs page with tokens and cost | planned | per run and per session; see default 5 |
| 40 | Changes view and diff | dropped | the editor's source control |
| 41 | Item history | dropped | GitHub issue history |
| 42 | Notifications | **taken over** (small form) | section 6, Notifications |
| 43 | GitHub mirror of reports and status | planned | reports kept as notes; see default 3 |
| 44 | Link or open an issue for an item | covered | `file` and `import` ops, `gh` |
| 45 | Pull request tracking | planned | PR and CI watches exist; landing is planned |
| 46 | GitHub webhooks | dropped | the plugin polls |
| 47 | GitHub sign-in from the app | dropped | `gh auth login` |
| 48 | Desktop app and daemon | dropped | the editor |
| 49 | Web server and NixOS module | dropped | not needed |
| 50 | Android app | dropped | uninstall from the phone if present |
| 51 | Device sync, backups, settings, plugins | dropped | not needed |
| 52 | Release and CI workflows | dropped | archive the repository |
| 53 | Stored data | dropped | the four reports found are on GitHub issues |

The defaults that come with the table:

1. **Test first:** the builder's code section says to write the failing test first where the
   project's standard asks for it. Nothing checks it mechanically; the checker judges the tests.
2. **A second model for checking:** no. Builder and checker are both Opus and never share a run.
3. **Results on the issue:** not per run. One summary goes out at landing, in the pull request's
   description. X-Dev's labels and status sheet are dropped.
4. **A board across repositories:** dropped. GitHub issues list the work; the claims list shows who
   holds what.
5. **Token totals:** per run and per session; no totals across sessions in this build.

The clean-up of outside references and the question of other X-Dev installs are tracked on
[X-Dev#126](https://github.com/x-tech-laboratories/X-Dev/issues/126).

## 4. Views

### Roles and rules

A second view beside the Conversation view, served by the extension from the files on disk. The
mock-up is in section 0.

| Section | A row shows | Controls |
| --- | --- | --- |
| Roles | model, tool list, on or off | create, model, tools, on or off |
| Rule sections | a grid of role by project | which role and project a section belongs to |
| Packs | the pack and its repository | open the file |
| Stages | the lanes | stage order |
| Scripts | the script and its one-line purpose | open the file |

- Rule files are shown as they are on the main branch of the config repository (the repository that
  holds the rule files). The view says when the working copy differs.
- A control's change goes through a worktree and the landing script. The view never writes the live
  file silently.
- The list of sections comes from the resolver, not from the plugin reading folders.
- A saved script's one-line purpose comes from the scripts index.
- A file's text is edited in the editor, and goes through a worktree too. The view opens the file
  from a standing edit worktree of the config repository and offers "Land changes", which runs the
  landing script.
- The owner can still edit the live file by hand. The view then shows that the working copy differs
  from main.
- In this build the view is in the VSCodium companion extension only. Antigravity and the terminal
  pane come later.

Today no view edits files on disk (read: `extension/src/view/main.ts`, `extension/src/view.ts`). The
stylesheet command already opens a real file in the editor and watches it (read:
`extension/src/view.ts`).

<details><summary>Why the editor for text</summary>

The editor is already the best tool here for editing a markdown file. The view adds the overview
across files and one-click changes to the structured parts.

</details>

### In the Conversation view

- Each run is one line under its task: role, stage, model, tokens, verdict. Opening it shows the
  report.
- A claims list shows the claims of all sessions.
- The heavy-job lock shows its holder.
- Token totals per model are shown for the session.
- Each background job is a row under its task, with the last lines of its output (section 6).

```text
CONVERSATION
──────────────────────────────────────
▾ T.1 Fix the export button   [short]
    user/app-a  #12
  ▸ builder · build · Opus · 41k
  ▸ checker · check · Opus · 18k
      findings: 2
  ▸ builder · build · Opus · 9k
  ▸ checker · check · Opus · 7k · pass
  ⚙ npm test · running · 3m
      pid 4211 · heavy lock
      > 112 passing
      > running export.test.ts
  ▫ N.1.1 Report: build      saved: no
  ▫ N.1.2 Cause of the bug
      saved: docs/export.md
  ◇ D.1.3 Keep the old file name?
      A: yes   B: no
──────────────────────────────────────
CLAIMS
  user/app-a #12   this session
  user/app-b #4    another session
HEAVY JOB
  check, held by another session
TOKENS    Opus 75k   Sonnet 12k
```

The names and numbers are sample data.

## 5. Notes and decisions as line items

There is one tree. An item has a kind: task, decision or note. A background job is a fourth kind
(section 6).

- A note or a decision sits under the task it belongs to.
- One that applies to the whole session sits under the session's top task.
- A decision record is of kind decision. An answered decision item stays in place as the record;
  there is no separate note of kind decision.
- A note has no status. It has a **saved mark**: where it was saved outside the session, as a docs
  path or an issue link.
- Ids follow place, as task ids do, with `N` for a note.
- The separate Notes and Decisions cards go. A filter shows only notes, or only open decisions.

Before:

```text
TASKS
  T.1 Add export
    T.1.1 Build it
    D.1.2 CSV or JSON?
  T.2 Fix the menu
DECISIONS
  D.1.2 CSV or JSON?
NOTES
  N.1 Export code lives in core/
  N.2 (decision) JSON, one file
  N.3 The menu reads a stale value
```

After:

```text
TASKS
  T.1 Add export
    T.1.1 Build it
      N.1.1.1 Export code lives in core/
    D.1.2 CSV or JSON?  answer: JSON
  T.2 Fix the menu
    N.2.1 The menu reads a stale value
```

### What the change touches

Paths are under `plugin/` unless they start with another folder (read).

| Area | Files |
| --- | --- |
| Shape of the state | `core/types.ts`: `ItemKind`, `Note`, `Tasks.notes`, `noteCount`, `NoteOp`, `RemoveOp` |
| Ids, ops and tree | `core/tree.ts`: `renumber`, `PATH_ID`, `NOTE_ID`, `MENTION`, `apply`, `tree_of`, `rolled`, `count`, `finished_branches`, `closed_at`, `working_item`, `outline`, `pane_text`, `note_lines` |
| The `tasks` tool | `core/rules.ts` (schema and description), `core/guide.ts` (`shown_notes`), `hooks/register.tsx` (`tool.run`) |
| Other users of notes | `core/handoff.ts`, `core/issues.ts`, `core/act.ts`, `core/protocol.ts` |
| Plugin pane | `hooks/register.tsx` (notes and decisions cards, `notes_in_order`) |
| Extension view | `extension/src/view/main.ts` (`note_rows`, `notes_card`, `decisions_card`, `row`, `tree`), `view.css` |
| Antigravity | `antigravity/server/pane.ts`, `schema.ts` |
| Texts given to the model | `subagent_brief`, the restored and compacted pane messages, the Finalize rules |
| Tests and docs | `tests/vscode-llm-manager.test.tsx`, `docs/reference.md` |

### Migration

A change of shape keeps loading what earlier versions saved ([development](development.md)). That
covers saved panes with a `notes` list and handoffs not yet claimed.

- A note records no task. A migrated note goes under the task whose id it mentions when exactly one
  is mentioned, otherwise under the session's top task.
- A saved pane's note of kind decision loads as an answered decision item: status done, with its text
  as the answer. It is placed by the same rule.
- The code to extend: `restore` and `migrate_ids` in `hooks/register.tsx`, `migrate_saved` in
  `core/act.ts`, `import_old_store` in `hooks/register.tsx`.

### Fixed with it

- Issue [#19](https://github.com/BeatLink/vscode-llm-manager/issues/19): mentions of nested note ids
  are not recognised.
- The pane adds no task rows by itself: none for commits or worktrees, and no cleanup tasks per
  worktree and branch (0.61.0 adds these). A background job's row is the one row it adds (section 6). Worktrees and branches are shown in the claims list. The landing
  script cleans up what it lands. The close-out check lists any worktree or branch of the session
  that was not landed or removed.
- The pane stops telling agents to record every step. An agent's run produces one run line and one
  note under its task, and no task rows.

## 6. Agent output, close-out and notifications

At an agent's report, the hook files the report as a note under the task and hands the coordinator
the conclusion. The agent does not need the pane tool (reading and rewriting a report: tested live).

Notes and tasks have two row actions.

- **Save to docs:** starts a builder's docs task with the note as input. The note gets its saved mark
  when that work has landed.
- **Open as issue:** the plugin calls `gh`, with no model. It extends the `file` op, which files only
  unfinished tasks and has no row button (read: `plugin/core/issues.ts`).

### The close-out check

It runs when the coordinator sets a top task done, and when the owner asks to clear a section. It
lists every note without a saved mark and every open task in the section. Each has the two actions
and a "not needed" choice. It also lists any worktree or branch of the session that was not landed
or removed.

It does not run at session end. The engine gives all `session.end` hooks together about 1.5 seconds,
and the event cannot be refused (declared).

### Notifications

One outgoing notification reaches the owner outside the editor. In the owner's words: "a waiting
decision or a finished run reaches me outside the editor". It has few triggers:

1. A decision item starts waiting on the owner.
2. A run finishes or fails.
3. A landing finishes, or fails with `LAND-FAILED <name>`.
4. A background job stalls.

Each trigger can be switched off in the plugin's settings. Proposed by the design, for the owner to
confirm: switch off "a run passed and the next stage follows", so only runs that need the owner
notify.

One function in the plugin sends it. It is called where the plugin already sees these events: the
pane tool (a decision added or set waiting), the agent-report hook and the landing result. Each
notification is one line: what, which task, which session.

None is sent while the owner is active in that session. The exact rule is **open** and is the
build's to settle.

**Channels in this build** (proposed by the design, for the owner to confirm):

- A desktop notification through the system's notification service.
- A push to the phone through ntfy, when a topic address is set in the plugin's settings. The address
  is the owner's configuration. It is never written into the repository or shown in the pane.

X-Dev sends desktop and phone notifications of its own (read: `src/shared/runs/notices.ts`,
`src/server/run_notices.ts` in X-Dev). Its desktop code is reused if it lifts out cleanly. ntfy,
mail and webhook were only a request there
([X-Dev#16](https://github.com/x-tech-laboratories/X-Dev/issues/16), still open), so the ntfy call is
written new: one HTTP request. Mail and webhook come later.

Which desktop notification command or API the plugin can use, and whether Claude Code's own
notification setting already covers trigger 1, is **unverified**.

### Save to the pane before compaction

Compaction replaces the conversation with a summary. What matters is in the pane before that
happens. The **save prompt** is one fixed text in the plugin, tested. It asks the session to:

- bring every task's status up to date;
- write a note for each finding, decision or instruction from the owner that is not in the pane;
- list every open loop as a task or a decision;
- then stop.

What the engine allows:

- The compaction hook sees who started it (manual, auto or plugin) and its instructions. It can skip
  it or rewrite the instructions. It cannot make it wait (declared; the plugin's own hook could not
  be tested on this machine).
- A `PreCompact` command hook in settings can add instructions and block a compaction (tested live).
- The plugin can read context use and the automatic threshold (`$.session.usage`), submit a prompt,
  and run `/compact` between turns with `$.command.run`. Each was tested live on its own, not as one
  flow.

Every compaction is given instructions that the pane is the record. There are three cases.

| Case | What the plugin does |
| --- | --- |
| **Seen coming.** At the end of a turn, context use is past a margin below the automatic threshold | Submits the save prompt as the next turn, then runs the compaction itself. The margin is a setting; it starts at 90 percent of the threshold |
| **Automatic, and it fires anyway**, because one long turn crossed the threshold | Does not delay it. Rewrites its instructions: the pane is the record, and findings, decisions and the owner's instructions not yet in the pane are kept word for word. The first turn after it is the save prompt, working from that summary |
| **The owner types `/compact`** | Cancels it, runs the save turn, then compacts. A one-line notice says so and how to skip the save turn, for example by typing `/compact` again while the save turn runs. Where the cancel is not possible, it compacts at once with the added instructions and saves right after |

- The save turn is skipped when there has been no tool call or owner message since the last save.
- The plugin marks the compactions it runs itself, so it does not cancel them. To a hook they look
  like a typed `/compact` (tested live).
- After a compaction the pane is handed back, as it is today (read: `plugin/hooks/register.tsx`).

The pane's Compact button uses `$.session.compact`, which is rejected in a headless session (tested
live). The editor runs sessions the same way, so the button may not work there (**unverified**). It
is checked in build issue 16 and filed as its own issue if confirmed.

### Background jobs

A background job is a command that keeps running while the session goes on. It is its own kind of
line item under the task that started it. It is not a task and has no status to manage.

Today a job's row holds a title, a status, a note and the engine's task id (read:
`plugin/hooks/register.tsx`). The plugin is handed the path of the output file, which the
declarations mark as internal, and the task id. It is handed no process id, no output or stall event
and no list call (declared).

Two defects, both tested live, are fixed here:

- A background command started by an agent never closes its row.
- A command stopped with the engine's `TaskStop` tool does not close its row either. The plugin will
  close it from the `TaskStop` call, which its hook sees (tested live).

A row shows the command, process id, start time, last output time and state: running, stalled, exited
with a code, or stopped.

Jobs come from two sources, and both get a row:

| Source | What the row has |
| --- | --- |
| The saved job script: start with a log and a recorded process id, wait by process id with a time limit, stop by process id only | Process id and log path, from a record the script writes |
| Claude Code's own background option | The engine's task id and output path; no process id |

The script's record holds the process id, log path, command, start time and, if given, the pane task
id. Its location and format are **open** until they are posted on issue #18. The role rules steer
agents to the job script.

- **State** comes from the process (alive or not, exit code) and the log's last write time, not from
  notification text. For a command with no process id, how the plugin learns that an agent's command
  ended, and with which code, is **unverified**.
- **Live output:** the companion extension reads the end of the log file and shows the last lines in
  the row. Opening the row opens the full log. The log is kept after the job ends; its folder and how
  long are settings.
- Output never goes into the plugin's store or the model's context unless the session asks for it.
  The store holds only the row's few fields.
- **Stalled:** alive with no output for a set time. The default is 10 minutes, and a job can set its
  own. The row is flagged and the owner is notified. A command that is quiet, or sends its output
  elsewhere, looks stalled.
- **Polls are never rows.** A wait or an output check updates the job's row ("last checked") and adds
  nothing.
- The hook refuses waiting on or stopping a job by process name (`pkill`, `killall`, `pgrep -f`,
  `ps | grep`, `kill $(pgrep ...)`) and names the job script's stop by process id. Refusing
  `pgrep -f` was tested live. It is a guard, not a wall.
- A heavy job counts toward the heavy-job lock. The job script takes the lock, and the row shows that
  it holds it.

<details><summary>Why no matching by name</summary>

A wait loop that looks for a job by name matches its own command line and never ends. The session
then sits without progress.

</details>

## 7. Between sessions

Sessions share claims and a lock, not conversation.

### Claims

- A claim covers one piece of work: the repository and the issue, with its branch and worktree. Work
  with no issue claims the repository and the branch name.
- It is taken when a task becomes active.
- A second session that reaches for it is refused: activating a task on a claimed issue, starting an
  agent in a claimed worktree, or writing there. The refusal names the holding session and its task,
  and the coordinator tells the owner.
- The main checkout is never claimed. No role writes there; the hook refuses it.
- A claim is released when its holder's process is gone (at the next check), when its task is set
  done or dropped, or when the landing script reports `LANDED` for its branch.
- A live claim is moved only by the owner, from the pane.
- The pane lists the claims of all sessions, with their worktrees and branches.
- A handoff moves the claim with the task in one step: never both sessions, never neither.

How it is built:

- Claims live in the plugin's shared store, written with a version check (declared; a handoff already
  claims its token this way, read: `plugin/hooks/register.tsx`).
- Liveness comes from Claude Code's session files, `~/.claude/sessions/<pid>.json`. Files of dead
  processes are often left behind, so the process is checked. The format is internal, not a declared
  interface (read).
- A task's issue is a field on the task, beside its repository. The `import` and `file` ops fill it.
  It cannot be derived reliably from commands (read: `plugin/core/git.ts`).
- A handoff today marks the handed tasks dropped in the sender (read: `plugin/core/handoff.ts`). The
  claim moves in that same step, so the drop does not release it.
- Between the handoff and the receiver's first prompt, the handoff record holds the claim. The claim
  is released if the handoff is never claimed (swept after 7 days) or the owner cancels it.

<details><summary>Why per piece of work</summary>

It matches how work is divided: one issue, one branch, one worktree. It refuses only real collisions,
and a crashed session cannot leave it stuck.

</details>

### The heavy-job lock

A heavy job is a build, a test run, an emulator or a model. One runs at a time on the machine. This
lock is separate from claims.

- One `flock` file under the runtime directory.
- The saved scripts that run heavy work take it: check, the off-screen UI run, builds.
- While it is held, the hook refuses a heavy command run outside those scripts and names the holder.
- The kernel releases it when the holder dies.

The exact shape of the lock is **unverified**: how the holder is named, and whether a long-lived
helper process of a build keeps the lock. A job started outside a session is not seen.

Which commands count as heavy is a short pattern list in the same data file as the stage order. It
starts from universal rule 8: a build, a test run, an emulator, a model. The saved scripts take the
lock themselves.

### Handoff

A handoff gains two things.

- **A repository**, so the receiving session gets the right pack and the claim. The editor offers no
  way to open a tab in another folder (read: the Claude Code extension 2.1.357).
- **A return.** When the receiver's work is merged or blocked, its close-out writes one report to a
  stored record. The sender's plugin reads it into its pane as a note. The record survives the sender
  being closed.

Today the only return path is a sentence that asks the receiver to send a message (read:
`plugin/core/handoff.ts`).

### Messages from other sessions

- A message from another session carries no owner authority. It cannot answer a decision item. The
  exception is a session where the owner says so.
- The engine labels such a message as from a peer (declared). The plugin ignores the label today
  (read: `plugin/hooks/register.tsx`). It will read it and mark the message in context.
- The mark is advice to the model. The plugin itself never acts on a message whose origin is a peer
  session or cannot be classified, for example by claiming a handoff or closing a watch. Prompts from
  the owner and the engine's own task notifications work as today (the origin is declared).

## 8. Prerequisites and related issues

- **[#20](https://github.com/BeatLink/vscode-llm-manager/issues/20) comes before any build.** The
  shared store file was 4,669,815 bytes on 2026-12-27, against a limit of 4 MiB (the limit:
  declared). Which byte count the engine applies is **unverified**.
  Every headless `claude -p` run loads the plugin and saves a pane, and the store keeps only the
  newest 200, so test runs evict real saved panes (tested live: the research runs evicted 16). The
  fix must never let an empty pane push out one with content. Until #20 is fixed no `claude -p`
  probes are run, so the mechanics that need one are in the Open checks table.
- The store gains run records, claims and saved marks. Its size budget is part of the design: run
  records are small, and a report is stored once, as its note.
- [#19](https://github.com/BeatLink/vscode-llm-manager/issues/19) is fixed with the line items.
- [#9](https://github.com/BeatLink/vscode-llm-manager/issues/9) proposes project notes kept in the
  repository. Section 6 covers it. Proposed: close #9 as superseded when build issue 8 lands.
- The installed plugin is 0.59.0 while `main` is 0.61.0. The `file` and `import` ops are not in
  running sessions.
- CI does not run the plugin's test suite (read: `.github/workflows/check.yml`). Each build issue
  runs it by hand.

### Open checks

The build checks these first. All are **unverified**.

| Check | Build issue |
| --- | --- |
| Which byte count the store limit applies | 1 |
| Guards behave in the editor and a terminal as they do under `claude -p` | 2 |
| A guard that overruns its time budget; a plugin seated above passing over a guard (seen once, cause unknown) | 2 |
| The path check for "inside the worktree" and "inside a scratch folder" | 2 |
| Reading a start's model before it runs, to refuse Fable | 2 |
| The `agent` setting in a live editor session | 3 |
| `AskUserQuestion` is there when the main session is the coordinator agent | 3 |
| Setting an agent's folder from `agent.spawn` | 4 |
| How the delivered mark reaches the `SubagentStart` hook, and which hook runs first | 4 |
| The folder `SubagentStart` gets for an agent in its own worktree | 4 |
| Token use per run from `$.agent.list()` | 5 |
| Returning a malformed report to the agent | 5 |
| Whether closing a Claude Code tab ends the session at once, and what a killed process leaves | 9 |
| The exact shape of the heavy-job lock | 10 |
| The desktop notification command or API, and what Claude Code's own setting covers | 15 |
| The plugin's compaction hook skipping a compaction and rewriting its instructions | 16 |
| The save turn and the compaction run as one flow | 16 |
| Submitting a prompt from inside the compaction hook (waiting for it there may hang) | 16 |
| All of the compaction behaviour in the editor | 16 |
| Whether the pane's Compact button works in the editor | 16 |
| What a skipped compaction does at "prompt too long" | 16 |
| How a compaction prepared ahead of time (`precompute`) behaves, and what the `idleCompaction` setting does | 16 |
| How the plugin learns that an agent's background command ended, and its exit code | 17 |
| What the notification says when the engine stops a job at its time limit | 17 |
| Refusing `pkill`, `killall`, `ps \| grep` and `kill $(pgrep ...)` (only `pgrep -f` was run) | 17 |

## 9. Proposed changes outside this repository

This work does not make these changes. They belong to the config repository. A change to a standard
needs the owner's agreement.

- Role files for the four roles. `builder.md` and `checker.md` do not exist yet.
- A `model:` line in each role file.
- `Agent(researcher, builder, checker, <landing runner>)` in the coordinator's `tools:` line, while
  landing still needs a runner. The runner leaves the list when the session manager starts the
  script itself.
- `"agent": "coordinator"` in settings. In user settings it would apply to every session, `claude -p`
  runs and handed-off sessions included (tested live in project settings, **unverified** in user
  settings). A session that must do the work itself needs an override.
- The resolver's command form, and a repository key in `packs/index.json`.
- The resolver's fallback: match on the git repository, and stand down on the plugin's mark.
- Retiring the `SessionStart` part of the script once the main session runs as the coordinator.
- The landing script: a failure after the merge says that it merged and what is left. It cleans up
  the worktree and branch it lands.
- The saved scripts (start work, check, off-screen UI run, the job script and its record), their
  index, and taking the heavy-job lock in them.
- Role rules that steer agents to the job script.

## 10. Build issues to open after approval

In order. Each is small enough for one builder run and one checker run. "The plugin suite" is
`claude plugin test plugin` with `claude plugin validate plugin`. "The extension checks" are
`npm test` and `npm run typecheck` in `extension/`.

1. **fix: the shared store file is near its size limit** (existing
   [#20](https://github.com/BeatLink/vscode-llm-manager/issues/20), not opened again)
   - Scope: keep the store under 4 MiB; prune by size; never let an empty pane push out one with
     content; write the index with a version check.
   - Depends on: nothing.
   - Checked by: a plugin suite test that saves near the limit and succeeds.
2. **feat: one role table, and the hook refuses what a role may not touch**
   - Scope: the table in code; `tool.call` and `agent.spawn` guards for paths, main checkouts, push,
     pull-request and merge commands, agent types and Fable starts; each with a refusing `.catch`;
     replaces
     `READ_ONLY_AGENTS`.
   - Depends on: 1.
   - Checked by: plugin suite tests per role, a test that a throwing guard refuses, and no guard
     listed without `.catch`.
3. **feat: the main session runs as the coordinator agent**
   - Scope: check the `agent` setting in a live editor session; if it fails, hide the main session's
     edit and shell tools with `tool.offer`.
   - Depends on: 2, and the coordinator role file.
   - Checked by: a plugin suite test for the fallback, and a recorded live check in the editor.
4. **feat: a task carries its repository, and its agents get that repository's rules**
   - Scope: the repository field; the resolver call at agent start; the agent's folder; the delivered
     mark; the coordinator's pack; the task id on the first line of an agent's prompt.
   - Depends on: 2, and the resolver's command form.
   - Checked by: plugin suite tests with a stand-in resolver, and a live check that the fallback
     stands down.
5. **feat: each agent run is recorded, its report checked and filed as a note**
   - Scope: run record with role, stage, model and tokens; the report shape check; the report filed
     under its task; no rows added by the pane, cleanup tasks included; the new subagent brief.
   - Depends on: 1, 4.
   - Checked by: plugin suite tests for a good report, a malformed one, and no new rows.
6. **feat: stage order as data, with lanes, send-back and owner override**
   - Scope: the stage file; full and short lanes; refusal of an out-of-order start; a failed check
     returns to build; override with a recorded reason.
   - Depends on: 5.
   - Checked by: plugin suite tests for each refusal, the send-back and the override.
7. **feat: notes and decisions are line items in the task tree** (fixes
   [#19](https://github.com/BeatLink/vscode-llm-manager/issues/19))
   - Scope: one tree with three kinds; both views; the filter; migration of saved panes and
     handoffs; nested note ids in mentions.
   - Depends on: 1.
   - Checked by: plugin suite tests that load old state, the extension checks, and the Antigravity
     tests (`npm test` in `antigravity/`).
8. **feat: Save to docs, Open as issue and the close-out check**
   - Scope: the two row actions; the saved mark; the check when a top task is done or a section is
     cleared, with unlanded worktrees and branches. Closes #9 as superseded, once confirmed.
   - Depends on: 5, 7.
   - Checked by: plugin suite tests with a stand-in `gh`, and the extension checks.
9. **feat: claims between sessions, and no writes in a main checkout**
   - Scope: claim records; taking, refusing and releasing; moving by the owner; the claims list with worktrees
     and branches.
   - Depends on: 1, 2, 4.
   - Checked by: plugin suite tests with two sessions on one store, a dead holder included.
10. **feat: one heavy-job lock for the machine**
    - Scope: the lock file; the refusal outside the saved scripts; the holder in the pane.
    - Depends on: 2, and the saved scripts that take the lock.
    - Checked by: plugin suite tests, and a live check with two holders.
11. **feat: a handoff carries the repository, moves the claim and returns a report**
    - Scope: the repository field; the one-step claim move; the return record read into the sender's
      pane.
    - Depends on: 4, 9.
    - Checked by: plugin suite tests on the existing handoff cases, with the sender closed.
12. **feat: messages from other sessions are marked as carrying no authority**
    - Scope: read the peer label; mark the message; it cannot answer a decision item; the plugin
      never acts on a peer's or an unclassified message.
    - Depends on: nothing.
    - Checked by: plugin suite tests for a peer message, the person's own and a task notification.
13. **feat: the "Roles and rules" view**
    - Scope: the second view in the VSCodium extension; its five sections; the main-branch
      comparison; changes through a worktree; "Land changes".
    - Depends on: 4, 6, and the landing script.
    - Checked by: the extension checks, with new tests for reading and rewriting file headers.
14. **feat: the session manager starts the landing script**
    - Scope: start it when the check passed and the landing conditions hold; show
      `LAND-FAILED <name>`; release the claim on `LANDED`.
    - Depends on: 6, 9, and the landing script.
    - Checked by: plugin suite tests with a stand-in script.
15. **feat: notify the owner outside the editor (desktop, ntfy)**
    - Scope: one send function; the triggers of section 6, each switchable; the ntfy address
      setting; silence while the owner is active. The landing trigger works once 14 is in.
    - Depends on: 5, 6.
    - Checked by: plugin suite tests with stand-in senders for each trigger and each silence, and one
      live send per channel.
16. **feat: save to the pane before compaction**
    - Scope: the save prompt; the margin setting; the three cases of section 6; the compaction
      instructions; the notice; skipping an unchanged save; checking the Compact button.
    - Depends on: nothing else.
    - Checked by: plugin suite tests for each case, and a recorded live check in the editor.
17. **feat: background jobs are rows with live output**
    - Scope: the job row and its states; both sources; live output in the extension; the stall flag
      and its notification; polls as no rows; the refusal of matching by name; closing an agent's and
      a stopped job's row.
    - Depends on: 7, 10, 15, and the job script with its record format.
    - Checked by: plugin suite tests for each state and refusal, and the extension checks with tests
      for reading a log's end.

Later, not part of this build:

- **design: an OS sandbox around agents' shells.** Test its effect on builds and tests, and whether
  it can be set per agent.
- **design: a workflow lane for the stage order.** Only if the report hook comes to fire for a
  workflow's agents.
