---
id: 0077
title: "Workspace Documents screen: Document tree, block editor, margin comments, revisions, and Bot Suggestions"
group: Workspaces (decided 2026-12-06)
date: 2026-12-06
---

# 0077 Workspace Documents screen: Document tree, block editor, margin comments, revisions, and Bot Suggestions

> Revised by [ADR-0069](../../adr/0069-documents-architecture.md): editing is live with carets and presence, the conflict dialog is withdrawn, the block set grows, comments survive deleted text as `Original text removed`, and Suggestions are applied per change. Update this decision and the board before building each stage.

> 2026-12-06, owner-approved defaults for the `Documents` tab of a Workspace. Builds on [ADR-0034](../../adr/0034-board-docs-and-designs.md) and fills in the `Documents` card that [0076](./0076-workspace-top-bar-tasks-documents-designs.md) left as a placeholder. Drawn in the `DeskWorkspaceDocuments` board.

## Background

0076 gave a Workspace a top bar with `Tasks`, `Documents`, and `Designs` tabs and deferred the content of the `Documents` card. ADR-0034 fixed the data model: Documents are nestable lists of blocks, edits are asynchronous, every save is a numbered Document revision, concurrent edits to one block conflict, comments anchor to blocks, and Bots read Documents and propose Suggestions instead of editing. This decision turns that model into one screen.

## Decision

### Layout

- The `Documents` tab fills the Workspace card of [0070](./0070-workspace-main-area-card.md) with two columns: a **Document tree** on the left and the **editor** on the right, separated by a hairline.
- **Document tree**: about 240px, always visible (it does not collapse). Rows are nested Documents with an expand arrow when a Document has children, a document glyph, the title, and a `+` that appears on row hover, and stays on the open row, and adds a child Document. The open Document uses the flat selected fill of [0059](./0059-flat-selection-no-shadow.md). `New Document` sits at the bottom of the tree. The top-bar primary button `New Document` ([0076](./0076-workspace-top-bar-tasks-documents-designs.md)) creates a top-level Document.
- **Editor**: a centered column with a readable measure, a large title, then blocks. The card header holds the Document controls; the Task-only controls of 0076 do not appear on this tab.
- **Empty Workspace** (no Documents yet): the tree shows only `New Document`, and the editor area shows one sentence about what Documents are, who can see them (every Workspace member and the Bots added to the Workspace), and a `New Document` button.

### Editor

- **Blocks**: paragraph, heading, list (bulleted and numbered), to-do, code, and quote. No tables or embeds yet. Linking to a Task or a Design is a text link, never an embedded object ([ADR-0034](../../adr/0034-board-docs-and-designs.md)).
- A **block handle** (a six-dot grip with a `+`) appears in the left gutter when the pointer is over a block. It drags to reorder and opens the block menu (turn into, duplicate, delete, comment).
- Typing `/` at the start of an empty block opens the **command menu**: a popover that lists the six block types with a one-line hint each and filters as the person types. `Esc` closes it.
- Saving is automatic. Each save is a Document revision ([ADR-0034](../../adr/0034-board-docs-and-designs.md)); the editor never shows a Save button.

### Document header

- **Breadcrumb**: parent Documents, then the open Document, as links. The top-bar Workspace switcher already names the Workspace, so the breadcrumb starts below it.
- **Edited by M 5m ago**: the avatar initial of the last editor and a relative time. It is the entry to the Document info popover (below).
- **`History`** button opens the revision panel.
- **Comments** entry (speech bubble with the count of open threads) toggles the right margin between the comment threads and the plain editor.

### Comments

- Comments sit in the **right margin** beside the block they anchor to, not in a bottom drawer. Each thread is a small card aligned to its block, with the replies below it and a reply field.
- Threads are threaded and resolvable. The anchored text keeps a soft highlight while the thread is open.
- When the anchored block changed after the thread was written, the thread shows `Edited since` with the revision number it was written at ([ADR-0034](../../adr/0034-board-docs-and-designs.md)). The thread stays readable and anchored to the same block.
- On a narrow window the margin collapses to a numbered marker per block that opens the thread in a popover.

### Document revisions, history, and conflicts

- Revisions are numbered per Document (`r1`, `r2` are reserved for Task Delivery revisions, so Document revisions are shown as `#12`) and attributed to the author, with a time.
- **`History`** opens a side panel on the right, replacing the comment margin while open. It lists revisions newest first: number, author avatar and name, time, and a one-line summary such as `Edited 2 blocks`. Selecting a revision previews it read-only in the editor with a banner `Viewing #9`. `Restore this revision` creates a new revision with that content; it never rewrites history.
- A save names the revision it was based on. Edits to **different blocks merge silently**.
- Edits to the **same block** open a **conflict dialog** for the author whose save arrives second. It names the block, shows `Keep mine` and `Keep theirs` side by side with the other author and time, and offers exactly those two actions. Nothing is overwritten before the choice, and the choice becomes a new revision.

### Bot Suggestions

- A pending Suggestion shows a **banner above the Document**, inside the editor column: the Bot's halftone avatar, text like `Iris suggested 3 changes`, the attribution `Iris (zio-314's Bot)`, and the buttons `Apply` and `Dismiss`.
- Changed blocks are **highlighted inline**: added text with the diff-added fill, removed text struck through with the diff-removed fill, so a member sees the proposal in context.
- Any member can `Apply` or `Dismiss`. Applying creates a revision attributed to the Bot and the member who applied it. A Suggestion based on an older revision that conflicts with later edits turns into the normal conflict flow.
- **Bots never edit directly.** There is no Bot cursor and no Bot-authored save without a member applying it.

### Read receipts and Document info

- The Document info popover (opened from `Edited by`) shows the creator, the last editor, the revision count, and the **Read receipts**: which Bots read which revision, for example `Iris read #11` and `Ada read #9`. It is small and secondary: it is not in the Document body and carries no badge.
- A receipt on an older revision than the current one reads `Iris read #9 (2 revisions ago)`, so a member can tell a Bot worked from stale content.

### Scope

- Desktop and Web only. Mobile Documents are decided later.
- Documents and Designs stay separate systems ([ADR-0034](../../adr/0034-board-docs-and-designs.md)); the `Designs` tab is decided with its own screen.
- Out of scope: tables, embeds, import and export, realtime cursors, and Document-level permissions.

## Consequences

- New board `DeskWorkspaceDocuments` with states `empty`, `editing`, `slash`, `comments`, `history`, `conflict`, and `suggestion`, and `info` (the Document info popover). The top bar comes from the shared `DeskWorkspaceBar` component extracted in the same change; `DeskTaskList` and `DeskTaskDetail` import it instead of carrying copies.
- The `Documents` placeholder in `DeskTaskList` (`tab=documents`) stays as a placeholder; the real screen lives in `DeskWorkspaceDocuments`.
- GLOSSARY: the `Document revision` entry should say how a revision is written in the UI (`#12`) so it is not confused with Task Delivery revisions (`r1`, `r2`). Not changed here.
- Open: the Document row context menu (rename, move, delete, restore within 7 days), the `Designs` tab, mobile, and mentions in comments.
