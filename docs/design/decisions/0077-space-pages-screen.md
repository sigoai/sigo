---
id: 0077
title: "Space Pages screen: page tree, block editor, margin comments, revisions, and Bot Suggestions"
group: Spaces (decided 2026-12-06)
date: 2026-12-06
---

# 0077 Space Pages screen: page tree, block editor, margin comments, revisions, and Bot Suggestions

> 2026-12-06, owner-approved defaults for the `Pages` tab of a Space. Builds on [ADR-0034](../../adr/0034-board-docs-and-designs.md) (read "Board" as Space and "Doc" as Page, per [ADR-0035](../../adr/0035-space-and-project-terminology.md)) and fills in the `Pages` card that [0076](./0076-space-top-bar-tasks-pages-designs.md) left as a placeholder. Drawn in the `DeskSpacePages` board.

## Background

0076 gave a Space a top bar with `Tasks`, `Pages`, and `Designs` tabs and deferred the content of the `Pages` card. ADR-0034 fixed the data model: Pages are nestable lists of blocks, edits are asynchronous, every save is a numbered Page revision, concurrent edits to one block conflict, comments anchor to blocks, and Bots read Pages and propose Suggestions instead of editing. This decision turns that model into one screen.

## Decision

### Layout

- The `Pages` tab fills the Space card of [0070](./0070-board-main-area-card.md) with two columns: a **page tree** on the left and the **editor** on the right, separated by a hairline.
- **Page tree**: about 240px, always visible (it does not collapse). Rows are nested Pages with an expand arrow when a Page has children, a document glyph, the title, and a `+` that appears on row hover, and stays on the open row, and adds a child Page. The open Page uses the flat selected fill of [0059](./0059-flat-selection-no-shadow.md). `New Page` sits at the bottom of the tree. The top-bar primary button `New Page` ([0076](./0076-space-top-bar-tasks-pages-designs.md)) creates a top-level Page.
- **Editor**: a centered column with a readable measure, a large title, then blocks. The card header holds the page controls; the Task-only controls of 0076 do not appear on this tab.
- **Empty Space** (no Pages yet): the tree shows only `New Page`, and the editor area shows one sentence about what Pages are, who can see them (every Space member and the Bots added to the Space), and a `New Page` button.

### Editor

- **Blocks**: paragraph, heading, list (bulleted and numbered), to-do, code, and quote. No tables or embeds yet. Linking to a Task or a Design is a text link, never an embedded object ([ADR-0034](../../adr/0034-board-docs-and-designs.md)).
- A **block handle** (a six-dot grip with a `+`) appears in the left gutter when the pointer is over a block. It drags to reorder and opens the block menu (turn into, duplicate, delete, comment).
- Typing `/` at the start of an empty block opens the **command menu**: a popover that lists the six block types with a one-line hint each and filters as the person types. `Esc` closes it.
- Saving is automatic. Each save is a Page revision ([ADR-0034](../../adr/0034-board-docs-and-designs.md)); the editor never shows a Save button.

### Page header

- **Breadcrumb**: parent Pages, then the open Page, as links. The top-bar Space switcher already names the Space, so the breadcrumb starts below it.
- **Edited by M 5m ago**: the avatar initial of the last editor and a relative time. It is the entry to the page info popover (below).
- **`History`** button opens the revision panel.
- **Comments** entry (speech bubble with the count of open threads) toggles the right margin between the comment threads and the plain editor.

### Comments

- Comments sit in the **right margin** beside the block they anchor to, not in a bottom drawer. Each thread is a small card aligned to its block, with the replies below it and a reply field.
- Threads are threaded and resolvable. The anchored text keeps a soft highlight while the thread is open.
- When the anchored block changed after the thread was written, the thread shows `Edited since` with the revision number it was written at ([ADR-0034](../../adr/0034-board-docs-and-designs.md)). The thread stays readable and anchored to the same block.
- On a narrow window the margin collapses to a numbered marker per block that opens the thread in a popover.

### Page revisions, history, and conflicts

- Revisions are numbered per Page (`r1`, `r2` are reserved for Task Delivery revisions, so Page revisions are shown as `#12`) and attributed to the author, with a time.
- **`History`** opens a side panel on the right, replacing the comment margin while open. It lists revisions newest first: number, author avatar and name, time, and a one-line summary such as `Edited 2 blocks`. Selecting a revision previews it read-only in the editor with a banner `Viewing #9`. `Restore this revision` creates a new revision with that content; it never rewrites history.
- A save names the revision it was based on. Edits to **different blocks merge silently**.
- Edits to the **same block** open a **conflict dialog** for the author whose save arrives second. It names the block, shows `Keep mine` and `Keep theirs` side by side with the other author and time, and offers exactly those two actions. Nothing is overwritten before the choice, and the choice becomes a new revision.

### Bot Suggestions

- A pending Suggestion shows a **banner above the page**, inside the editor column: the Bot's halftone avatar, text like `Iris suggested 3 changes`, the attribution `Iris (zio-314's Bot)`, and the buttons `Apply` and `Dismiss`.
- Changed blocks are **highlighted inline**: added text with the diff-added fill, removed text struck through with the diff-removed fill, so a member sees the proposal in context.
- Any member can `Apply` or `Dismiss`. Applying creates a revision attributed to the Bot and the member who applied it. A Suggestion based on an older revision that conflicts with later edits turns into the normal conflict flow.
- **Bots never edit directly.** There is no Bot cursor and no Bot-authored save without a member applying it.

### Read receipts and page info

- The page info popover (opened from `Edited by`) shows the creator, the last editor, the revision count, and the **Read receipts**: which Bots read which revision, for example `Iris read #11` and `Ada read #9`. It is small and secondary: it is not in the page body and carries no badge.
- A receipt on an older revision than the current one reads `Iris read #9 (2 revisions ago)`, so a member can tell a Bot worked from stale content.

### Scope

- Desktop and Web only. Mobile Pages are decided later.
- Pages and Designs stay separate systems ([ADR-0034](../../adr/0034-board-docs-and-designs.md)); the `Designs` tab is decided with its own screen.
- Out of scope: tables, embeds, import and export, realtime cursors, and Page-level permissions.

## Consequences

- New board `DeskSpacePages` with states `empty`, `editing`, `slash`, `comments`, `history`, `conflict`, and `suggestion`, and `info` (the page info popover). The top bar comes from the shared `DeskSpaceBar` component extracted in the same change; `DeskTaskList` and `DeskTaskDetail` import it instead of carrying copies.
- The `Pages` placeholder in `DeskTaskList` (`tab=pages`) stays as a placeholder; the real screen lives in `DeskSpacePages`.
- GLOSSARY: the `Page revision` entry should say how a revision is written in the UI (`#12`) so it is not confused with Task Delivery revisions (`r1`, `r2`). Not changed here.
- Open: the Page row context menu (rename, move, delete, restore within 7 days), the `Designs` tab, mobile, and mentions in comments.
