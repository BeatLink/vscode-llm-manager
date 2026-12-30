# Agent architecture: design

To approve this page, read the Summary, section 0 and sections 8 to 10. The rest is the detail behind
them. The page proposes how the plugin runs a coordinator and its agents. Build issues are opened
after approval. The brief is
[issue #18](https://github.com/BeatLink/vscode-llm-manager/issues/18).

## Summary

- Four roles and a landing runner: coordinator, researcher, builder, checker. A landing script
  updates the open pull request or lands finished work; the runner makes no judgement.
- Enforcement is switched on in the plugin's settings. It is off by default. The pane's own rules,
  such as who settles a decision, hold either way, and so does the refusal to wait on or stop a job
  by process name.
- An agent's tools come from its agent file. The plugin refuses the main session's edit and shell
  calls, and limits what any tool may touch.
- Each task carries its repository. The agent gets that repository's rules when it starts.
- Stages run in order: research, build, check, land. Three shorter lanes leave stages out. Agent
  work that changes something is always checked.
- Notes and decisions become line items in the task tree. Each agent run is one note under its task.
- A second view, "Roles and rules", manages roles, rule sections, packs, stages and scripts.
- Agent reports are filed as notes. A close-out check lists what is not yet saved.
- The session saves to the pane before compaction, or right after where the plugin cannot start one.
  Background jobs are rows with live output.
- Sessions claim the work they own. One lock keeps heavy jobs to one at a time.
- X-Dev is retired. Its notifications are kept, in a small form.
- The store size fault ([#20](https://github.com/BeatLink/vscode-llm-manager/issues/20)) is fixed first.

### Amendments (2026-12-30 post-mortem redesign)

After a forensic audit of three X-Tech-Laboratories sessions that burned 660M raw tokens (133.7M Opus-input-equivalent), the owner settled four architectural amendments that supersede conflicting details below:

- **Strictly one-shot disposable subagents:** Once a subagent reports (`SubagentHandback` / `agent.report`), the plugin marks its `agentId` sealed and `tool.call` hard-refuses `SendMessage` targeting it. Every stage and every fix round spawns a fresh `Agent` (~12–18k cold start), eliminating 5-minute subagent cache-TTL expirations and preventing `SendMessage` from bypassing `agent.spawn` hooks.
- **Digression Firewall:** An active atomic task's branch is frozen strictly to its planned acceptance criteria (adjacent fixes inline only when they directly block that task's build or tests). Out-of-scope discoveries go in an `Out-of-scope discoveries` report section and are parked immediately as GitHub issues, sibling handoffs, or queued `late` pane tasks.
- **0-token `check.py` gate, 4 lanes, and 2-round cap:** Deterministic `~/.claude/scripts/check.py` (with `ui-shot.py` 2x2 composite contact sheets) acquires the machine-wide `flock` *between* builder and checker — never inside a live subagent turn — and gates `typecheck`, tests/coverage, lint, expected-files scope, and secret hygiene before `checker` spawns. Lanes are `research` (Sonnet; Opus only with stated judgement reason), `micro` (docs or `<=30` LOC localized low-risk fix: Sonnet builder & checker), `standard` (Opus builder & thin-context Opus checker), and `full`. Maximum **2 build↔check rounds** per atomic task before escalating a `decision` item to the owner.
- **Working-Set `pane_text()` projection & Task-Boundary `/compact`:** The VS Code UI keeps full history until a section settles, but `pane_text()` returned to the model collapses `[done]`/`[dropped]` subtrees to 1-line summaries and `compacted_pane_message()` projects titles-only (never `bodies = 'all'`). Task-Boundary compaction triggers automatically via `/compact` (`$.command.run`, replacing broken `$.session.compact()`) when any **Level-2 atomic task** closes with coordinator context `> 60k`, backed by a `180k` `autoCompactWindow` ceiling (`PreCompact` save at `150k`, `idleCompaction: false`).
- **Cumulative + OIE token accounting & circuit breakers:** Track cumulative raw tokens and Opus-input-equivalent (OIE) weight per run/session instead of `latest input + all output`; enforce per-subagent soft/hard turn and token budgets and per-session quota delta alerts.

### Words used here

- **Coordinator:** the main session. It talks to the owner and hands work to agents.
- **Agent:** a subagent the coordinator starts. Its **agent file** sets its prompt, tools and model.
- **Hook:** plugin code that Claude Code calls at an event. It can allow, change or refuse.
- **Pack:** the rule files of one project. A **rule section** covers one kind of work, such as tests.
- **Resolver:** the script that turns a role, a repository and section names into rule text.
- **Stage:** one step of a task. A **lane** is the list of stages a task goes through.
- **Run:** one agent doing one stage of one task. It has one note, created when the agent starts.
- **Claim:** a record that a session owns a piece of work.
- **Worktree:** a second working folder of a git repository, on its own branch.
- **Shared checkout:** a working folder that other sessions share, such as a repository's first
  working folder (its **main checkout**).
- **ntfy:** a service that pushes a message to a phone when a program sends it to a named topic.
- **flock:** a file lock that the system releases when the process holding it ends.
- **Runtime directory:** the per-user folder for sockets and locks, cleared at logout or restart.
- **Seated:** where managed settings place a plugin in the order in which plugins' hooks run.
- **Version check:** a write that succeeds only if the stored record has not changed since it was
  read.

### How to read the status marks

Statements about how Claude Code or the plugin behaves carry one of these:

- **tested live:** tested live on Claude Code 2.1.358 (`claude -p`).
- **declared:** read from the plugin API declarations, not run.
- **read:** read from the source or files at the named path, not run.
- **unverified:** not checked.

The live tests of plugin hooks used a scratch plugin loaded with `--plugin-dir`, not this plugin.
The `PreToolUse` and `PreCompact` command hook tests used settings-file hooks.

Plugin paths are in this repository, at version 0.61.0.

## 0. Answers to confirm

### The management view

A second view, "Roles and rules", sits beside the Conversation view. It is served from the files on
disk. Small controls change the structured parts, such as a role's model. The text of a file opens in
the editor. Section 4 gives the rules for the view.

The form of this view is the owner's taste call, because it is the tool they use every day. The
authorised session answered it; approving this page approves it as the mock-up below shows it.

```text
ROLES AND RULES
─────────────────────────────────────
▾ Roles
  coordinator   Opus    no edit  [on]
  researcher    Sonnet  7 tools  [on]
  builder       Opus    …        [on]
  checker       Opus    …        [on]
  lander        Haiku   …        [on]
▾ Rule sections   rules in
  code             every project, app-a
  docs             every project
  tests            every project, app-a
  ui               every project, app-a
  review           every project
▾ Packs
  app-a    user/app-a
     adds: code, tests, ui
  app-b    user/app-b
     differs from main   [open]
▾ Stages
  full    research › build › check › land
  short   build › check › land
  research only   research
  check only      check
▾ Scripts
  check      Tests, types and lint;
             prints only failures
```

The names and counts are sample data.

### Decisions

"Authorised session" means the session the owner authorised on 2026-12-27 to answer for them.

| Decision | What was chosen | Who answered |
| --- | --- | --- |
| Role limits | Split: tool lists in the agent files, conditional limits in the plugin's hook. Amended for the main session by the row on enforcement | Owner, directly |
| Push guard | The hook refuses push, pull-request and merge commands from every role; only the landing script does them; an OS sandbox is a later investigation | Owner, directly |
| Stage order | The session manager keeps its own stage order and does not reuse X-Dev's | Owner, directly |
| X-Dev retirement | X-Dev is retired into the session manager and the rule set | Relayed through the authorised session |
| Stage runner | The coordinator starts each stage's agent; the session manager checks the order and records each run | Authorised session |
| Rule delivery | The task carries the repository; the agent-start hook adds the rules; the start script is the fallback | Authorised session |
| View form | A second view, with the real file opened in the editor | Authorised session |
| Claims | One claim per piece of work; the second session is refused | Authorised session |
| X-Dev keep-or-ditch | The table in the appendix, accepted as marked with one change: notifications are kept | Owner, through the authorised session |
| A typed `/compact` | Save to the pane first, then compact; the notice says how to skip the save turn | Authorised session |
| Background jobs | The job script's jobs and Claude Code's own background commands both get a row | Authorised session |
| Enforcement and the way out | Opt-in, off by default, with an owner-only unlock per session. The plugin refuses the main session's edit and shell calls, and the `agent` setting is not used for tools. A guard that fails three times in a row on its own error is switched off for that session. This amends the "split" answer for the main session | Authorised session |
| Rule file changes | They land through the landing script's local mode for a repository with no remote | Authorised session |

**Proposed by the design, or answered on the owner's behalf; to confirm** with this page:

- The main session's limit is enforced by refusing the call, not by hiding the tool. The enforcement
  answer said "hides"; the intent is the same, and a lock or unlock takes effect on the next call.
  The cost: the tools stay listed, so the model may try them and be refused (section 1).
- What the enforcement setting covers: it switches the refusals of tool calls and agent starts,
  except waiting on or stopping a job by process name. The pane's own rules hold either way, and the
  unlock lifts only the main session's edit and shell refusal (section 1).
- A guard that fails three times in a row on its own error is switched off for that session, with a
  notification. The authorised session answered this (section 1).
- Accepting a peer session's answers for a whole session (section 7). **Recommended: drop it from
  the design.** The owner's instruction in the design session was a one-off they typed, and the
  requirement on coordination between sessions says a message from another session approves nothing.
- A start with no task id is refused, and a report without the shape is returned once, then filed as
  malformed (sections 2 and 3).
- Every builder may write paths that git ignores and paths outside any repository, host work or
  not, and lists the outside paths it wrote in its report (section 1).
- The two extra lanes, research only and check only (section 3).
- The owner's hand edits to rule files do not pass the check stage (sections 3 and 4).
- Landing goes ahead with no question, which is the owner's ruling, unless a task is marked
  disruptive and nothing stands behind the change. The mark is the design's. The known cost: if the
  coordinator forgets it, a disruptive change lands (section 3).
- The new view is for VSCodium only at first (section 4).
- A rule file's text is edited in a worktree and landed from the view (section 4).
- Dropping the cleanup tasks that 0.61.0 adds for each worktree and branch (section 5).
- The notification channels in this build: a desktop notification, and a phone push through ntfy
  (section 6).
- No notification is sent while the owner is active in that session (section 6).
- A phone push carries the task's id and the kind of event, and the title only when the owner
  switches that on (section 6).
- Switching off the notification for "a run passed and the next stage follows", so that only runs
  that need the owner notify (section 6).
- The session saves to the pane when context use passes 90 percent of the compaction threshold, and
  skips the save when nothing changed (section 6).
- A job is flagged stalled after 10 minutes without output, and an agent's job row closes after its
  run ends and a minute of silence (section 6).
- Claude Code's own output files are copied into a log folder (section 6).
- A heavy command outside the saved scripts is refused even when the lock is free (section 7).
- A handoff nobody claims is swept after 7 days (section 7).
- Closing issue #9 as superseded when build issue 11 lands (section 8).

The brief also carries the owner's rulings used here: landing without asking when the conditions
hold, finished and checked work not waiting for the owner while they develop and deploy rapidly,
mechanical work without pauses, four roles and a model per role. Approving this page confirms them
as written.

## 1. Roles and enforcement

There are four roles and a landing runner: coordinator, researcher, builder and checker; the runner
makes no judgement. It runs the landing script. Until the session manager can start the script, the
runner is the `lander` agent, on Haiku.

### Turning enforcement on

- Enforcement is opt-in in the plugin's settings and **off by default**. It is one setting for the machine, and an open session
  follows it from its next call. How it is built is in [How it works](architecture.md#enforcement).
- **The setting switches** the hook's refusals of tool calls and agent starts: the main session's
  edit and shell calls; the write rules per role; push, pull-request and merge commands; starts of
  other agent types, and of a role switched off; a start on Fable; a start without a task id; a
  start out of stage order; starting an agent in a worktree claimed by another session, and writing
  there; and heavy commands outside the saved scripts.
- **Always on,** whatever the setting: waiting on or stopping a job by process name is refused
  (section 6). The pane's own rules, which are not role limits, hold too:
  - only a click in the pane or the owner's own prompt settles a decision item;
  - the plugin never acts on a message from a peer session or one it cannot classify;
  - one task is active at a time;
  - a task cannot become active while another live session holds its claim;
  - the rules that keep the tree ordered and shallow (section 5).
- With it on, the plugin applies the role table. It refuses every edit or shell call from the main
  session, with a one-line reason that names the role that does such work.
- A switch in the pane unlocks one session. Only the owner can press it. It lifts only the main
  session's edit and shell refusal, from the next call; every other refusal stays. The session shows
  "unlocked" until it ends. A reload of the plugin and a compaction do not end it; closing the
  conversation, `/clear` and `/resume` do, so a resumed conversation is locked again. Every unlock is
  recorded with its time in the plugin's saved state and shown in the pane. The record unlocks
  nothing.
- A guard that fails on its own error refuses that call and shows a notice naming the guard. After
  three such failures in a row the guard is switched off for that session, with a notification that
  names the guard and what it no longer stops.
- A guard that refuses correctly is never switched off.
- The push refusal and the rule that only the roles may be started are switched on only once the
  landing script, the four role files and the `lander` agent file exist. On this machine they do
  (`ls`); another install may lack them.

<details><summary>Why opt-in</summary>

The plugin is public. A faulty guard or a wrong refusal must not leave a session, or another
install, with no way out.

</details>

### Two kinds of limit

- **Which tools a role has.** For an agent it is the `tools:` line of its agent file. For the main
  session the plugin refuses edit and shell calls; the `agent` setting is not used for this.
- **What a tool may touch** is enforced by the plugin's hook. It reads one role table in code, tested
  with the plugin test kit (`claude plugin test`).

<details><summary>Why split</summary>

A tool list cannot say "only inside the worktree"; a hook can. An agent's list stays in the file
Claude Code reads and the view edits.

</details>

<details><summary>Why the main session is refused and not stripped of tools</summary>

A changed answer about which tools are offered waits for a new thread or a compaction (declared), so
an unlock could come too late. A refusal is decided at each call. The cost: the tools stay listed,
so the model may try them and be refused.

</details>

### Role table

| Role | Model | Tools | What the hook refuses | Test status of the mechanism |
| --- | --- | --- | --- | --- |
| coordinator | Opus; Fable only when the owner selects it | Every tool stays listed; edit and shell calls are refused | Every edit and shell call; starting any agent but the three roles and `lander` | Refusing a call on the main session: tested in the plugin suite, and live under `claude -p`. Refusing an agent start: tested live. In the editor: **unverified** |
| researcher | Sonnet | `Read`, `Grep`, `Glob`, `Bash`, `WebFetch`, `WebSearch`, the pane tool | Writes outside a scratch folder; push, pull-request and merge commands | Refusing a call by agent: tested live. Spotting a write inside a shell command: a guard only |
| builder | Opus; Sonnet for docs-only work | `Read`, `Edit`, `Write`, `Grep`, `Glob`, `Bash`, the pane tool | Tracked-file writes and branch moves in a shared checkout; writes in another worktree; push, pull-request and merge commands | Refusing a call by agent: tested live. Path check against the worktree: **unverified** |
| checker | Opus | `Read`, `Grep`, `Glob`, `Bash`, the pane tool | Writes inside a repository other than the scratch folder, and outside the scratch and screenshot folders; push, pull-request and merge commands | As for the researcher |
| lander (interim) | Haiku | `Read`, `Grep`, `Glob`, `Bash`, the pane tool | Writes outside a scratch folder; push, pull-request and merge commands other than through the landing script | Refusing a command: tested live. Telling the script from a typed command: **unverified** |

- The agents' tool lists and models are the `tools:` and `model:` lines of the files in
  `~/.claude/agents/` (read).
- No agent ever runs on Fable. With enforcement on, the hook refuses such a start (refusing a
  start: tested live; reading a start's model before it runs: **unverified**).
- The coordinator may raise one run from Sonnet to Opus and states why. The reason is recorded on
  the run's note. How the coordinator passes it is left to the build.
- The checker is never the run that built.

### Where a role may write

The hook's write rule is universal rule 5: nobody edits tracked files or moves branches in a shared
checkout. A role's own limit adds to it. The hook decides a write in this order.

1. A write inside the session's scratch folder is allowed for every agent.
2. For a researcher and the lander every other write is refused: their role files have them change
   nothing else.
3. A checker may also write in the screenshot folder that the project's rules name, outside any
   repository. Its other writes are refused, every write inside a repository among them.
4. For a builder, a path that git ignores is allowed. The test runs from the path's own folder:
   `git -C <its folder> check-ignore <path>` (**unverified**). So a file inside another worktree is
   not seen as ignored.
5. Otherwise the target's own git top level decides, never a path prefix. A path outside any
   repository has none and is allowed.
6. A path with a top level is allowed where that is the builder's task worktree. In a shared checkout
   or another worktree the write is refused.

A command that moves a branch in a shared checkout is refused for every agent (spotting one:
**unverified**). Only the landing script brings a main checkout forward. Every builder lists the
paths it wrote outside any repository in the Done part of its report.

The **scratch folder** is the session's scratchpad directory. The plugin reads it from
`$.session.info().scratchpadDir` (read: `plugin/hooks/register.tsx`).

<details><summary>Why the git top level and not the path</summary>

The scratch folder lies inside the config repository's main checkout, and worktrees lie under their
repository's folder. A path prefix would refuse allowed work.

</details>

### How the hook works

- `tool.offer` hides a tool from one agent type, or from the main session only (tested live). The
  main session's limit does not use it.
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
  (read: `claude --help`). With the plugin off, only the agents' `tools:` lines hold.
- The `main` branch of this repository is protected on the server: pull request required, no force
  push, required check (read with `gh api` on 2026-12-27). Other repositories were not checked.
- A real wall needs an OS sandbox around agents' shells. It is a later, separate investigation.
- A `permissions.deny` entry removes a tool from the whole session, agents included (tested live), so
  it cannot limit the main session alone. The plugin refuses the call with `tool.call` (tested live).

<details><summary>Why a guard and not a wall</summary>

The guard stops an agent that drifts from its rules. A sandbox is the only real wall, and its effect
on builds and tests is not tested.

</details>

## 2. Rules and packs

Each pane task carries its repository. The coordinator sets it when it plans the task. The same field
serves packs, worktrees and claims.

At an agent's start:

1. The plugin's agent-start hook calls the resolver.
2. The resolver is `~/.claude/scripts/agent_rules.py`, run as
   `python3 -I ~/.claude/scripts/agent_rules.py <role> <repository path> [<section> ...]`. It prints
   the rule text; `--list` prints the roles and sections (read).
3. The hook appends the text to the agent's prompt as one block (rewriting a prompt: tested live).
   The block's first line is fixed:
   `## Rules for this run (delivered by the session manager)`.
4. Before it starts a builder, the plugin runs the start-work script, which makes the worktree and
   branch, and starts the builder in that folder (the folder field is declared; setting it from the
   hook is **unverified**). The script's interface is **open**. The declarations refuse a folder
   together with worktree isolation (declared). If the folder cannot be set, the worktree path goes on
   the prompt's second line, and the write rule of section 1 still confines the builder.
5. Just before each agent start, the plugin writes the file
   `~/.claude/state/rules-delivered/<session id>`.

The plugin does not look packs up itself. One resolver serves both delivery points.

- Rules are delivered once. A role file has its agent run the resolver itself only when its task does
  not carry the plugin's block (being added by the rule-files work).
- The settings hook on `SubagentStart` is the fallback. It recognises the project from the git
  repository of the agent's folder and prints only the pack's `all.md` (read). With the plugin off,
  an agent gets the rest from the resolver command that its role file tells it to run.
- The fallback stands down when the session's file under `rules-delivered` exists, and deletes the
  file as it does (the deleting is being added by the rule-files work). The mark is used once, so a
  killed session or a switched-off plugin leaves at most one stale mark, and the fallback works from
  the next agent on. Which hook runs first is **unverified**.
- Universal rules and an agent's role file arrive through Claude Code itself (tested live). The
  coordinator's rules arrive through the start script.
- The resolver's output for every role includes the index of saved scripts. The resolver does not
  print one today (read; section 9).
- A throwaway script is promoted to a saved, tested, indexed script on its second use.
- The coordinator's own pack follows the repository of its top task. The plugin adds it as context
  when that repository is set or changes (adding context at a prompt: declared).
- A handoff carries the repository, so the receiving session gets the right pack.
- The coordinator names the task id on the first line of the agent's prompt. The hook refuses a
  start without one (reading the prompt and refusing: tested live). The plugin does not guess the
  task from the deepest active item.
- Roles have no default sections. The coordinator names a run's rule sections on the task, from the
  table in `~/.claude/packs/README.md`. A start with no section named gets the role file and the
  pack's `all.md` only.

The section names are `code`, `docs`, `host`, `issues`, `landing`, `release`, `review`, `tests` and
`ui`; `release` exists only in packs, and `alerts` is to follow (rule-files session's report).
`packs/index.json` keys a pack by `repository`. Rules for one repository of a pack are in
`packs/<pack>/repos/<repository>/<section>.md` (read: `~/.claude/packs/README.md`).

<details><summary>Why from the task</summary>

A run is given only the rule sections its task needs. Only a delivery point that sees the task can do
that. Today the script matches the repository's name first, and the folder only when no name matches
(read: `~/.claude/scripts/agent_rules.py`).

</details>

## 3. Stages

The stage order is data: a small JSON file beside `packs/index.json`, shown and edited in the view.
Its name is left to the build.

| Lane | Stages | Models | For |
| --- | --- | --- | --- |
| research | research | researcher: Sonnet (Opus only with stated judgement reason) | a question; ends in a note |
| micro | start-work.py, build, check.py, check, land | builder: Sonnet; checker: Sonnet | docs, rule/config tweaks, or `<=30` LOC localized low-risk fix |
| standard | start-work.py, build, check.py, check, land | builder: Opus; checker: Opus (thin diff-only context after `check.py`) | normal feature or bugfix |
| full | research, start-work.py, build, check.py, check, land | researcher: Sonnet/Opus; builder: Opus; checker: Opus | cross-cutting design, new module, migration, security/sync |
| check only | check.py, check | checker: Opus | an existing branch or pull request |

Host work uses the `full` or `standard` lane.

- `check.py` (0 tokens, holding the heavy-job `flock`) gates every build before `checker` spawns: if deterministic checks fail, the task bounces straight back to a fresh `builder` without spending a checker run.
- A failed check sends the task back to build as a **brand-new disposable `builder` run** (never `SendMessage`-resuming the previous run). Maximum **2 build↔check fix rounds** per atomic task; if round 2 still fails, the plugin blocks round 3 and creates a `decision` item for the owner.

- Check is never skipped for agent work that changes something. An edit the owner makes by hand,
  also through the view, is the owner's own change and does not pass the check stage.
- The coordinator sets the lane when it plans the task. The task shows its lane.
- The coordinator starts each stage's agent. The hook refuses a start that is out of order (refusing
  a start: tested live).
- The stage order reads a task's state, a run's state included, from the fields of its run notes
  (section 6).
- A failed check sends the task back to build: the same task, a new run.
- The owner can override a refusal with a written reason, recorded on the task. A button on the
  refused task's row has a reason field. Only the pane can give an override, so a model cannot.
- The session manager records the model and token use of each run (model: tested live). The token
  figure from `$.agent.list()` is the latest request's input plus all output (declared), not total
  use. It is labelled as that until a per-run total is confirmed (**unverified**).

<details><summary>Why the coordinator and not a workflow script</summary>

The report hook does not fire for a workflow's agents (tested live), and a workflow has no stopping
point between stages for a question to the owner. A workflow lane is a possible later issue.

</details>

### The landing stage

The end state: when the checker's report passes and the landing conditions hold, the session manager
starts the landing script itself, with no coordinator turn and no model. In the interim the `lander`
agent runs it. The owner's ruling is to land at once while they are plainly developing and deploying
rapidly: finished, checked work does not wait for the owner. Related fixes still join the pull
request already open for that batch.

The landing script has two outcomes for a branch:

- **update the open pull request:** a plain push of the branch of an open pull request, with no force,
  that does not set it to merge (being added by the rule-files work; not live);
- **land:** merge it and clean up.

The landing conditions: nobody's work is overwritten, no force push, and the change is immaterial or
non-disruptive, or, where it could disrupt, a mechanism such as CI stands behind it.

- Landing goes ahead with no question when the checker passed and the landing script's own conditions
  hold: the expected files match, the checks are green, nothing is forced.
- It stops for a decision item only when the coordinator marked the task **disruptive** and no
  mechanism stands behind the change: no required check and no automatic rollback.
- The coordinator sets the mark when it plans the task. It is rare, and the task shows it with a
  one-line reason.
- Until this repository's CI runs the plugin's test suite, a change to the plugin counts as having no
  mechanism behind it.
- The known cost: if the coordinator forgets the mark, a disruptive change lands.
- A force push is refused. A lease that can only refuse is allowed, such as deleting a merged branch
  only if it still points at the verified commit.

The script is `~/.claude/scripts/land.py` (present on this machine: `ls`; what follows is read from
its source, not run). The command is
`python3 -I ~/.claude/scripts/land.py <worktree> <message file> --expect-files <file>`, and its last
line is `LANDED ...` or `LAND-FAILED <name>: <detail>`. A detail that starts with `merged as` means
the work is landed. A repository with no remote is merged locally: the branch becomes one commit on
the local base, then cleaned up. A `killed-run` failure and a `--recover` mode are on a branch, not
yet landed (rule-files session's report). The builder writes the landing message and the list of
files changed; the plugin only carries the two files to the script. The plugin does not rebuild the
script.

When no model runs the script and it ends in `LAND-FAILED <name>`, the session manager sends the
landing notification that the case calls for (section 6) and hands the script's last line to the coordinator as context at
its next turn (adding context at a prompt: declared). It sets the task by the line's detail:

| The line | The task |
| --- | --- |
| the detail starts with `merged as` | treated as landed; its note lists the clean-up left |
| `still-waiting` | left waiting and watched |
| any other failure | set to open, with the failure's name and detail as its note |

Which role gets which failure is read from the `landing` section (`~/.claude/sections/landing.md`
and the pack's `landing.md`). The plugin does not decide it.

### The report shape

Every report has these parts. The hook checks them at the agent's report.

| Part | Content |
| --- | --- |
| Done | What was done. A builder lists the paths it wrote outside any repository |
| Evidence | Output, log line or link for each claim |
| Not checked | What was left unchecked |
| Questions for the owner | Decisions the agent did not take |
| Out-of-scope discoveries | Unrelated bugs, cleanups or ideas spotted outside this task's acceptance criteria (`repo`, `path:line`, evidence); never fixed on this branch and never blocks landing |
| Landing message (builder only) | The text for the commit and the pull request, and the path of the file the builder wrote it to |
| Files changed (builder only) | The list of files changed, and the path of the file the builder wrote it to |
| Verdict (checker only) | Pass, or numbered findings |

A report's questions for the owner become decision items, asked one at a time.

A report without the shape is returned to the agent once, then filed as malformed. How the plugin
returns it is **unverified**.

### X-Dev: keep or ditch

The session manager keeps its own stage order and does not connect to X-Dev. X-Dev is retired
([X-Dev#126](https://github.com/x-tech-laboratories/X-Dev/issues/126)). The table is read from
X-Dev's source at `origin/main` 2ef0ccd. X-Dev was not built or run. The only record of use found is
a development profile with runs of 2026-11-20.

Marks: **taken over** (the session manager builds it for this retirement), **covered** (exists in the
rules or tools), **planned** (already in this design), **dropped**. The full table is in the appendix.

| Mark | Rows of the appendix | In short |
| --- | --- | --- |
| taken over | 23, 42 | send-back and owner override; notifications |
| covered | 2, 4 to 8, 10, 11, 17, 18, 22, 25, 30, 31, 44 | the stages' work, questions, issues, X-App's checks |
| planned | 1, 12, 13, 15, 16, 24, 26, 27, 39, 43, 45 | run notes, report check, views, gates, short lane |
| dropped | 3, 9, 14, 19 to 21, 28, 29, 32 to 38, 40, 41, 46 to 53 | runner, MCP server, screens, apps, sync, stored data |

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
| Rule sections | each section and where it has rules: every project, or a pack | open the file |
| Packs | the pack, its repository and the sections it adds | which sections a project adds; open the file |
| Stages | the lanes | stage order |
| Scripts | the script and its one-line purpose | open the file |

- Rule files are shown as they are on the main branch of the config repository (the repository that
  holds the rule files). The view says when the working copy differs.
- A control's change goes through a worktree and the landing script. The view never writes the live
  file silently.
- The list of sections comes from the resolver, not from the plugin reading folders.
- Switching a role off is stored in the session manager's data file beside the stage order. The hook
  then refuses starts of that role. The role's file is not changed.
- A saved script's one-line purpose comes from the scripts index. Offering saved scripts as tools
  from the session manager is a later issue (section 10).
- A file's text is edited in the editor, and goes through a worktree too. The view opens the file
  from a standing edit worktree of the config repository and offers "Land changes", which runs the
  landing script.
- For "Land changes" the owner types a one-line message in the view. The expected-files list is the
  edit worktree's changed files, shown to the owner before landing. The result shows in the view,
  and no notification is sent.
- The config repository has no remote, so the view uses the landing script's local mode, through the
  same interface. A private remote for it is a separate backup question for the owner.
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

- Each run is one note under its task. Its heading shows role, stage, model and state, and once
  reported the token figure and, for a checker, the verdict. Opening it shows the report.
- A claims list shows the claims of all sessions.
- The heavy-job lock shows its holder.
- Token totals per model are shown for the session, labelled as what the source gives (section 3).
- Each background job is a row under its task, with a `J` id and the last lines of its output
  (section 6).

```text
CONVERSATION
──────────────────────────────────────
▾ T.1 Fix the export button   [short]
    user/app-a  #12
  ▫ N.1.1 builder · build · Opus · 41k
  ▫ N.1.2 checker · check · Opus · 18k
      findings: 2
  ▫ N.1.3 builder · build · Opus · 9k
  ▫ N.1.4 builder · build · Opus · 3k
  ▫ N.1.5 checker · check · Opus · 7k
      pass      saved: no
  ⚙ J.1.6 npm test · running · 3m
      pid 4211 · heavy lock
      > 112 passing
      > running export.test.ts
  ▫ N.1.7 Cause of the bug
      saved: docs/export.md
  ◇ D.1.8 Keep the old file name?
      A: yes   B: no
──────────────────────────────────────
CLAIMS
  user/app-a #12   this session
  user/app-b #4    another session
HEAVY JOB
  J.1.6 npm test, this session
TOKENS (latest input + all output)
  Opus 75k   Sonnet 12k
```

The names and numbers are sample data.

## 5. Notes and decisions as line items

There is one tree. An item has one of four kinds: task, decision, note or job. The job, a background
job, comes with a later issue (section 6). A run has no kind of its own: its note is its record.

- A note or a decision sits under the task it belongs to.
- One that applies to the whole session sits under the session's top task.
- A decision record is of kind decision. An answered decision item stays in place as the record;
  there is no separate note of kind decision.
- A note has no task status. A run's note carries the run's state (section 6). A note has a **saved
  mark**: where it was saved outside the session, as a docs
  path or an issue link.
- Ids follow place for every kind. The letter gives the kind: `T` task, `D` decision, `N` note and
  `J` job. The owner and the coordinator can refer to any of them.
- The separate Notes and Decisions cards go. A filter shows only notes, or only open decisions.
- One task is active at a time in a session. Setting a second one active is refused while another is,
  its parents aside, whatever the enforcement setting.
- When every task of a section is done, the pane prompts the coordinator to ask the owner to clear it.

The tree stays ordered and shallow by these rules:

- An agent cannot add task items. The plugin files its one note under the task named on the first
  line of its prompt.
- A job is filed under the task its starter was given, never under a deeper item.
- The pane tool refuses an item nested deeper than a set depth and says where it would fit. The depth
  is a setting; the default is 4 levels below a top task. Notes and jobs that the plugin files are
  leaves and are exempt.
- A task added after the first agent start must name its section, the parent it goes under, and is
  marked as added later.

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
  N.2 (decision) D.1.2: JSON
  N.3 The menu reads a stale value
```

After:

```text
TASKS
  T.1 Add export
    T.1.1 Build it
    D.1.2 CSV or JSON?  answer: JSON
    N.1.3 Export code lives in core/
    N.1.4 The menu reads a stale value
  T.2 Fix the menu
```

The two plain notes mention no task, so the migration puts them under the first top-level task.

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

- A note records no task. It goes under the task it mentions when it mentions exactly one. Otherwise
  it goes under the first top-level task. With no task at all, notes become top-level items.
- Nested notes keep their nesting.
- A saved note of kind decision is merged into a decision item only when it mentions that item, the
  item has no answer and no other note mentions it. Otherwise it becomes an answered decision item of
  its own: under the item it mentions, or placed by the rule above when it mentions none or several.
- No note is dropped. The migration test counts a merged note as kept: items after equal items before
  plus notes before minus merged notes, and each merged note's text is found in its item.
- The code to extend: `show_saved` and `migrate_ids` in `hooks/register.tsx`, `migrate_saved` in
  `core/act.ts`. Panes from earlier versions and installs are copied into files as they are and pass
  through these when they are opened.

### Fixed with it

- Issue [#19](https://github.com/BeatLink/vscode-llm-manager/issues/19): mentions of nested note ids
  are not recognised.
- The pane adds no task rows by itself: none for commits or worktrees, and no cleanup tasks per
  worktree and branch (0.61.0 adds these). A background job's row is the only row it adds for a
  command; run notes are added at an agent's start (section 6). Worktrees and branches are
  shown in the claims list. The landing script cleans up what it lands. The close-out check lists
  any worktree or branch of the session that was not landed or removed.
- The pane stops telling agents to record every step. An agent's run produces one note under its
  task, and no rows.

## 6. Agent output, close-out and notifications

When an agent starts, the plugin creates one note under its task and adds no row. That note is the
run's record. Its heading carries the role, stage, model and the state running. At the report, the
hook completes it with the token figure, a checker's verdict and the report as its body, and hands
the coordinator the conclusion. A run that is killed or fails keeps its note, with the state stopped
or failed and whatever text arrived. The agent does not need the pane tool (reading and rewriting a
report: tested live).

A raised model's reason is kept on the note too. These are fields of the note, which the stage order
and the failed-run notification read, and a run is referred to by its note's id.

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
and the event cannot be refused (declared). Instead, when a session ended with its top task
unfinished, the next session started in the same repository shows a notice. It lists ended sessions
that still hold unsaved notes or open tasks, with the same row actions.

### Finalize

The Finalize button runs the close-out check and hands each piece of work to an agent or to the
landing script. It never tells the main session to run git itself. It raises its questions as
decision items, one at a time. Today its rules tell the main session to commit, merge and clean up
(read: `finalize_rules` in `plugin/core/rules.ts`).

### Notifications

One outgoing notification reaches the owner outside the editor. In the owner's words: "a waiting
decision or a finished run reaches me outside the editor". It has few triggers:

1. A decision item starts waiting on the owner.
2. A run finishes or fails.
3. A landing finishes or fails. The trigger is read from the landing script's result line, `LANDED`
   or `LAND-FAILED <name>`, for the runs of the script that the plugin sees: those started by the
   runner or by the session manager. `LANDED` is announced as landed, and so is a `LAND-FAILED` whose
   detail starts with `merged as`, with the clean-up left. `still-waiting` sends no notification.
   Every other `LAND-FAILED` is announced as failed. "Land changes" in the Roles and rules view shows
   its result in the view and sends no notification.
4. A background job stalls.
5. A guard is switched off after three failures on its own error. The notification names the guard
   and what it no longer stops.

Each trigger can be switched off in the plugin's settings. Proposed by the design, for the owner to
confirm: switch off "a run passed and the next stage follows", so only runs that need the owner
notify.

One function in the plugin sends it. It is called where the plugin already sees these events: the
pane tool (a decision added or set waiting), the agent-report hook, the landing script's result
line, the job rows and the guards. Each notification is one line: what, which task, which session.
A `LAND-FAILED` from a run with no model also reaches the coordinator (section 3).

None is sent while the owner is active in that session. The exact rule is **open** and is the
build's to settle.

**Channels in this build** (proposed by the design, for the owner to confirm):

- A desktop notification through the system's notification service.
- A push to the phone through ntfy, when a topic address is set in the plugin's settings. The address
  is the owner's configuration. It is never written into the repository or shown in the pane.
- The ntfy server and topic are the owner's settings. Anyone who knows the name of a topic on a public
  server can read it, so a push carries the task's id and the kind of event. It carries the title only
  when the owner switches that on.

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

The default security plugin passes over the compaction and `classic.*` hooks of a plugin installed
for one user (seen live with a scratch plugin). This plugin's run where managed settings seat it
(**unverified**). Where they do not run, the fallback for adding instructions and blocking is a
`PreCompact` command hook in settings (tested live).

Every compaction is given instructions that the pane is the record. There are three cases.

| Case | What the plugin does |
| --- | --- |
| **Seen coming.** At the end of a turn, context use is past a margin below the automatic threshold | Submits the save prompt as the next turn, then runs the compact command itself through `$.command.run`. The margin is a setting; it starts at 90 percent of the threshold |
| **Automatic, and it fires anyway**, because one long turn crossed the threshold | Does not delay it. Rewrites its instructions: the pane is the record, and findings, decisions and the owner's instructions not yet in the pane are kept word for word. The first turn after it is the save prompt, working from that summary |
| **The owner types `/compact`** | Cancels it, runs the save turn, then runs the compact command through `$.command.run`. A one-line notice says so and how to skip the save turn, for example by typing `/compact` again while the save turn runs. Where the cancel is not possible, it compacts at once with the added instructions and saves right after |

The plugin starts a compaction only by running the compact command through `$.command.run`; it does not
rely on `$.session.compact()`. `$.command.run` worked in a command-line test (tested live) and is
**unverified** in the editor. If it fails there, the plugin starts no compaction and cancels none. It
hooks the compaction that the owner or Claude Code starts, with the `PreCompact` command hook in
settings, which adds the instructions and can block (tested live), and runs the save turn right after.

- The save turn is skipped when there has been no tool call or owner message since the last save.
- The plugin marks the compactions it runs itself, so it does not cancel them. To a hook they look
  like a typed `/compact` (tested live).
- **Working-Set `pane_text()` projection vs. full UI history:** The VS Code extension UI retains every `[done]` and `[dropped]` task until a finished section is cleared by the owner, auto-folded by default. The text projected to the LLM by `pane_text()` collapses closed sections and `[done]`/`[dropped]` atomic tasks to single-line summaries (hiding their child run notes and steps unless explicitly queried via `read: [ids]` or `includeDone`), and `compacted_pane_message()` projects note titles only rather than dumping all note bodies (`bodies = 'all'`).
- **Task-Boundary Compaction (primary) + 180k ceiling (safety net):** When any Level-2 atomic task closes (`done`) and coordinator context exceeds `60k`, the plugin triggers `/compact` through `$.command.run` (never `$.session.compact()`, which fails in headless editor sessions) and re-injects the folded Working-Set pane. `autoCompactWindow: 180000` (`idleCompaction: false`) acts as the hard safety ceiling, with a pre-compaction pane save triggered at `150k` (`~83%` of ceiling).

**Open:** the owner reports that in the editor the pane's compaction failed with the text
"session.compact not available in a headless session yet", while a typed `/compact` in the same
session did compact. It is not confirmed that the error came from the pane's Compact button. That
button calls `$.session.compact`, which is rejected in a headless session (tested live), so it is to
run the compact command through `$.command.run` as the plugin does elsewhere. Build issue 19 finds
where the error came from.

### Background jobs

A background job is a command that keeps running while the session goes on. It is its own kind of
line item, with a `J` id, filed under the task its starter was given and never under a deeper item. It
is not a task and has no status to manage.

Today a job's row holds a title, a status, a note and the engine's task id (read:
`plugin/hooks/register.tsx`). The plugin is handed the path of the output file, which the
declarations mark as internal, and the task id. It is handed no process id, no output or stall event
and no list call (declared).

Two defects, both tested live, are fixed here:

- A background command started by an agent never closes its row.
- A command stopped with the engine's `TaskStop` tool does not close its row either. The plugin will
  close it from the `TaskStop` call, which its hook sees (tested live).

A row shows the command, process id, start time, last output time and state: running, stalled, exited
with a code, stopped, or run ended, state unknown.

Jobs come from two sources, and both get a row:

| Source | What the row has |
| --- | --- |
| The saved job script: start with a log and a recorded process id, wait by process id with a time limit, stop by process id only | Process id and log path, from a record the script writes |
| Claude Code's own background option | The engine's task id and output path; no process id |

The script's record holds the process id, log path, command, start time, exit status, end time and,
if given, the pane task id. Its format and location are **open** until they are posted on issue #18.

- **State for the job script's jobs.** The script is the command's parent, so it writes the exit
  status and end time into the job's record. The plugin and the extension read the record and whether
  the process is alive.
- **State for Claude Code's own background commands.** The exit code arrives only in the engine's
  completion notification, and the row closes on it. A stop through `TaskStop` closes the row from the
  tool call.
- **A command an agent started.** The plugin stops ignoring events that carry an agent id for this
  purpose. Today such a command's end reaches neither `prompt.submit` nor `session.receive` (tested
  live), and whether any hook receives it is **unverified**. There are two fallbacks:
  - when that agent's run ends, each of its job rows that has had no output for a minute is closed as
    "run ended, state unknown";
  - otherwise the row is flagged stalled. It is never left running silently.
- The role rules steer agents to the job script, whose record does carry the exit status.
- **Live output:** the companion extension reads the end of the log file and shows the last lines in
  the row. Opening the row opens the full log.
- **Logs are kept.** The job script's logs go to a log folder set in the plugin's settings. The default
  is the user's state directory; the owner points it at durable storage. Claude Code's own output files
  sit in a temporary folder, so when such a command ends the extension copies its output to the log
  folder. How long logs are kept is a setting.
- Output never goes into the plugin's store or the model's context unless the session asks for it.
  The store holds only the row's few fields.
- **Stalled:** alive with no output for a set time. The default is 10 minutes, and a job can set its
  own. The row is flagged and the owner is notified. A command that is quiet, or sends its output
  elsewhere, looks stalled.
- **Polls are never rows.** A wait or an output check updates the job's row ("last checked") and adds
  nothing.
- Whatever the enforcement setting, the hook refuses waiting on or stopping a job by process name
  (`pkill`, `killall`, `pgrep -f`, `ps | grep`, `kill $(pgrep ...)`) and names the job script's stop
  by process id. Refusing `pgrep -f` was tested live. It is a guard, not a wall.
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
  with no issue claims the repository and the task until a branch exists, then the repository and the
  branch name.
- A claim is held by session id, and is alive while that session's process is. A resumed session takes
  its own claims back at start, or is told who holds them.
- It is taken when a task becomes active.
- A second session that reaches for it is refused: activating a task on a claimed issue, starting an
  agent in a claimed worktree, or writing there. The refusal names the holding session and its task,
  and the coordinator tells the owner. Refusing the activation holds whatever the enforcement setting;
  the other two follow the setting.
- The main checkout is never claimed. No role edits tracked files or moves branches there; the hook
  refuses it.
- A claim is released when its holder's process is gone (at the next check), when its task is set
  done or dropped, or when the landing script reports `LANDED`, or a failure whose detail starts with
  `merged as`, for its branch.
- A live claim is moved only by the owner, from the pane.
- The pane lists the claims of all sessions, with their worktrees and branches.
- A handoff moves the claim with the task in one step: never both sessions, never neither.

How it is built:

- All claims live in one record in the plugin's shared store, written with a version check (declared;
  a handoff already claims its token this way, read: `plugin/hooks/register.tsx`). The check covers one
  key, so one record makes a move one write.
- Liveness comes from Claude Code's session files, `~/.claude/sessions/<pid>.json`. Files of dead
  processes are often left behind, so the process is checked. The format is internal, not a declared
  interface (read).
- A task's issue is a field on the task, beside its repository. The `import` and `file` ops fill it.
  It cannot be derived reliably from commands (read: `plugin/core/git.ts`).
- A handoff today marks the handed tasks dropped in the sender (read: `plugin/core/handoff.ts`). The
  claim moves in that same step, so the drop does not release it.
- Between the handoff and the receiver's first prompt, the handoff record holds the claim. The claim
  is released if the handoff is never claimed (swept after 7 days) or the owner cancels it. Unclaimed
  handoffs are swept at every liveness check as well. Today they are swept only at the next handoff
  (read: `sweep_handoffs` in `plugin/hooks/register.tsx`).

<details><summary>Why per piece of work</summary>

It matches how work is divided: one issue, one branch, one worktree. It refuses only real collisions,
and a crashed session cannot leave it stuck.

</details>

### The heavy-job lock

A heavy job is a build, a test run, an emulator or a model. One runs at a time on the machine. This
lock is separate from claims.

- One `flock` file under the runtime directory.
- The saved scripts that run heavy work take it: check, the off-screen UI run, builds, and the job
  script for a heavy job.
- With enforcement on, the hook refuses a heavy command run outside those scripts, whether or not the
  lock is held. While it is held, the refusal names the holder.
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

- A message from another session carries no owner authority. The rules below hold whatever the
  enforcement setting.
- A decision item is settled only by a click in the pane, or by a turn that the owner's own prompt
  started. The pane tool refuses a model's attempt otherwise.
- Only if the owner keeps it (section 0 recommends dropping it): the owner can grant a session-wide
  exception from the pane ("accept answers from session X").
- The engine labels such a message as from a peer (declared). The plugin ignores the label today
  (read: `plugin/hooks/register.tsx`). It will read it and mark the message in context.
- The plugin never acts on a message whose origin is a peer session or cannot be classified, for
  example by claiming a handoff or closing a watch. Prompts from the owner and the engine's own task
  notifications work as today (the origin is declared).
- Which origin the owner's typing carries in the editor is **unverified**.

## 8. Prerequisites and related issues

- **[#20](https://github.com/BeatLink/vscode-llm-manager/issues/20) comes before any build.** Every
  saved pane is a file of its own, `~/.local/share/vscode-llm-manager/panes/<session id>.json`, with no
  limit on their number or size. A pane goes only when its conversation is deleted
  ([How it works](architecture.md#state)).
- A headless `claude -p` run loads the plugin and saves a pane file of its own; it pushes no other pane
  out. The mechanics that need such a run are in the Open checks table.
- Run notes and saved marks are part of a pane, so they are in its file. Claims, and what else
  sessions share, are in the plugin's shared store, which Claude Code limits to 4 MiB in all
  (declared). Which byte count the engine applies is **unverified**. The panes that versions up to
  0.61.0 saved there still count towards it.
- A report is stored once, as its run note's body.
- [#19](https://github.com/BeatLink/vscode-llm-manager/issues/19) is fixed with the line items.
- [#9](https://github.com/BeatLink/vscode-llm-manager/issues/9) proposes project notes kept in the
  repository. Section 6 covers it. Proposed: close #9 as superseded when build issue 11 lands.
- The installed plugin is 0.59.0 while `main` is 0.61.0. The `file` and `import` ops are not in
  running sessions.
- The required check, the job `check` in `.github/workflows/check.yml`, runs the plugin's test suite and
  validation, so a failing plugin test blocks the merge
  ([Development](development.md#checks)).

### Prerequisites from outside this repository

Other work provides these. The build issues that need them wait.

| Prerequisite | Build issues waiting |
| --- | --- |
| The start-work script; its interface is not yet posted | 8 |
| The job script, with its record; the record's format is not yet posted | 20 |
| The saved scripts that run heavy work and take the lock | 13 |
| The index of saved scripts; it does not exist today | 8, 16 |
| Role files that have an agent run the resolver only when the plugin's block is absent; being added by the rule-files work | 8 |
| The fallback deleting the `rules-delivered` mark as it stands down; being added by the rule-files work | 8 |
| The landing script's push-only mode, to update an open pull request; being added by the rule-files work | 17 |

In place on this machine (`ls`): the landing script `land.py`, the resolver `agent_rules.py`, and the
role files, `builder.md`, `checker.md` and `lander.md` among them.

### Open checks

The build checks these first. All are **unverified**.

| Check | Build issue |
| --- | --- |
| The main session's refusal, the setting and the unlock in the editor and a terminal: built and tested with the plugin test kit; the steps for the live check are in [Development](development.md#checking-enforcement-in-a-session). They also show whether the owner's `!` commands pass the guard, which origin typing carries in the editor, and that a change of the setting reaches other open sessions | 6 |
| Guards behave in the editor and a terminal as they do under `claude -p` | 7 |
| A guard that overruns its time budget; a plugin seated above passing over a guard (seen once, cause unknown) | 7 |
| The path check: finding a target's git top level, the worktree and the scratch folder | 7 |
| Telling the landing script from a typed command | 7 |
| Reading a start's model before it runs, to refuse Fable | 7 |
| Setting an agent's folder from `agent.spawn` | 8 |
| Which hook runs first, so that the `rules-delivered` file exists when the `SubagentStart` hook looks. Two agents started close together could share one mark, so the second would also get the fallback's `all.md` (repeated text only; reasoned, not tested) | 8 |
| The ignored-path check, run from the path's own folder | 7 |
| Spotting a command that moves a branch in a shared checkout | 7 |
| Whether the plugin sees that a run was killed or failed | 9 |
| The folder `SubagentStart` gets for an agent in its own worktree | 8 |
| A per-run token total, rather than the latest request's input plus all output | 9 |
| Returning a malformed report to the agent | 9 |
| Whether closing a Claude Code tab ends the session at once, and what a killed process leaves | 12 |
| The exact shape of the heavy-job lock | 13 |
| Which origin the owner's typing carries in the editor | 15 |
| That the landing script's local merge (read, not run) updates the live copy of the rule files | 16 |
| The desktop notification command or API, and what Claude Code's own setting covers | 18 |
| The plugin's compaction hook skipping a compaction and rewriting its instructions | 19 |
| That managed settings are what let this plugin's compaction hooks run | 19 |
| The save turn and the compaction run as one flow | 19 |
| Submitting a prompt from inside the compaction hook (waiting for it there may hang) | 19 |
| Running the compact command through `$.command.run` in the editor; checked first | 19 |
| All of the compaction behaviour in the editor | 19 |
| Where the owner's "session.compact not available in a headless session yet" error came from; not confirmed to be the pane's Compact button | 19 |
| What a skipped compaction does at "prompt too long" | 19 |
| How a compaction prepared ahead of time (`precompute`) behaves, and what the `idleCompaction` setting does | 19 |
| Whether any hook receives the end of an agent's background command, and its exit code | 20 |
| What the notification says when the engine stops a job at its time limit | 20 |
| Refusing `pkill`, `killall`, `ps \| grep` and `kill $(pgrep ...)` (only `pgrep -f` was run) | 20 |

### Open points

These wait on someone else or on the build.

- The start-work script's interface (section 2): posted on issue #18.
- How the hook learns the project's screenshot folder (section 1): left to the build.
- When the session manager updates the open pull request and when it lands, and the result line of
  an update (section 3): waits on the push-only mode.
- The exact rule for silence while the owner is active (section 6): the build settles it.
- The job record's format and location (section 6): posted on issue #18.
- How the coordinator passes the reason for raising a run to Opus (section 1): left to the build.
- The stage file's name (section 3): left to the build.

## 9. Proposed changes outside this repository

This work does not make these changes. They belong to the config repository. A change to a standard
needs the owner's agreement.

- No settings change selects an agent for the main session. The start script keeps delivering the
  coordinator's rules.
- The resolver prints the index of saved scripts with every role's rules.
- Being added by the rule-files work: the push-only mode of the landing script; role files that have
  an agent run the resolver only when the plugin's block is absent; the fallback deleting the
  `rules-delivered` mark.
- The saved scripts (start work, check, off-screen UI run, the job script and its record with exit
  status and end time), their index, and taking the heavy-job lock in them.
- The rule that a throwaway script is promoted to a saved, tested, indexed script on its second use.
- Role rules that steer agents to the job script.
- A settings change, for where the plugin's compaction hook does not run or the plugin cannot start a
  compaction: a `PreCompact` command hook that adds the compaction instructions and can block.

## 10. Build issues to open after approval

**Status & re-sequenced rollout order (updated 2026-12-30):**
- **Landed (v0.61.1 – v0.65.0):** Issues 1–6 (`#20`, `#23`, `#24`, `#25`, `#26`, `#27`).
- **Immediate Token-Safety Priorities (next, ahead of remaining issues):**
  - **Priority C1 (amends `#24` / `#30`):** Working-Set `pane_text()` folding (collapse `[done]`/`[dropped]` subtrees in LLM output, titles-only in `compacted_pane_message`) + stop subagent `Bash` commands from auto-adding `PR`/`CI`/`Run` rows into the tree.
  - **Priority C2 (amends `#28` / `#30`):** Seal completed subagent IDs on `agent.report` and hard-refuse `SendMessage` to sealed subagents; record automatic run notes with cumulative raw + OIE token accounting; enforce per-run budget warnings/caps and the 2-round build↔check circuit breaker.
  - **Priority C3 (amends `#22` / `#40`):** Replace `$.session.compact()` with `/compact` command execution; trigger Task-Boundary `/compact` when a Level-2 atomic task closes with coordinator context `> 60k`; add 150k ceiling pre-compaction save.
- **Subsequent priorities:** `#29` + `#31` + `#34` + `#38` (Task Packet, 4 lanes with 0-token `check.py` gate & external `flock`, 0-token `land.py` runner), then `#32`, `#33`, `#35`, `#36`, `#37`, `#39`, `#41`.

Original issue breakdown (issues 1–6 landed; issues 7–20 amended as above):

In order. Each is small enough for one builder run and one checker run. "The plugin suite" is
`claude plugin test plugin` with `claude plugin validate plugin`. "The extension checks" are
`npm test` and `npm run typecheck` in `extension/`. Every issue depends on 1.

1. **fix: the shared store file is near its size limit** (existing
   [#20](https://github.com/BeatLink/vscode-llm-manager/issues/20), not opened again)
   - Scope: every saved pane in a file of its own, with no limit on number or size; the folder is the
     list; whole-file writes; the panes in the store copied into files, the store entries left as
     they are; a failed save and a damaged file shown.
   - Depends on: nothing.
   - Checked by: plugin suite tests with more than 200 panes, more than 4 MiB of panes, a copy that is
     stopped and run again, saves at the same moment, and a damaged file.
2. **ci: run the plugin's test suite on every pull request**
   - Scope: add `claude plugin test plugin` and `claude plugin validate plugin` to the required
     check.
   - Depends on: 1.
   - Checked by: a pull request with a failing plugin test turns the check red.
3. **feat: notes and decisions are line items in the task tree (core)** (fixes
   [#19](https://github.com/BeatLink/vscode-llm-manager/issues/19))
   - Scope: the state's shape and the tree; the `tasks` tool's operations; migration that drops no
     note; nested note ids in mentions; ids by place with a letter per kind; one active task,
     whatever the enforcement setting; the depth limit and its setting; a late task naming its
     section, with the added-later mark. The extension keeps compiling and
     showing notes: the old exports stay as a thin layer over the new tree until issue 5 removes
     them.
   - Depends on: 1.
   - Checked by: plugin suite tests that load old state and count items, merged notes included, and
     the extension checks.
4. **feat: line items in the extension's view**
   - Scope: one tree in `extension/src/view/`; the filter; the old cards removed.
   - Depends on: 1, 3.
   - Checked by: the extension checks, with tests for the filter.
5. **feat: line items in the Antigravity and terminal views**
   - Scope: the same tree in the Antigravity view and the plugin's own pane; the thin layer of old
     note exports removed.
   - Depends on: 1, 3, 4.
   - Checked by: the plugin suite and `npm test` in `antigravity/`.
6. **feat: enforcement is opt-in, with an owner unlock, and refuses the main session's edit and
   shell calls**
   - Scope: the setting, off by default; `tool.call` refusing the main session's edit and shell
     calls with a reason that names the role; the owner-only unlock switch, which lifts only this
     refusal, from the next call, and the "unlocked" mark; each unlock recorded with its time;
     guards that fail closed, the notice, and the switch-off after three own errors in a row.
   - Depends on: 1, 4.
   - Checked by: plugin suite tests for on, off, unlocked, a failing guard and a refusing one; the
     extension checks, and a recorded live check in the editor.
7. **feat: one role table, and the hook refuses what a role may not touch**
   - Scope: the table in code; the write order of section 1; push, pull-request and merge commands,
     role-only starts and Fable starts, each only with the setting on; each guard with a refusing
     `.catch`; replaces `READ_ONLY_AGENTS`.
   - Depends on: 1, 6. The push refusal and role-only starts switch on only where the landing script,
     the role files and the `lander` agent file exist.
   - Checked by: plugin suite tests per role and write case, and no guard listed without `.catch`.
8. **feat: a task carries its repository and issue, and its agents get that repository's rules**
   - Scope: the repository, issue and rule-section fields; the resolver call at agent start; the
     block with its fixed first line; the start-work script and the builder's folder; writing the
     `rules-delivered` mark before each start; the coordinator's pack; the task id on the first line
     of a prompt.
   - Depends on: 1, 7, the start-work script, the index of saved scripts, and the two rule-files
     changes to the role files and the fallback.
   - Checked by: plugin suite tests with stand-in scripts, and a live check that the fallback stands
     down.
9. **feat: each agent run is one note, its report checked**
   - Scope: the run note, created at the start with its heading fields (role, stage, model, state)
     and completed at the report (token figure, verdict, body); the stopped and failed states; the
     reason for a raised model; session token totals; the report shape, with the
     builder's landing message and files; the note filed under the task named on the prompt's first
     line; no rows added for a run, cleanup tasks included, and no task items from an agent; the new
     subagent brief.
   - Depends on: 1, 3, 4, 8.
   - Checked by: plugin suite tests for a good report, a malformed one, a killed run, no new rows, an
     agent's refused task item, and the extension checks.
10. **feat: stage order as data, with lanes, send-back, override and the disruptive mark**
    - Scope: the stage file; the four lanes; refusal of an out-of-order start; a failed check
      returns to build; override with a recorded reason; the disruptive mark with its reason; a role
      switched off.
    - Depends on: 1, 4, 9.
    - Checked by: plugin suite tests for each lane, each refusal, the send-back and the override,
      and the extension checks.
11. **feat: Save to docs, Open as issue, the close-out check and Finalize**
    - Scope: the two row actions; the saved mark; the check, with unlanded worktrees and branches;
      the prompt to clear a finished section; the notice about ended sessions; Finalize redesigned.
      Closes #9 as superseded, once confirmed.
    - Depends on: 1, 3, 4, 9.
    - Checked by: plugin suite tests with a stand-in `gh`, and the extension checks.
12. **feat: claims between sessions**
    - Scope: one claims record; taking, refusing and releasing; a resumed session's claims; moving
      by the owner; the claims list with worktrees and branches; refusing to activate a claimed task
      whatever the setting, and the worktree refusals with it on.
    - Depends on: 1, 4, 7, 8.
    - Checked by: plugin suite tests with two sessions on one store, a dead holder included, and the
      extension checks.
13. **feat: one heavy-job lock for the machine**
    - Scope: the lock file; the pattern list in the stage data file; heavy commands refused outside
      the saved scripts; the holder in the pane.
    - Depends on: 1, 4, 7, 10, and the saved scripts that take the lock.
    - Checked by: plugin suite tests, the extension checks, and a live check with two holders.
14. **feat: a handoff carries the repository, moves the claim and returns a report**
    - Scope: the repository field; the one-write claim move; sweeping unclaimed handoffs; the return
      record read into the sender's pane.
    - Depends on: 1, 8, 11, 12.
    - Checked by: plugin suite tests on the existing handoff cases, with the sender closed.
15. **feat: messages from other sessions carry no authority**
    - Scope: read the origin; mark a peer's message; never act on a peer's or unclassified one; only
      a pane click or the owner's prompt settles a decision; the session-wide exception, only if the
      owner keeps it; all of it whatever the enforcement setting.
    - Depends on: 1, 3, 4.
    - Checked by: plugin suite tests for a peer message, the owner's own and a task notification,
      and the extension checks.
16. **feat: the "Roles and rules" view**
    - Scope: the second view in the VSCodium extension; its five sections; the main-branch
      comparison; changes through a worktree; "Land changes" through the script's local mode, with
      the owner's one-line message and the list of changed files shown first.
    - Depends on: 1, 8, 10, and the index of saved scripts.
    - Checked by: the extension checks, with tests for reading and rewriting file headers.
17. **feat: the session manager starts the landing script**
    - Scope: start it, as soon as the check passes, with the two files the builder wrote; its two
      outcomes, update the open pull request and land; stop for a decision only as section 3 says; on
      `LAND-FAILED <name>` set the task as section 3 says by the detail, and hand the line to the
      coordinator; release the claim when the work is landed. The landing notification of issue 18
      fires the same way when the session manager starts the script.
    - Depends on: 1, 2, 4, 9, 10, 12, and the landing script's push-only mode.
    - Checked by: plugin suite tests with a stand-in script, and the extension checks.
18. **feat: notify the owner outside the editor (desktop, ntfy)**
    - Scope: one send function; the triggers of section 6 that exist when it lands, each switchable;
      the ntfy settings; silence while the owner is active. The landing trigger, read from the
      script's result line in the three cases of section 6, is added and tested here with stand-in
      result lines.
    - Depends on: 1, 9, 10.
    - Checked by: plugin suite tests with stand-in senders for each of those triggers and each
      silence, and one live send per channel.
19. **feat: save to the pane before compaction**
    - Scope: first, check that the compact command run through `$.command.run` compacts in the editor.
      Then the save prompt; the margin setting; the three cases of section 6; the compaction
      instructions; the notice; skipping an unchanged save; finding where the owner's compaction error
      came from; the Compact button using the compact command; the settings-file `PreCompact`
      fallback, with the save turn right after. No use of `$.session.compact()`.
    - Depends on: 1.
    - Checked by: plugin suite tests for each case, and a recorded live check in the editor.
20. **feat: background jobs are rows with live output**
    - Scope: the job row with its `J` id and its states; both sources; exit codes and the two
      fallbacks for an agent's command; live output and kept logs; the stall flag; the stalled-job
      notification trigger, added and tested here; polls as no rows; filing under the starter's task;
      the refusal of matching by name, whatever the enforcement setting.
    - Depends on: 1, 3, 4, 13, 18, and the job script with its record.
    - Checked by: plugin suite tests for each state and refusal, and the extension checks with tests
      for reading a log's end.

Later, not part of this build:

- **design: an OS sandbox around agents' shells.** Test its effect on builds and tests, and whether
  it can be set per agent.
- **design: a workflow lane for the stage order.** Only if the report hook comes to fire for a
  workflow's agents.
- **design: saved scripts offered as tools by the session manager.**

## Appendix: X-Dev keep-or-ditch table

The marks are explained in section 3, as are the numbered defaults.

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
| 15 | Run record | planned | the run's note, with model and tokens; no commits or money cost |
| 16 | Stage report format | planned | report shape check |
| 17 | Status sheet per item | covered | task tree, notes, the issue; see default 3 |
| 18 | Questions with reasons and choices | covered | decision items; questions in reports |
| 19 | Live run view and steering | dropped | Claude Code has its own views |
| 20 | Permission modes and per-call approval | dropped | Claude Code's prompts; role limits |
| 21 | Retry and discard | dropped | discarding resets work |
| 22 | A worktree per item | covered | builder rules; a start-work script is planned |
| 23 | Send back, and override a failed gate with a reason | **taken over** | send-back and owner override (section 3) |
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
