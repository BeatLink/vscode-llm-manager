# A wider sweep, by kind and with sizes

## Goal

Issue #53. Needs nothing else.

- `/sweep` also finds transcripts without any user or assistant message, project folders that hold nothing at all, and records in `~/.claude/sessions/` whose process is gone, with their `.key` file.
- It lists each kind with its count and size before anything is removed, and one kind can be removed without the others. Only `/sweep remove` removes.
- Empty transcripts go to the trash.
- Left alone: a project folder with anything in it, such as `memory/`; a transcript written to in the last few minutes or whose session is running; a record whose process id and start time both match a running process.

Done when tests cover each kind and each thing that is left alone, and it is released.
