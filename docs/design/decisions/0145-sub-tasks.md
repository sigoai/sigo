---
id: 0145
title: "Sub-tasks: write them in a row, see them under their parent, and never lose one behind a filter"
group: Workspaces (decided 2026-12-15)
date: 2026-12-15
---

# 0145 Sub-tasks: write them in a row, see them under their parent, and never lose one behind a filter

> 2026-12-15, decided by the agent on delegation from the owner. Builds on [ADR-0074](../../adr/0074-sub-task-tree-in-workspace-store.md). Revises [0072](./0072-task-properties-relations-subtasks.md), [0073](./0073-task-list-and-board-views.md), and [0075](./0075-task-description-no-acceptance-field.md).

## Background

0072 gave Tasks a `Sub-tasks` section and a parent line but left open how sub-tasks are written, ordered, nested in lists, and what happens around closing and deleting a parent. In use, Multica shows `0/13` for a parent whose 13 sub-tasks are all in review, and its cards do not say which Task they belong to. Linear names the parent on the card and writes sub-issues inline.

## Decision

### Sub-tasks section on the Task page

- Between the description and Activity: disclosure, `Sub-tasks`, progress, `Hide completed` (per device), and `+`. Without sub-tasks only `Add sub-tasks` shows. Guests see no add or drag controls.
- Rows: status glyph, number, title, own progress when the row has sub-tasks, priority, due date when near or past, owner. Status, priority, and owner edit in place. A row with sub-tasks expands in place.
- Order is manual and shared. Drag a row, or press `Option Up` / `Option Down` on it, to move it; drop it on another row to nest it. Closed sub-tasks stay where they are.
- The parent line under the title reads "Sub-task of PAY-40 Safari checkout fixes" with the parent's progress. Clicking the progress lists the siblings, so a person can go to the next one without returning to the parent. The breadcrumb shows every ancestor and folds the middle ones when there is no room.

### Progress

- Text is `completed / total`, where total leaves out canceled sub-tasks. The ring has two segments: solid for Completed, light for Started. Its tooltip lists the count per status.
- The ring looks the same on the Task page, list rows, and cards. It counts direct sub-tasks only.
- When there are no direct sub-tasks or all are canceled, omit the ring and fraction. Never show `0/0`. Keep canceled rows accessible.

### Writing sub-tasks

- `+`, `Add sub-tasks`, or `Cmd Shift O` opens an inline composer at the end of the section: title, then Priority and Owner chips. `Enter` creates and opens the next empty one, keeping the chips. `Cmd Enter` creates and closes. `Esc` closes and keeps unsent text as a draft for that parent on this device. An expand button moves the draft into the New Task dialog, where a description can be written.
- **Pasting several lines** shows a preview, "Create 8 sub-tasks", with list markers removed and indentation read as nesting. Checked-off lines start unselected. `Enter` creates them all at once. The limit is 50; a longer paste says so and creates nothing.
- **Inherited values**: the Project always follows the parent. Priority is copied. Owner is copied when the parent's owner is me, or when there are sub-tasks already and all of them have the parent's owner. Labels, due date, and status are not copied. Copied values are visible chips and can be changed before creating. The same rule applies to the CLI and to Bots, so a Bot's sub-tasks no longer copy labels (revises 0072).
- **Existing Tasks**: `Sub-task of...` (`Shift P`) and `Parent of...` open the Task picker, which leaves out choices that would form a cycle. `Remove parent` makes the Task top-level.
- When a move changes the Project, name the destination and the number of descendants moved, for example "Moved PAY-41 and 3 sub-tasks to Checkout." Offer `Undo`.

### Converting from the description

- The acceptance checklist and sub-tasks are different things. A checklist item says how to tell the Task is done; it has no owner or status. A sub-task is work with both. Nothing converts by itself.
- With list items or text selected in the description, `Convert to sub-tasks` (selection toolbar, or `Cmd Shift O`) creates one sub-task per item and puts a Task mention chip in place of each, so the text still reads in order and shows live status. A converted item leaves the acceptance checklist. One `Undo` restores the text and deletes the created Tasks when safe.
- After interruption, resume the conversion without duplicating Tasks or mentions. If another editor changed the selection and conversion cannot finish safely, keep their text, explain what happened and link to any Tasks already created.

### Lists and Kanban

- Display options replace `Show sub-tasks` with `Sub-tasks`: `Nested` (default), `Flat`, `Hidden`.
- **Nested**: group by the Task's own status category. When its parent is in the same category and also matches the filters, indent it under the parent in sibling order. Expand by default and remember collapsed rows per device. Otherwise show a separate row with the parent's title before its own. A Task never appears twice, and a filter that hides a parent never hides its sub-tasks.
- **Flat**: every matching Task is a row in the list's own order, with the parent's title on sub-tasks.
- **Hidden**: omit sub-tasks from the list and Kanban, including their counts. All three modes leave global search, the Command palette, Task detail and progress unchanged.
- The parent prefix is the parent's title, truncated first, not its number (`Safari checkout fixes >`). Search results and the Command palette show it too. The number is in the tooltip.
- Indentation stops growing after three levels. Group counts include nested and collapsed rows.
- Kanban is always flat, with a column per status. In both `Nested` and `Flat`, a sub-task card shows the parent's title above its own.

### Closing a parent

- Completing or canceling a parent never asks first and never changes its sub-tasks. When some at any depth are still open, the toast reads "PAY-40 accepted. 3 sub-tasks are still open." with `Complete all` (or `Cancel all` after canceling) and `Undo`. One `Undo` reverts everything that action changed.
- If more than 500 descendants are open, explain the limit in place of the bulk action. Keep the parent's change and its `Undo`. No descendants change.
- For an open parent, show "All sub-tasks are done." with the Workspace's accepted status button (`Mark as Accepted`) only when at least one non-canceled descendant exists and all such descendants at every depth are completed. Check below closed rows and ignore filters. A direct count of `1/1` can still have an open grandchild. Nothing closes by itself. The `Inbox` row from 0072 follows when Tasks reach `Inbox`.

### Deleting a parent

- Deleting takes the whole subtree without a dialog. The toast reads "PAY-40 and 5 sub-tasks deleted" with `Undo`.
- The page of a Task deleted with its parent reads "Deleted with PAY-40" and offers `Restore PAY-40 and 5 sub-tasks` to people who may restore it.
- When a restored Task's former parent is gone, it returns to the top level and a toast says so.
- If an offline creation loses its parent, show the recovered top-level Task and its Project, or say that it has no Project if that Project was purged. Keep its new children nested.

### Undo conflicts

One `Undo` reverses one action, including the parent's status and each descendant's original status after a bulk close. If a later edit makes the reversal unsafe, preserve the work and explain the conflict, for example "Couldn't undo. Someone added a sub-task to PAY-41." Keep unrelated edits, including edits elsewhere in the description. See [ADR-0074](../../adr/0074-sub-task-tree-in-workspace-store.md#undo-under-concurrent-edits).

### Activity

- A child records "Mei made this a sub-task of PAY-40" and "Mei removed it from PAY-40". The parent records "Mei added 3 sub-tasks", one line per action, expandable to the list.

### Details settled on the boards (SIGO-884)

- **Ring**: 12 px, radius 6 and stroke 2 on a 16 grid, from 12 o'clock. Track `fill-strong`; Completed `accent`; the whole Started category, `In review` included, `accent` at 40%. It sits with the count in the same 20 px chip everywhere. With no sub-task to count (none, or all canceled) there is no ring and no `0/0`. Canceled sub-tasks are listed last in the tooltip as "Canceled, not counted".
- **Breadcrumb**: ancestors show by title, like the parent prefix in lists; the number is in the tooltip. When there is no room, the middle ancestors fold into one `...` button that lists them. The root and the direct parent never fold.
- **Drag**: an `accent` line marks the new place, an `accent` outline marks the row that will become the parent, and the dragged row stays at half strength. Same as the Documents tree.
- **Hidden completed rows**: `Hide completed` also hides canceled ones, and a line under the list says how many are hidden.
- **Paste over the limit**: the text stays in the composer with the error under it and `Create` disabled, so it can be cut down there.
- **`Cancel`** in the composer does what `Esc` does: it closes and keeps unsent text as a draft. In the paste preview it drops the pasted list.
- **Parent pickers**: `Sub-task of...` leaves out the Task and everything below it; `Parent of...` leaves out the Task and its ancestors. `Remove parent` is in the `Mark as` menu only when there is a parent.
- **`All sub-tasks are done.`** looks at every depth. Progress `4/4` with an open grandchild shows no prompt; the row of its parent shows the open part.
- **More than 500 open sub-tasks**: closing still works and has `Undo`, but there is no `Complete all` or `Cancel all`.
- **Conversion interrupted**: the sub-tasks are created once. If the selected text changed in the meantime, it is left alone and a line under the description says so, with `Show sub-tasks` and `Undo`. It stays until it is answered or dismissed, because a toast could be missed.
- **Parent lost while offline**: the new Task opens as a top-level Task. A toast says where it is, and a line in its Activity keeps the reason.

Notices. Counts include sub-tasks at every depth; a count of one reads "1 sub-task". A refused undo or move has no `Undo`.

| When                                      | Text                                                                                                                   | Actions                |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| Parent completed, some still open         | PAY-40 accepted. 6 sub-tasks are still open.                                                                           | `Complete all`, `Undo` |
| Parent canceled, some still open          | PAY-40 canceled. 6 sub-tasks are still open.                                                                           | `Cancel all`, `Undo`   |
| More than 500 still open                  | PAY-40 accepted. 518 sub-tasks are still open. / Only up to 500 can be completed at once, so they stay as they are.    | `Undo`                 |
| After `Complete all`                      | PAY-40 and 6 sub-tasks accepted                                                                                        | `Undo`                 |
| After `Cancel all`                        | PAY-40 and 6 sub-tasks canceled                                                                                        | `Undo`                 |
| Deleted with sub-tasks                    | PAY-40 and 10 sub-tasks deleted                                                                                        | `Undo`                 |
| Pasted or converted                       | 8 sub-tasks created / 3 sub-tasks created from the description                                                         | `Undo`                 |
| Moved to a parent in another Project      | PAY-41 and 5 sub-tasks moved to Instant payouts / PAY-41 is now a sub-task of PAY-44.                                  | `Undo`                 |
| Parent removed                            | PAY-41 is now a top-level Task                                                                                         | `Undo`                 |
| Undo refused                              | Could not undo / Mei moved PAY-45 after you did. Nothing was changed.                                                  | none                   |
| Move refused because it would form a loop | PAY-41 moved back / Mei made PAY-40 a sub-task of PAY-41 first.                                                        | none                   |
| Parent deleted while offline              | PAY-58 is a top-level Task in Payments v2 / Its parent PAY-40 was deleted while you were offline.                      | none                   |
| Parent and Project purged while offline   | PAY-58 is a top-level Task without a Project / PAY-40 and its Project were permanently deleted while you were offline. | none                   |
| Restored without its former parent        | PAY-41 restored as a top-level Task / Its former parent PAY-40 is deleted.                                             | none                   |

The page of a Task deleted with its parent has no button for people who may not restore it ([0124](./0124-tasks-first-release.md)), and says who can: "Mei or the Workspace Owner can restore them together until Jan 9."

## Rationale

- Writing five sub-tasks should cost five lines of typing, not five dialogs.
- Grouping by a sub-task's own status keeps `In progress` honest: work that has started is never hidden under a planned parent.
- `0/13` while everything is in review reads as "nothing happened". The light segment shows movement without calling it done.
- `Undo` is better than a confirmation for actions that are fully reversible.

## Superseded old decisions

- [0072](./0072-task-properties-relations-subtasks.md): Bots' sub-tasks no longer copy labels; list rows carry the parent's title instead of its number; the parent moves to `Needs you` only once Tasks are in `Inbox`.
- [0073](./0073-task-list-and-board-views.md): `Show sub-tasks` becomes `Sub-tasks` (`Nested`, `Flat`, `Hidden`); setting the parent moves from `Cmd Shift P`, which now opens Commands ([ADR-0065](../../adr/0065-command-registry-and-command-palette.md)), to `Shift P`.
- [0075](./0075-task-description-no-acceptance-field.md): a description item converted to a sub-task leaves the acceptance checklist.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards, each in light and dark and in a wide and a narrow window:

- `DeskTaskDetail`: `sub-tasks` through `offline-no-project` in its `state` attribute; `parent` and `sub-task` use the same section and parent line.
- `DeskTaskList`: `nested`, `flat`, `hidden`, `parent-filtered`, `progress-tip`, `sub-tasks-board`, `sub-tasks-display`, `parent-deleted`.
- `DeskNewTask`: `sub-task`.
