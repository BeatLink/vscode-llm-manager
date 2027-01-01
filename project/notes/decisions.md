# Decisions made

## Restore publishing to Open VSX

Publishing was refused for 0.67.0 to 0.70.0, all on 2027-01-01, with a message that the publisher agreement is not signed. The last version there is 0.66.0.

Answer (2027-01-01): The agreement is signed; the fault is on the side of Open VSX. The Eclipse Foundation took services offline from 2026-12-31 to 2027-01-04 as a security precaution, and Open VSX has paused publishing (EclipseFdn/open-vsx.org#18256, eclipsestatus.io). Nothing to fix here. The releases missed in the meantime have to be published by running the workflow by hand.

## Close the issues of the removed agent design

Issues #18 and #30 to #41 were written for the design removed in 0.69.0 and link to a deleted document.

- Built, or mostly: #9, #30, #32. Redundant without the design: #18, #31, #37.
- Not built, or only partly, and possibly still useful: #33, #34, #35, #38.
- Useful without the design: #36, #39, #40, #41.

Recommended: close the first six, and keep the other eight, rewritten to stand alone. Alternatives: close #33, #34, #35 and #38 too, close all fourteen, or leave them.

Answer (2027-01-01): #34 is dropped. #33 is to be built. #38 becomes tool calls that the main session makes, for the landing script and the start script alike. What is mostly built gets finished: #30, #32, #35 and #40. What is redundant is removed: #18, #31 and #37; #9 exists already. #36, #39 and #41 stay as ideas. #36 changes: the person can pass their word from one session to another, and the receiver checks that it is the person's.

## Choose the first deliverable

Recommended: managing all conversations, starting with the list and search (#48), since most of the other open issues build on it. Alternatives: notifications and live job output (#39, #41), or none yet.

Answer (2027-01-01): Managing all conversations, starting with the list and search (#48).

## A command line for conversations, beside the view

Issue #54 asks for managing conversations without starting a Claude Code session. The list in the extension does that already, but it needs the editor.

Recommended: the view only, and close #54 when the list is released. Alternative: a small command line too (list, delete, trash and sweep, with JSON output), for scripts and for use without the editor; it is one more interface to maintain.

Answer (2027-01-01): No command line. The list is in the VS Code extension for Claude Code's conversations, and in the Antigravity plugin for Antigravity's. #54 closes when both are released.
