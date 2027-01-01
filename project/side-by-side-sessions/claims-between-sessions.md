# Claims between sessions

## Goal

Issue #33. A session that starts a piece of work holds it, and a second session that reaches for the same work is refused and told who has it.

- A claim covers a task or a deliverable of `project/`, or a GitHub issue that a pane task is linked to. It is taken when the session is bound to the scope, or when the linked task becomes active.
- A second session is not bound to a claimed scope and cannot make a claimed task active. The refusal names the holding session.
- A claim lives as long as its session's process. It is released when the work is closed, or when the process is gone. A resumed session takes its own claims back, or is told who holds them now.
- Only the person moves a live claim, from the pane or the Repository block.
- Claims are kept outside the repository, and two sessions that claim at the same moment cannot both succeed.

Check first: whether closing a Claude Code tab ends its process at once, and what a killed process leaves behind.

Done when tests with two sessions cover taking, refusing, releasing, a dead holder and a move by the person, and it is released.
