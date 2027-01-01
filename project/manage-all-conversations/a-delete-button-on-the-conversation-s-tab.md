# A delete button on the conversation's tab

## Goal

Issue #57, which says how the retired extension found a tab and its conversation. Best after "Choices when deleting a conversation", whose dialog it shows.

- **Delete This Conversation** is in the title bar of a Claude Code tab, in its right-click menu and in the command palette.
- It asks first, and uses the same delete script as the pane.
- When it cannot tell for certain which conversation a tab holds, as with two tabs of the same label or one without a title, it deletes nothing and says why.

Done when tests cover finding the conversation, the uncertain cases included, it was seen working in VSCodium from all three places, and it is released.
