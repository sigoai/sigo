---
id: 0078
title: "Workspace Designs screen: Design list, Frame canvas, Frame comments, revisions, and Bot Suggestions"
group: Workspaces (decided 2026-12-06)
date: 2026-12-06
---

# 0078 Workspace Designs screen: Design list, Frame canvas, Frame comments, revisions, and Bot Suggestions

> 2026-12-06, owner-approved structure with defaults for the rest. Builds on [ADR-0034](../../adr/0034-board-docs-and-designs.md) and fills in the `Designs` card that [0076](./0076-workspace-top-bar-tasks-documents-designs.md) left as a placeholder. Mirrors [0077](./0077-workspace-documents-screen.md) for revisions, comments, and Suggestions. Drawn in the `DeskWorkspaceDesigns` board.

## Background

ADR-0034 fixed the data model: a Design is a flat list item made of **Frames**, saved as numbered Design revisions, with comments anchored to a Frame and Bot output arriving as Suggestions. The open question was whether a Workspace has one canvas or many. The owner chose three levels: a Workspace holds many **Designs**, a Design is one canvas, and a canvas holds many **Frames**.

## Decision

### Structure

- A Workspace holds many Designs (a flat list, no folders). A Design is **one canvas** with its own Frames, revision history, comment threads, and Bot read scope.
- Why not one canvas per Workspace: a single history would mix unrelated work, a Task could only pin the whole Workspace as evidence, a Bot would read everything every time, and a member could not delete one body of work and restore it.
- UI copy says `Design` and `Frame`. It never says `artboard`, `board`, or `file`, so a Design never reads as a Workspace ([ADR-0034](../../adr/0034-board-docs-and-designs.md)).

### Design list

- The `Designs` tab opens a **grid of Design cards** inside the Workspace card of [0070](./0070-workspace-main-area-card.md). The card header has the title `Designs`, the count, and a sort control (`Last edited`, `Name`). The top-bar primary button `New Design` ([0076](./0076-workspace-top-bar-tasks-documents-designs.md)) creates a Design and opens its canvas.
- A card has a thumbnail of the first Frames, the title, `N Frames`, and `Edited by M 5m ago`. A pending Bot Suggestion shows a small `Suggestion` pill on the card.
- **Empty Workspace**: one sentence on what Designs are and who can see them (every Workspace member and the Bots added to the Workspace), a `New Design` button, and a second line that a Bot can generate the first one.

### Canvas

- Opening a Design shows its **canvas** in the card: an unbounded pan and zoom surface on a faint dot grid, with Frames laid out on it. The card header holds the breadcrumb (`Designs` / the Design title), `Edited by`, `History`, and the comments entry, like a Document header.
- Opening a Design **fits all Frames** in the visible canvas (the same as `Fit`). Opening the comments or History panel narrows the canvas, so the fit scale shrinks with it.
- Each **Frame** shows a label above it: name and size (`Cart  1280 x 800`). A Frame renders its HTML in a sandbox ([ADR-0034](../../adr/0034-board-docs-and-designs.md)), so the canvas shows the Frame's content but is never interactive inside it.
- Selecting a Frame draws an accent outline and shows a `...` button at the right end of its label. Dragging moves it; the label menu (`...`) offers `Rename`, `Duplicate`, `Delete`, and `Comment`. A bottom-center toolbar holds zoom out, the zoom percent, zoom in, `Fit`, and `Add Frame`.
- Manual editing is limited to what ADR-0034 allows: text and style properties of existing elements, and adding, removing, and reordering Frames. There is no drawing or vector tool. Generation is the main path: `Ask a Bot` in the toolbar opens the Bot picker and a prompt, and the result arrives as a Suggestion.

### Design info and read receipts

- `Edited by` opens a small info popover with the creator, the last editor, the revision count, and the **Read receipts**: which Bots read which revision, for example `Iris read #14` and `Ada read #11, 3 revisions ago`. It is secondary and carries no badge, as in [0077](./0077-workspace-documents-screen.md).

### Comments

- Comments anchor to a **Frame** (never to a point or an element), per ADR-0034. A Frame with open threads shows a numbered pin at its top-right corner.
- The comments entry in the header toggles a **right panel** of threads, grouped by Frame, each with replies and a reply field. Selecting a thread selects its Frame and scrolls it into view. Threads are resolvable.
- A thread whose Frame changed after it was written shows `Edited since` with the revision it was written at, like [0077](./0077-workspace-documents-screen.md).

### Design revisions, history, and conflicts

- Revisions are numbered per Design and shown as `#12`, attributed to the author with a time. **`History`** opens a right panel that replaces the comments panel while open. Selecting a revision previews the whole canvas read-only with a banner `Viewing #9` and the actions `Back to current` and `Restore this revision` (creates a new revision, never rewrites history).
- Saves that touch **different Frames** merge silently. Two saves that change the **same Frame** open the same `Conflicting edit` dialog as Documents, here showing both versions of the Frame as thumbnails with `Keep mine` and `Keep theirs`. This dialog is specified in 0077 and is not redrawn.

### Bot Suggestions

- A pending Suggestion shows a **banner at the top of the canvas** with the Bot's halftone avatar, `Iris suggested 2 changes`, the attribution, `Dismiss`, and `Apply`, the same as Documents.
- On the canvas a **changed Frame** carries a `Changed` badge and a diff-added outline, and a **new Frame** is drawn with a dashed outline and a `New` badge. A removed Frame shows a diff-removed outline and a `Removed` badge. Nothing in the Frame HTML is diffed line by line.
- Any member can `Apply` or `Dismiss`. Applying creates a revision attributed to the Bot and the member who applied it. **Bots never edit directly**: there is no Bot cursor and no Bot-authored save without a member applying it.

### Scope

- Desktop and Web only. Mobile Designs are decided later.
- Out of scope: interactive prototypes, free drawing, a vector editor, realtime cursors, element-level comments, and Design-level permissions.

## Consequences

- New board `DeskWorkspaceDesigns` with states `empty`, `list`, `canvas`, `comments`, `history`, `suggestion`, `info` (the Design info popover), and `menu` (the Frame label menu). The top bar comes from the shared `DeskWorkspaceBar` with `tab=designs`.
- The `Designs` placeholder in `DeskTaskList` (`tab=designs`) stays; the real screen lives in `DeskWorkspaceDesigns`.
- Open: the Frame rename flow, the Design card context menu (rename, delete, restore within 7 days), the `Ask a Bot` prompt flow, the element-property inspector, attaching a Design revision to a Task as published evidence (the picker belongs to the Task screens), and mobile.
