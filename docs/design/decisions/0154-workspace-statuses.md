---
id: 0154
title: "Workspace statuses: edit them in place, delete one into another with Undo, choose where Sigo moves Tasks, and see every status in the list"
group: Workspaces (decided 2026-12-18)
date: 2026-12-18
---

# 0154 Workspace statuses: edit them in place, delete one into another with Undo, choose where Sigo moves Tasks, and see every status in the list

> **Revised 2026-12-29, asked for by the owner**: the default statuses `Planned` and `Accepted` are named `Todo` and `Done`, the names people know from Linear. The review action stays `Accept`, the role stays `accepted`, and the Project status `Planned` keeps its name. Existing Workspaces get the new names, except for a status that members renamed or deleted, or whose new name another status already has.

> **Revised 2026-12-27 by [0214](./0214-wider-kanban-columns.md)**: open Kanban columns are 320 px wide instead of 200 px.

> 2026-12-18, decided by the agent on delegation from the owner under the brief "best user experience, no legacy constraints, large changes are fine, follow best practice"; revised the same day while drawing the boards (see "Revised while drawing"). Builds on [ADR-0088](../../adr/0088-task-statuses-with-roles-and-merge-on-delete.md). Revises [0071](./0071-workspace-statuses-linear-categories.md), [0073](./0073-task-list-and-board-views.md), [0074](./0074-workspace-settings-dialog.md), [0124](./0124-tasks-first-release.md), and [0145](./0145-sub-tasks.md).

## Background

0071 drew the Statuses page with locked rows, an Owner-only editor, and a confirmation dialog for delete. 0124 shipped Tasks grouped by category, so a Workspace's own statuses never appeared as groups in the list. Labels ([0147](./0147-task-labels.md)) since settled how a Workspace vocabulary is edited: in place, by Owners and Members, with `Undo` instead of dialogs.

## Decision

### Categories, shape, and color

- The five categories of 0071 stay, in their order. A category sets the glyph's shape: dashed ring, empty ring, ring with a pie, check, cross. In Started the pie grows with the status's position, evenly from a quarter for the first to three quarters for the last.
- Each status has its own color from the eight label colors. Defaults match today's glyphs: Backlog and Unstarted gray, `In progress` yellow, `In review` blue, `Changes requested` red, Completed green, Canceled gray. The name is always shown next to the glyph, so color never carries meaning alone.
- Every new Workspace starts with the default set of [ADR-0088](../../adr/0088-task-statuses-with-roles-and-merge-on-delete.md): `Backlog`, `Todo`, `In progress`, `In review`, `Changes requested`, `Done`, `Canceled`, and `Duplicate`. `Duplicate` is a second Canceled status and holds the duplicate role, so marking a Task a duplicate never needs a custom status. The boards' `Next up` and `Staging` are Payments' own statuses, not defaults.

### `Workspace settings` > `Statuses`

- One intro line: "Every status belongs to a category. The category sets the icon, the order in lists, and whether a Task counts as done."
- **Sigo moves Tasks** is the first section, one row per role, each with a status picker that lists only allowed statuses:

  | Row                        | Picker lists       |
  | -------------------------- | ------------------ |
  | New Tasks start in         | Backlog, Unstarted |
  | When a Bot starts work     | Started            |
  | When review is requested   | Started            |
  | When changes are requested | Started            |
  | When work is accepted      | Completed          |
  | When a Task is canceled    | Canceled           |
  | When a Task is a duplicate | Canceled           |

  Each row also names what its picker offers, such as "Any Started status", so the limit is visible before the picker opens. Changing one acts at once and shows `Undo`.

- Then one section per category: its name, `open` or `closed`, and `+`. Rows show the drag handle, glyph, name, description (or `Add when to use it`), the roles it holds as quiet text, the Task count, and `…`. The roles read `New Tasks`, `Delegated work`, `Review requests`, `Change requests`, `Accepted work`, `Canceled Tasks`, and `Duplicates`. There are no lock marks: every status can be renamed, recolored, described, reordered, and deleted.
- The count opens `All tasks` filtered by that status.
- `+` adds a row at the end of its category in edit form, with the name focused, the least used color, and a line saying the category is kept: "In Started, so Tasks in it are open. A status keeps its category." A row opens into the same form for name, description, and color, with `Cancel` and `Save`. The glyph opens the colors directly.
- Dragging reorders within a category only; `Move up` and `Move down` in the menu do the same from the keyboard.
- The menu has `Rename`, `Edit description`, `Change color`, `Move up`, `Move down`, and `Delete…`.
- Renaming onto a name in use shows "In review already exists." under the field.
- A field filters the page by name and description once a Workspace has more than twelve statuses.
- The Owner and Members edit. Guests do not see the page, as for Labels.

### Delete

- A status with no Tasks and no roles is deleted at once, with `Undo`.
- Otherwise `Delete…` opens the status picker beside the row, its field reading "Move 4 Tasks to…" (or "Move its roles to…" when it has no Tasks), as `Merge into…` does for labels. It lists the statuses it may go to and leaves the others out of the list; when a role limits the choice, a line under the list says why: "It holds Review requests, so it can only go to a Started status." Below it, where the status menu shows a description, the picker says what picking the highlighted status does: "4 Tasks in Staging will show In review." Picking one deletes and moves in one step.
- The notice reads "Staging deleted / 4 Tasks now show In review." with `Undo`. There is no confirmation dialog.
- `Delete…` is disabled, with the reason in its tooltip and under the menu, when no status can take its place: "Done is the only Completed status. Add another before deleting it."
- Task timelines keep naming the deleted status for moves made before it was deleted. Deleting adds no line to its Tasks.

### Task list, Kanban, and menus

- The list groups by status, not by category. Groups follow the category order Started, Unstarted, Backlog, and within each of these from its last status in settings to its first, so the most advanced work is on top. Completed and Canceled follow in settings order. Each Completed and Canceled status folds into its own line by default. A group header shows the status glyph, name, and count.
- Kanban has one column per status in the order of settings: Backlog to Canceled, left to right. Open columns keep a width that fits a card (200 px) and scroll sideways; Completed and Canceled columns stay narrow at the right edge until opened, so a card can be dropped on them from anywhere.
- Kanban has no way to hide a status column or collapse an open one; the narrow closed columns are the only collapsed columns. Hiding columns is out of scope for this decision.
- Nested sub-tasks ([0145](./0145-sub-tasks.md)) indent under their parent only when both are in the same status group; otherwise the row stands alone with the parent's title. `Grouping` names this `Status`.
- The status menu (`S`, the property, the bulk bar) lists statuses by category with a quiet category heading, filters as you type, and shows the highlighted status's description under the list, in a space that keeps its height.
- The `Status` filter lists statuses under their categories, each with its Task count; picking a category heading means any status in it, and its statuses show faint marks. The applied chip names the category with its glyph: `Status Started, Next up`.
- The status menu, the `Status` filter, the role pickers, and the delete picker are one component, `StatusPicker`, so they list the same statuses the same way.
- Moving a Task by hand into the status that holds `review_requested` opens `Request review…` once review exists. Moving into any Completed status without a decided revision records "marked accepted without review", as in 0071.

### Notices

| When                         | Text                                                                       | Actions |
| ---------------------------- | -------------------------------------------------------------------------- | ------- |
| Status deleted with Tasks    | Staging deleted / 4 Tasks now show In review.                              | `Undo`  |
| Status deleted without Tasks | Staging deleted                                                            | `Undo`  |
| Role moved                   | Review requests now go to QA                                               | `Undo`  |
| Write to a deleted status    | PAY-41 moved to In review / Mei deleted Staging.                           | none    |
| Undo refused                 | Could not undo / Mei moved Review requests after you did. Nothing changed. | none    |

Notices sit inside the settings dialog while it is open.

### Platforms

Web and Desktop. The `sigo` CLI resolves status names through deletes and uses the `accepted` role for `sigo task done`. Mobile has no Task screens yet.

## Revised while drawing

Drawing the boards on 2026-12-18 changed these rules:

- **List order inside a category.** The first draft kept the settings order inside each category. With category order Started, Unstarted, Backlog, that put `In progress` above `Staging` and `Todo` above `Next up`, so the list ran in two directions at once. Open categories now read from their last status to their first, as Linear does, and Kanban keeps the settings order.
- **Kanban width.** One column per status gives the Payments sample seven open columns; sharing the width left 148 px per card, too narrow for a title and two labels. Columns keep 200 px and scroll; the closed columns stay at the right edge as narrow columns, like `No labels` on the label board.
- **Pie steps.** "The pie grows with the position" did not say how much; four Started statuses need four distinct pies at 14 px. They now step evenly from a quarter to three quarters.
- **Sub-task nesting.** 0145 nested sub-tasks inside status categories. Grouping by status means a sub-task nests only inside its own status group; the display option is named `Status`.
- **Roles show their limit.** Every role row names the categories its picker offers, and the role picker repeats it under the list, so nobody opens a picker to learn why `Staging` is missing.
- **Delete picker.** It is the shared status picker with "Move 4 Tasks to…" in its field instead of a separate heading, and the line under the list says what picking does. A new status form says its category is kept, because that cannot be changed later.

## Rationale

- People read a Task list by status name; category headings hid the statuses a Workspace made for itself.
- One place that says where Sigo moves Tasks replaces six locked rows and makes the automation visible instead of implicit.
- Deleting into another status is exact to undo, so a dialog only slows down the person cleaning up.
- A per-status color is what tells two Started statuses apart at 14px.

## Superseded old decisions

- [0071](./0071-workspace-statuses-linear-categories.md): anchored statuses become roles that any allowed status can hold; Owners and Members edit; colors are per status; delete needs no dialog; the `Defaults` section becomes `Sigo moves Tasks`.
- [0073](./0073-task-list-and-board-views.md): list groups are statuses in settings order, not a fixed order inside Started.
- [0074](./0074-workspace-settings-dialog.md): Statuses is editable by Members and hidden from Guests.
- [0124](./0124-tasks-first-release.md): custom statuses ship; the list groups by status.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards, each in light and dark: `StatusPicker` (`menu`, `search`, `filter`, `role`, `delete`, `delete-role`), `DeskWorkspaceStatuses` (redrawn: `owner`, `adding`, `editing`, `name-taken`, `color`, `menu`, `menu-blocked`, `delete`, `delete-role`, `deleted`, `roles`, `role-moved`, `undo-refused`), `DeskTaskList` (`all` and `scrolled-end` for status groups, `status-filter`, `board` and `board-scrolled` for Kanban columns), `DeskTaskDetail` (`status-menu`). They share the Payments statuses, so a name, color, or count that differs between them is a mistake.
