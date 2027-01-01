# List and search all conversations

## Goal

Issue #48, which also says what the retired tool learned about reading transcripts.

A view in the extension lists every stored conversation by project, newest first.

- Search by title, last prompt, project path and session id, and filter to one project.
- Each row shows title, last prompt, branch, age, size, counts of messages and tool calls, models and tokens, and whether it is live, archived or empty.
- A project whose folder is gone and a transcript with unreadable lines are marked. Totals are shown, and a rescan can be asked for.
- A row can delete its conversation with the existing delete script, and open or delete its scratchpad.

The Antigravity page gets the same list later, from another source, so what draws the list does not depend on how Claude Code stores its conversations.

Done when it works on the person's own set of conversations without holding up the editor, tests cover the reading and the search, and it is released.
