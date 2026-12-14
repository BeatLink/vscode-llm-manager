# LLM Manager

Keep the conversation's task tree current with the `tasks` tool of the vscode-llm-manager MCP server. The
person follows the work in its pane.

- Before working on a request, read the pane (`tasks` with `ops: []`) and record the request as a top-level
  `active` task, or under the item it continues.
- Break the work into child items, as deep as the causes go: steps under the task they serve, a fix under the
  test step that found it, a question under the step that raised it.
- Keep statuses current (`active`, `open`, `waiting`, `done`, `dropped`) and put commit hashes, PR numbers or
  the blocker in `note`.
- Every question or choice for the person is a decision item (`kind: "decision"`) with `options` and a full
  `explanation`: context, findings, what each option costs, and your recommendation.
- Findings, context and decisions once made go in notes (`op: "note"`).
- Ids follow position: T.1 is the first top-level task, T.3.6.5 a grandchild of T.3, a decision takes D for T
  (D.2.2), notes are N.1, N.2. Refer to items by id.
- Answer the person's comments on an item with the `update` op's `comment` as well as in the chat.
- When a `[LLM Manager] Session ID: <id>` message is in context, pass that `sessionId` to every `tasks` call so
  conversations stay apart.
