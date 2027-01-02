---
id: 0124
title: "Tasks first release: instant local edits, pending numbers, undo, offline writes, and what ships first"
group: Workspaces (decided 2026-12-11)
date: 2026-12-11
---

# 0124 Tasks first release: instant local edits, pending numbers, undo, offline writes, and what ships first

> Partly superseded by [0130](./0130-command-palette-states.md) and [ADR-0065](../../adr/0065-command-registry-and-command-palette.md) (2026-12-13): `⌘K` opens the root Command palette everywhere, Workspaces included, with no Workspace-only Task search, Tasks scope, or Workspace badge; Tasks of the open Workspace only rank higher, and `#` or the Tasks Scope narrows to Tasks.

> 2026-12-11, decided by the owner. Builds on [ADR-0059](../../adr/0059-local-first-workspace-sync.md). Revises [0071](./0071-workspace-statuses-linear-categories.md) and [0072](./0072-task-properties-relations-subtasks.md) where noted.

## Background

Decisions 0065-0075 describe the full Task surface. This decision fixes what ships first, on which platforms, and the interaction details that a local-first replica makes possible and that earlier decisions left open.

## Decision

### Scope

- **First release, Web and Desktop**: create, edit, delete, and restore Tasks; `PAY-41` numbers that keep resolving under former keys; the default statuses and categories from 0071 (no custom statuses yet); Priority, Task owner, Due date; markdown description with a checklist; the List layout grouped by category with Completed and Canceled folded; `My tasks` / `All tasks`; filters for Status, Priority, Owner, Due date; New Task; Task detail with the description, an Activity of system lines, and the property column; Task search in the command menu; keyboard `C`, `S`, `P`, `A`, `Shift D`, `⌘K`, `⌘Z`.
- **Later releases, in order**: Mobile; Labels; Kanban and display options; comments, mentions, and subscriptions; Tasks in `Inbox`; relations and sub-tasks; Projects ([0123](./0123-projects.md)); custom statuses; bulk edit; delegation, execution, and review.

### Instant edits and undo

- Every change shows in the same frame it is made. No spinner ever appears on a property, row, or button for a Task write.
- Property changes, moves between statuses, and deletion show a toast with `Undo`; `⌘Z` undoes the last Task change made in this window. While the description editor has focus, `⌘Z` and `⇧⌘Z` undo and redo only my own edits to the description, never other people's.
- A write the service later rejects reverts in place and shows a toast naming why ("PAY-41 was deleted by Mei"). Rejections never open a dialog.

### New Task

- `C` anywhere in a Workspace, or `New Task`, opens the dialog with focus in the title. `⌘Enter` creates. A `Create more` switch keeps the dialog open and clears it after each create.
- The dialog keeps an unsent draft per Workspace on this device; closing and reopening restores it, and `Discard` clears it.
- A new Task appears in the list at once with a pending number (`PAY-…`, muted); the real number replaces it when the service confirms. Copying a link or ID waits for the number.

### Description

- Edited in place with a rich editor and edited live together ([ADR-0060](../../adr/0060-yjs-collaborative-rich-text-in-room-objects.md)): other people's carets and selections show with their names, checklists toggle with a click, `/` inserts blocks, pasted images upload as Workspace data. Bots read the markdown form ([0075](./0075-task-description-no-acceptance-field.md)).
- Saves are automatic and edits never conflict; offline edits merge on reconnect. A version closes after five idle minutes, after 30 minutes of continuous editing, when everyone leaves, before a restore or when someone names Now. It lists everyone who edited the description in that span ([ADR-0121](../../adr/0121-document-revisions.md)).

### Status moves before review exists

- Until delivery and review ship, every status is reachable from the status menu by hand. Moving to `Done` by hand records "marked accepted without review", as in 0071.

### Task owner and roles

- The owner picker lists the Workspace Owner and Members, never Guests.
- When a Task owner leaves or is removed, their Tasks become unassigned and the timeline records "Owner cleared: Leen left the Workspace".
- Guests see every property as plain text with no pickers, no hover affordance, and no disabled controls.

### Deleting and restoring

- Deleted Tasks keep their number. The person who deleted a Task or the Workspace Owner can restore it for 30 days (revises 0072, which allowed only Owners).
- A link to a Deleted Task opens a page reading "PAY-41 was deleted" with who and when; people allowed to restore it see `Restore`.

### Offline and sync

- Offline, the Task list, detail, search, and every edit keep working. The Workspace bar shows a quiet `Offline · 3 changes pending` label; no banner.
- Changes by other members appear without reload while online.
- First open of a Workspace on a device shows the Task list skeleton with progress until the replica is ready; every later open shows the cached list at once.

### Links

- A Task opens at `/<address>/tasks/PAY-41` ([ADR-0136](../../adr/0136-the-path-names-the-page.md)), keeping the workbench mounted. A link with a former key or a former Workspace address is rewritten to the current one after opening.

### Performance budgets

- Cached Task list to first paint: 100 ms, no skeleton.
- Local filter, group, or search over 10,000 Tasks: 50 ms.
- Another member's change visible while online: 1 s.
- First replica of 10,000 Tasks: 2 s, with progress.

## Rationale

- Speed is the product: a local replica makes every read and write instant, so the interface never needs loading or saving states for Tasks.
- Undo replaces confirmation dialogs for everything except permanent deletion, which keeps fast actions safe.
- Letting the deleter restore covers the common case, an accidental delete, without waiting for the Owner.

## Superseded old decisions

- [0072](./0072-task-properties-relations-subtasks.md): "Owners can restore it for 30 days" becomes "the person who deleted it or the Workspace Owner".
- [0065](./0065-task-first-class.md): the number shows with its Workspace key (`PAY-41`), not `#41`.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: `DeskTaskList` (states `pending-number`, `offline-pending`, `undo-toast`, `guest`; `offline` already names the state with no Workspace open), `DeskWorkspaceBar` (`offline`, `guest`), `DeskTaskDetail` (states `deleted`, `co-editing`, `owner-cleared`, `guest`), `DeskNewTask` (states `create-more`, `draft-restored`).
