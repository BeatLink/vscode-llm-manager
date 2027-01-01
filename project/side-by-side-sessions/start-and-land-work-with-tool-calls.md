# Start and land work with tool calls

## Goal

Issue #38. The main session starts a piece of work and lands it with a tool call each, in place of a shell command or an agent.

- One tool runs the person's start script (`start-work.py`): it makes or reuses a worktree from the latest base branch, and answers its path, branch and base.
- One tool runs the person's landing script (`land.py`): it takes the worktree, the message and the list of files the change may touch, and answers the script's result line, `LANDED` or `LAND-FAILED <name>`. Dry run and recover are offered too.
- The session calls them. The plugin never starts a landing by itself.
- The plugin does not contain the scripts. A setting names their folder, and without it the tools are not offered.
- A landing can take over six minutes, so the tool must not be cut off by a time limit; a killed landing needs recovering.
- Only the main session gets the tools, not agents.

Done when tests with stand-in scripts cover success, each kind of failure and a missing script, one real change has been started and landed with the tools, and it is released.
