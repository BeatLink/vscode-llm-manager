# Manage conversations in Antigravity

## Goal

Part of issue #54. Needs the list, and comes after "Check what a conversation left undone".

- The LLM Manager page in Antigravity has the same list, search, reading, export and delete, for Antigravity's own conversations.
- Antigravity keeps these differently: the list comes from `~/.gemini/antigravity/conversation_summaries.db` (title, preview, workspace, step count, last change), not from Claude Code's transcripts. The database is only read. Its format is internal to Antigravity, so an unknown one shows a clear message, not an empty list.
- Delete goes through Antigravity's own service, as the pane's Delete does now.
- What Antigravity has no counterpart for is left out of the page, not shown as broken.

Check first: how to read the text of a conversation that is not open, and whether the plugin can run a model there. Without that, summaries and checks stay in the VS Code extension only.

Done when tests cover the reading and an unknown database format, it was seen working in Antigravity, and it is released.
