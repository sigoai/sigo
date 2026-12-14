---
id: 0077
title: "Workspace Documents screen: Document tree, block editor, margin comments, revisions, and Bot Suggestions"
group: Workspaces (decided 2026-12-06)
date: 2026-12-06
---

# 0077 Workspace Documents screen: Document tree, block editor, margin comments, revisions, and Bot Suggestions

> 2026-12-06, owner-approved defaults for the `Documents` tab of a Workspace. Builds on [ADR-0034](../../adr/0034-board-docs-and-designs.md) and fills in the `Documents` card that [0076](./0076-workspace-top-bar-tasks-documents-designs.md) left as a placeholder. Drawn in the `DeskWorkspaceDocuments` board.
>
> 2026-12-14, revised in place to match [ADR-0069](../../adr/0069-documents-architecture.md): editing is live with carets and presence, the conflict dialog is withdrawn, sync status is always visible, the block set grows, mention chips and Backlinks are added, the tree gets a row context menu and Trash, comments survive deleted text as `Original text removed`, and Suggestions are applied per change. Each section names the ADR-0069 delivery stage that builds it: **M1** foundation, **M2** revisions and comments, **M3** Bot reading, Read receipts, and Suggestions.
>
> 2026-12-14, second revision: a sync failure no longer pauses editing (local-first); only a device that cannot save locally pauses it, in the new `save-error` state. Presence colors move to the `line-presence-*` tokens, and the Workspace bar gains an online `pending` label.

## Background

0076 gave a Workspace a top bar with `Tasks`, `Documents`, and `Designs` tabs and deferred the content of the `Documents` card. ADR-0069 fixed the architecture: live Tiptap and Yjs bodies with a stable id per block, the title as part of the shared body, a tree with unlimited depth and a 30-day Trash, comments and Suggestions kept outside the body, and JSON revisions. This decision turns that model into one screen.

## Decision

### Layout (M1)

- The `Documents` tab fills the Workspace card of [0070](./0070-workspace-main-area-card.md) with two columns: a **Document tree** on the left and the **editor** on the right, separated by a hairline.
- **Editor**: a centered column with a readable measure, the optional icon, a large title, then blocks. The card header holds the Document controls; the Task-only controls of 0076 do not appear on this tab.
- **Empty Workspace** (no Documents yet): the tree shows only `New Document` and `Trash`, and the editor area shows one sentence about what Documents are and who can see them (everyone in the Workspace edits them together; the Bots added to the Workspace read them), and a `New Document` button.

### Document tree (M1)

- About 240px, always visible (it does not collapse). Rows are nested Documents at **any depth**, indented 16px per level, with an expand arrow when a Document has children, its icon (or the document glyph when it has none), the title, and a `+` that appears on row hover, and stays on the open row, and adds a child Document. The open Document uses the flat selected fill of [0059](./0059-flat-selection-no-shadow.md). The top-bar primary button `New Document` ([0076](./0076-workspace-top-bar-tasks-documents-designs.md)) creates a top-level Document.
- **Drag to reorder**: dragging a row shows a line between siblings to reorder, or highlights a row to nest inside it. A move carries the whole subtree. A move that would put a Document inside its own subtree is refused.
- **Row context menu** (right click, or the `...` button that replaces the `+` on the row being acted on): `Rename`, `Add Document inside`, `Move to…`, `Copy link`, `Available offline` (a switch), and, after a separator, `Delete` in the danger color.
- `Delete` moves the Document and everything nested under it to **Trash** for 30 days, with no confirmation dialog; an undo toast names the Document and the number of nested Documents.
- The bottom of the tree holds `New Document` and `Trash`.

### Trash (M1)

- `Trash` opens a list in the editor area: each Deleted Document with its title, how many Documents went with it, who deleted it and when, and the days left. `Restore` appears only for the person who deleted it and the Workspace Owner; other members see `<name> or the Owner can restore` instead.
- Restoring brings back exactly what that deletion removed, under its former parent. When the former parent is gone, the Document returns at the top level and a toast says so: `Release checklist is back at the top level. Its former parent, Q4 launch, was deleted.`
- Nothing skips Trash. After 30 days the Document is purged.

### Editor (M1)

- **Title**: the first line of the shared body. Concurrent typing in the title merges like any other text; the tree, breadcrumb, search, and links show the title derived from it.
- **Icon**: optional, shown as a tile above the title and in the tree. There are no covers.
- **Blocks**: paragraph, headings 1-3, bulleted, numbered, and to-do lists, toggle, quote, callout, code with syntax highlighting (the `syntax-*` tokens), divider, image, and table. Table cells hold inline content only; cells never merge.
- **Mention chips**: inline links to a member (`@Mei`, in the accent color), a Task (status glyph, key and title, status), a Document (icon and title), or a Project (glyph and name). Titles and statuses stay live. A chip is a link, never an embedded editable object ([ADR-0034](../../adr/0034-board-docs-and-designs.md)).
- A **block handle** (a six-dot grip with a `+`) appears in the left gutter when the pointer is over a block. It drags to reorder and opens the block menu (turn into, duplicate, delete, comment).
- Typing `/` at the start of an empty block opens the **command menu**: the full block set grouped into `Text`, `Lists`, and `Blocks`, each row showing its Markdown shortcut where one exists (`#`, `##`, `###`, `-`, `1.`, `[]`, `>`, ` ``` `, `---`). It filters as the person types; `Esc` closes it.
- Typing `@` opens the **mention picker**: recent `People`, `Tasks`, `Documents`, and `Projects`, each with a secondary detail (role, status, or parent), filtering as the person types.
- Saving is automatic; the editor never shows a Save button.

### Live collaboration and sync status (M1)

- Editing is live for everyone. Other people's **carets and selections** show in their presence color with a name tag, and the Document header shows a **presence stack**: the avatars of everyone else in the Document, ringed in the same color. Presence colors are the `line-presence-1` to `line-presence-4` tokens, assigned in join order and reused after four; the name tag text is `fg-on-presence`, and a remote selection is a 24% wash of the color. `DeskTaskDetail` co-editing uses the same tokens.
- There is **no conflict dialog**: concurrent edits always merge, including edits to the same block.
- **Sync status is always visible** when the Document is not fully synced, using the Workspace bar's quiet label from [0124](./0124-tasks-first-release.md): `Offline · 3 changes pending` offline (`offline`), and `3 changes pending` while online changes wait to sync (the bar's `pending` variant). Offline, editing keeps working against the local copy, presence is hidden, and the tree lists only the Documents kept on the device, with a note: `Offline. Showing the Documents kept on this computer.` (`in this browser` on the Web). Partly downloaded Documents are hidden.
- A **sync failure is never silent, and it does not stop editing** (local-first): a banner sits above the title until the changes sync (`3 changes not synced`, `Keep editing. Changes are saved on this computer and sync when you retry.`, `in this browser` on the Web) with `Retry`, and the bar shows `3 changes pending`. The banner cannot be dismissed; the count follows the unsynced changes, and editing keeps saving locally. Presence is hidden until the Document reconnects.
- **Editing pauses only when the device cannot save either**, for example when browser storage is full: the banner reads `Changes cannot be saved`, `Editing is paused. Storage in this browser is full.` (`This computer is out of disk space.` on Desktop) with `Retry`, and the body dims and stays read-only until saving works again.
- `Available offline` in the row menu keeps a Document and the Documents nested under it on this device; recently opened Documents are kept too.

### Backlinks (M1)

- Below the last block, a **Backlinks** section lists the Documents, Tasks, and Projects that mention this Document: glyph or status, title, a one-line context excerpt, and the kind (`Task`, `Project`, `Document`). It is derived from mention chips and has no manual entries.

### Document header

- **Breadcrumb** (M1): parent Documents, then the open Document. The top-bar Workspace switcher already names the Workspace, so the breadcrumb starts below it.
- **Presence stack** (M1), described above.
- **Edited by M 5m ago** (M1): the avatar initial of the last editor and a relative time. In M3 it also opens the Document info popover.
- **`History`** (M2) opens the revision panel.
- **Comments** entry (M2): speech bubble with the count of open threads; toggles the right margin between the comment threads and the plain editor.

### Comments (M2)

- Comments sit in the **right margin** beside the block they anchor to. Each thread is a small card aligned to its block, with the replies below it and a reply field. The anchored text keeps a soft highlight while the thread is open.
- Threads are threaded and resolvable. Commenting does not need edit rights, so Guests comment.
- When the anchored text is deleted, the thread **stays open** with the label `Original text removed` and the struck-through quoted text, attached to its block or, if the block is gone, listed at the end of the Document. Threads are **never resolved automatically**.
- On a narrow window the margin collapses to a marker per thread that opens it in a popover. A comments panel lists every thread with a filter for resolved threads. Member mentions in comments notify through `Inbox`.

### Document revisions and history (M2)

- Revisions are numbered per Document and shown as `#12` (`r1`, `r2` are Task Delivery revisions). A revision closes after five minutes without edits, when everyone has left the Document, before a Suggestion is applied, and before a restore; it is attributed to every person and Bot who edited since the previous one. A revision can be named; a named revision shows its name in place of the summary.
- **`History`** opens a side panel on the right, replacing the comment margin while open. It lists revisions newest first: number, avatar, summary or name, the editors, and the time. Selecting a revision previews it read-only in the editor, with the changes against the current content highlighted, and a banner `Viewing #10` with `Back to current` and `Restore this revision`. Restoring writes the old content as a new revision; history is never rewritten.

### Bot Suggestions (M3)

- A pending Suggestion shows a **banner above the Document**, inside the editor column: the Bot's halftone avatar, `Iris suggested 3 changes`, the attribution `Iris, zio-314's Bot · based on #11 · 4m ago`, the count of stale changes, and `Dismiss all` and `Apply all`.
- Each change is **highlighted inline**: added text with the diff-added fill, removed text struck through with the diff-removed fill. Every change has its own `Dismiss` and `Apply` controls at the end of its block.
- When anyone edits text a change covers, that change becomes **stale**: its highlight fades, it reads `Stale · Mei edited this`, and it can only be dismissed. `Apply all` applies only the changes that are not stale. Pending Suggestions never overlap.
- Owners and Members apply or dismiss. Applying closes a revision first, then writes one change attributed to the Bot, its owner, and the member who applied it.
- **Bots never edit directly.** There is no Bot caret and no Bot change without a member applying it.

### Read receipts and Document info (M3)

- The Document info popover (opened from `Edited by`) shows the creator, the last editor, the revision count, and the **Read receipts**: which Bots read which revision, for example `Iris read #11` and `Ada read #9`. It is small and secondary: it is not in the Document body and carries no badge.
- A receipt on an older revision than the current one reads `read #9, 2 revisions ago`, so a member can tell a Bot worked from stale content.

### Scope

- Desktop and Web only, running the same code. Mobile Documents are decided later.
- Documents and Designs stay separate systems ([ADR-0034](../../adr/0034-board-docs-and-designs.md)); the `Designs` tab is decided with its own screen.
- Out of scope: covers, embeds other than images, merged table cells, import and export, Document-level permissions, and a human suggesting mode (ADR-0069 stage 4).

## Consequences

- Board `DeskWorkspaceDocuments` has the states `empty`, `editing` (remote carets, a remote selection, presence, chips), `slash`, `mention`, `tree-menu`, `offline`, `sync-error` (editing continues), `save-error` (editing paused), `trash` (with the restore notice), `backlinks` (M1); `comments` and `history` (M2); `suggestion` and `info` (M3). The `conflict` state is removed. The top bar comes from the shared `DeskWorkspaceBar` component: its `offline` prop draws `Offline · N changes pending`, and its `pending` prop draws `N changes pending` while online (`sync-error`, `save-error`).
- The `Documents` placeholder in `DeskTaskList` (`tab=documents`) stays as a placeholder; the real screen lives in `DeskWorkspaceDocuments`.
- Presence colors are the `line-presence-*` and `fg-on-presence` tokens in `packages/design-tokens`.
- Open: the `Designs` tab and mobile Documents.
