# Row actions and a close-out check

## Goal

Issue #32. Filing open tasks as issues at Finalize and keeping notes in `project/notes/` exist already.

- A note or task row in the pane has two actions: save it to `project/notes/`, and open it as a GitHub issue. A row that was saved or filed shows it.
- When the person presses Finalize, the plugin itself lists what is left of the session: open tasks, unsaved notes, and worktrees and branches not landed or removed. Each has its actions and a "not needed" choice. Today the prompt asks Claude to look for these.
- The text that is saved or filed is public when the repository is, so the person sees it first.

Done when tests with a stand-in `gh` cover both actions and the list, the actions work in the pane and the VS Code view, and it is released.
