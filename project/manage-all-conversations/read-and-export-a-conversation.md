# Read and export a conversation

## Goal

Issue #55. Needs the list.

- Any stored conversation opens from the list as readable text, one block per turn, without being resumed.
- Kept: what was said, and one line per tool call. Thinking, tool output and agents' messages are left out unless switched on. System reminders are always left out.
- It exports to a file the person picks, with the summary and the check once those exist.
- Turning a transcript into text is a part of its own, since the summaries use it too.

Done when a long conversation opens without holding up the editor, tests cover the rendering and a transcript with unreadable lines, and it is released.
