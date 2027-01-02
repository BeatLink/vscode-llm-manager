# LLM Manager

**The Conversation pane for Claude Code, in VS Code's sidebar.** While Claude works, it keeps a task
tree for your conversation: what it is doing, what is done, what waits on you. This view shows that
tree beside the conversation, with the decisions Claude needs from you, its notes, and how much
context and usage you have left. You can answer, comment and steer from it.

![The LLM Manager view in VSCodium's sidebar](https://raw.githubusercontent.com/BeatLink/vscode-llm-manager/main/docs/images/vscode-view.png)

## You need the plugin too

This extension is the view. The engine is the free
[vscode-llm-manager Claude Code plugin](https://github.com/BeatLink/vscode-llm-manager): it gives
Claude its task tool, keeps the tree, and carries your clicks back into the conversation. In Claude
Code:

```
/plugin marketplace add BeatLink/vscode-llm-manager
/plugin install vscode-llm-manager@vscode-llm-manager
```

Then run `/reload-plugins`. If the plugin is missing, the view says so and offers to install it.

## What it shows

- **Tasks.** Every request becomes a task, its steps nest under it, and each row shows its status:
  active, waiting, open, done or dropped. A parent shows the most pressing status under it, so it
  never reads done while work below is open. Badges count each status.
- **Decisions**, in the tree under their task. When Claude needs you to choose, the question opens on its own with Claude's full
  reasoning, often a diagram or a before/after screenshot, a button per option and a box for your
  own words. Your answer goes straight to Claude, even while it is busy: the click shows at once and
  reaches Claude when its current step ends. A strip above the tree names every open question and stays in view.
- **Notes**, in the tree too. Findings, with titles; a click opens the text. N.2.1 lies under task T.2.
- **Filters.** Everything, only notes, only open decisions or only decisions, each shown with the tasks they
  belong to; and which statuses of work to show.
- **Work that waits.** Pull requests, CI on pushes and releases, and commands left running in the
  background appear as tasks that close on their own, from what GitHub or the exit code says.
- **Usage.** Your context and your session and weekly limits, coloured as they near the point where
  the plugin asks how to go on; lean mode, a pause until a time, and a resume when a limit resets.
- **Session.** The session id, transcript file, scratchpad folder and peer name, each with Copy.
- **Repository blocks**, above the conversation, one for each repository. The tree it keeps as markdown under `project/`: tasks by
  deliverable, open decisions, notes, changelog and ideas. A button on a row opens a new Claude Code tab for it.

Everything is Markdown: tables, code, Mermaid diagrams, pictures, and file paths that open in the
editor at their line.

## Buttons

**Sync tasks**, **Summarize**, **Proceed** and **Finalize** ask Claude to bring the tree up to date,
sum up the session, carry out its next step, or land the work. **Compact** compacts the conversation.
**Smart expand** folds finished branches and opens new decisions as Claude works; turn it off and the
tree stays as you leave it.

## Which conversation it shows

The conversation tab in front; else the one you last worked in; else it asks. A dropdown at the top
lists every connected session.

## Settings

- `vscode-llm-manager.customCss`: your own stylesheet, laid over the built-in one and applied as soon
  as you save it. *LLM Manager: Edit the view's custom CSS* opens it.

The view takes its colours from your editor theme, light or dark.

## Requirements and privacy

VS Code or VSCodium on Linux or macOS, with Claude Code and the plugin above. The extension talks to
the plugin over a private socket on your machine, and the pane is kept in Claude Code's own storage.
The only network calls are the plugin's: the GitHub CLI, for the pull requests and CI it follows,
and downloads of pictures you link by `https` URL.

[Changelog](https://github.com/BeatLink/vscode-llm-manager/blob/main/CHANGELOG.md) ·
[Full guide](https://github.com/BeatLink/vscode-llm-manager#readme) ·
[Issues](https://github.com/BeatLink/vscode-llm-manager/issues) · GPL-3.0-or-later
