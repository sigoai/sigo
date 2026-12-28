---
id: 0223
title: "A notice of the window is one light line, and can be closed by hand"
group: Main window (decided 2026-12-28)
date: 2026-12-28
---

# 0223 A notice of the window is one light line, and can be closed by hand

> 2026-12-28, decided by the owner on a comparison of three looks. Rule: [M8](../rules/main-window.md). Board: [MainUndoClose](../MainUndoClose.dc.html).

## Background

The notice with `Undo` had the border and the shadow of a menu, and a filled button. The card at the bottom of a chat, the newest part of the window, has a hairline and a light shadow. The notice also stayed for its full 5 seconds: nothing could close it.

## Decision

- **One line is a capsule** of 36px: the sentence, the button as text with its key, and a close button. A line that explains it makes it a card with the corners of the chat card.
- **The line and the shadow are those of the chat card.** No button in it is filled.
- **What leaves by itself has a close button.** What stays as long as it is true, such as a lost connection, has none.
- **Closing the notice of a close ends the programs at once.** It is the end of the notice, as after 5 seconds ([0184](./0184-closing-ends-and-agents-are-deleted.md)).
- **A notice of an answer that can still be taken back has only `Undo`** (rule A12). A close button would not say whether the answer is sent.

Desktop had it first. Web follows since the same day, on the word of the owner to make both the same:

- The notice of a close stands at the bottom center of the page, above a message field, as on Desktop.
- What an action reports elsewhere on Web stays a stack in the corner, clear of an open side card ([0137](./0137-bot-home-card-and-settings-forms.md)): several can be there at once. Only the look is the one of this decision, without a mark or a color for success and failure. The sentence says it.

## Rejected alternatives

- **The size and the filled button of before, in the frame of the chat card.** Two shapes inside each other for one short sentence.
- **A close button on what stays.** It would hide a problem that is still there.
