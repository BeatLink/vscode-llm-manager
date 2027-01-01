# Save to the pane before every compaction

## Goal

Issue #40. Since 0.66.0 a save turn runs at 150k tokens, but only with Auto-compact on, which is off by default.

- A compaction from the Compact button, a typed `/compact` or Claude Code itself is preceded by a save turn too. Where it cannot wait, the save turn runs right after it.
- The compaction's instructions say that the pane is the record.
- No save turn when nothing happened since the last one.
- Auto-compact stays off by default.

Check first: whether the plugin's hook can hold back a compaction in the editor.

Done when tests cover each way a compaction starts, one of each was seen working in the editor, and it is released.
