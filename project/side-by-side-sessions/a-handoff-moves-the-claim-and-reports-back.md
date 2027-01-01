# A handoff moves the claim and reports back

## Goal

Issue #35. Needs the task "Claims between sessions".

- The claim moves with the handed work in one step: never held by both sessions, never by neither. Until the new session picks it up, the handoff itself holds the claim. An unclaimed handoff releases it when it is swept or cancelled.
- When the handed work is done or blocked, its outcome arrives as a note in the pane of the session that handed it over, even when that session was closed in between. Today the new session is only asked to send a message.

Done when tests cover the move, a handoff nobody picks up, and a report to a closed session, and it is released.
