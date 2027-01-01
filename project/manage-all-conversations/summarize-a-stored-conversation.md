# Summarize a stored conversation

## Goal

Issue #50, which holds the retired tool's prompt and limits. Needs the list, and the text from "Read and export a conversation".

- A row in the list summarizes its conversation without resuming it: what it was about, what was done, and what is outstanding.
- The summary is kept and shown in the list, is marked out of date once the conversation has grown, can be redone, and goes when the conversation is deleted.
- It uses the person's usage, so it runs only when asked, never by itself.
- The prompt and the model can be changed in the settings, with a way back to the default, or for one run.

Check first: whether a headless `claude -p` is safe for the saved panes, which it once pushed out of the store, and that the run does not show up as a conversation itself. If it is not, find another way to call the model before building.

Done when tests with a stand-in model cover a summary, an outdated one and a failed run, one real conversation was summarized, and it is released.
