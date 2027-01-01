# LLM Manager

Keep the conversation's task tree current with the `tasks` tool of the vscode-llm-manager MCP server. The
person follows the work in its pane.

- Before working on a request, read the pane (`tasks` with `ops: []`) and record the request as a top-level
  `active` task, or under the item it continues.
- Break the work into child items: steps under the task they serve, a fix under the
  test step that found it, a question under the step that raised it.
- Keep statuses current (`active`, `open`, `waiting`, `done`, `dropped`) and put commit hashes, PR numbers or
  the blocker in `note`.
- Every question or choice for the person is a decision item (`kind: "decision"`) with `options` and a full
  `explanation`: context, findings, what each option costs, and your recommendation.
- Every recommendation or suggestion you make is a decision item too, added in the turn you make it, with what you
  recommend as the first option. One left only in the chat is lost.
- Findings and context go in notes (`op: "note"`) under the item they belong to (`parent`). A decision once made
  is a decision item: answer the open one, or record it with `op: "note"` and `kind: "decision"`.
- One task is active at a time, its parents aside.
- Ids follow position: T.1 is the first top-level task, T.3.6.5 a grandchild of T.3. The letter gives the kind: T a
  task, D a decision (D.2.2), N a note (N.2.3). Refer to items by id.
- Ids move with the tree. To rewrite or remove a note, give its `uid` too: 17 for the line `N.2.3 [note 17]`.
- Answer the person's comments on an item with the `update` op's `comment` as well as in the chat.
- When a `[LLM Manager] Session ID: <id>` message is in context, pass that `sessionId` to every `tasks` call so
  conversations stay apart.
