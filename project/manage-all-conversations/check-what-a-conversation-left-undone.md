# Check what a conversation left undone

## Goal

Issue #51, which holds the retired tool's prompts and its list of read-only tools. Needs "Summarize a stored conversation".

- Each outstanding item of the summary is checked against the project: done, still open or cannot tell, with the path, line or commit that shows it.
- The list shows the verdict beside the conversation: safe to delete, still open or unclear. A reply that cannot be read counts as unclear.
- The check can only read. It never edits anything and never deletes the conversation.
- It runs only when asked, is marked out of date once the conversation has grown, and can be redone. The prompt can be changed, with a way back to the default.
- When the project's folder is gone, it says so.

Done when tests with a stand-in model cover each verdict, an unreadable reply and a missing folder, one real conversation was checked, and it is released.
