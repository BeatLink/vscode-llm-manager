# Agent run notes always say how the run ended

## Goal

Issue #30. An agent's run already leaves a note with its model, status, tokens and report. The note is completed only when the agent reports.

- A run that is stopped, killed or fails gets that status on its note, with whatever text arrived. No note stays on "running" after its run is over, also after the session is restarted.
- A report that is empty or cut off is marked so on the note, and the main session is told.
- The token figure is that of the whole run.

Check first: whether the plugin is told that a run was killed or failed.

Done when tests cover a good report, an empty one, a stopped run and a restart, and it is released.
