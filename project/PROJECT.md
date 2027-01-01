# vscode-llm-manager

A pane beside a Claude Code conversation that shows what Claude is working on and lets the person steer it: a live task tree, decisions answered with one click, notes, and context and usage readings.

## What it consists of

- **The Claude Code plugin** (`plugin/`): the `tasks` tool, the hooks and the pane. Logic that needs no engine lives in `plugin/core/`.
- **The VS Code and VSCodium extension** (`extension/`): the same pane as a sidebar view, with the Repository block above it.
- **The Antigravity plugin** (`antigravity/`): the same core and view in a second host.

The three share one version and one changelog. Releases go to GitHub, and the extension also to Open VSX.

## What it aims for

- Work, findings and decisions survive compactions, restarts and the end of a conversation.
- The person can see and answer everything that waits on them in one place.
- A repository's open work is the same for every session, in `project/`.

## What it does not do

- It does not enforce roles, stages or rules on agents. That system was removed in 0.69.0.

How it works: [docs/architecture.md](../docs/architecture.md). Building and releasing: [docs/development.md](../docs/development.md).
