# Manage all conversations

The person can find, read, judge and clean up any stored conversation, not only the one in front of them. This comes first among the deliverables.

## Done when

- Any stored conversation can be found, read, exported, summarized and checked from one list.
- It can be deleted from the list, the pane, its tab or `/delete`, with the same choices everywhere.
- `/sweep` clears everything that deleted and dead sessions leave behind.

## Order

1. List and search all conversations (#48)
2. Read and export a conversation (#55)
3. Summarize a stored conversation (#50)
4. Check what a conversation left undone (#51)
5. Manage conversations in Antigravity (#54)

Each of the first four needs the one before it, and the fifth brings them to Antigravity. Three stand apart and can be done at any time: the wider sweep (#53), the choices at delete (#56), and after those the delete button on the tab (#57).

It is built for two places: the VS Code extension, for Claude Code's conversations, and the Antigravity plugin, for its own. There is no command line.
