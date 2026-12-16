---
id: 0147
title: "Task labels: add them without leaving the keyboard, keep the list tidy, and see when an agent did it"
group: Workspaces (decided 2026-12-16)
date: 2026-12-16
---

# 0147 Task labels: add them without leaving the keyboard, keep the list tidy, and see when an agent did it

> 2026-12-16, decided by the agent on delegation from the owner; revised the same day while drawing the boards (SIGO-925, see "Revised while drawing"). Builds on [ADR-0076](../../adr/0076-task-labels.md) and [ADR-0077](../../adr/0077-task-writes-record-the-acting-agent.md). Revises [0072](./0072-task-properties-relations-subtasks.md), [0073](./0073-task-list-and-board-views.md), and [0074](./0074-workspace-settings-dialog.md).

## Background

0072 to 0074 drew labels as a flat list that Members could extend and only Owners could fix. They did not cover what labels suffer from in practice: near-duplicates, long pickers, exclusive sets such as bug or feature, and agents that add labels faster than people can review them.

## Decision

### On a Task

- A label shows as a color dot and its name on a neutral chip. Color never carries meaning alone.
- Order is the same everywhere: labels from single-select groups first, by group name, then the rest by name. An archived label has a hollow dot and a muted name, so the difference does not rest on color.
- The Task page shows every label, in its own block across the full property column, under the single-value properties. In a narrow window each label is its own chip in the property row. List rows show two, then `+N`; Kanban cards show three. `+N` lists the rest on hover and focus.
- A chip opens the picker, like every other property on a row. So does the `Change labels` button beside the chips, which is also there when a Task has no labels. Guests see plain chips and no button.

### Picker

- `L` opens it on a row, on the Task page, in New Task, and for a selection. It stays open while labels are toggled. On the Task page it opens beside the property column, so the description stays readable and the chips change in view.
- With an empty field the order is: labels already on the Task, `Suggested` (up to three), `Recent` (my last five), then groups and the remaining labels by name. Each label is listed once, in the first of these places, with its group named at the end of the row. The order does not change while the picker is open.
- The first suggestion is highlighted when the picker opens, or the first label that is not on the Task when nothing is suggested. `L` `Enter` therefore adds the most likely label and never removes one.
- Typing searches names, group names, and descriptions; a match outside the name is shown in the row. The first match is highlighted, so an existing label comes before a new one. `Enter` toggles the highlighted label and clears the field. `Esc` closes. An `Enter` that ends IME composition does nothing else.
- Single-select groups use round radio marks; picking one replaces the other, and the highlighted row says so first: `Replaces Bug`. Everything else uses square check marks.
- The highlighted label shows its description under the list, in a place that keeps its height so the list never moves.
- `Create "Refunds"` is the last row whenever no label has exactly that name, below the similar ones. It shows the color the label will get. It creates the label with the least used color and adds it, in the same frame and offline too.
- If an archived label has that name, the row reads `Restore "Refunds"` instead.
- With 500 labels in the Workspace the row stays but is disabled, with "This Workspace has 500 labels, the most it can have. Merge or delete some first."
- The footer has `Manage labels…`.
- All changes made while the picker is open are one `Undo`.

### Suggestions

- Suggestions are computed on the device from the Task's title, its Project, its parent, and the labels of similar Tasks. They work offline and never add anything by themselves.
- New Task has one labels row, under the other properties: the `Labels` button, the chosen labels, then up to three suggestions as dashed chips with a plus. The row is there from the start and keeps its height, and suggestions update when typing pauses. A click adds one.
- With too little evidence nothing is suggested.

### New Task and copies

- Labels chosen in New Task are created with the Task in one write, so a Task never appears without them.
- `Make a copy…` keeps labels. Sub-tasks do not inherit them ([0145](./0145-sub-tasks.md)).
- Moving a Task to another Workspace keeps the labels whose names exist there and records the dropped ones, as in 0072.

### Filters, groups, and Kanban

- The `Labels` filter has `any of` (default), `all of`, and `none of`. `No labels` is the first choice in the list. Choosing a group means any of its labels.
- Archived labels are listed at the end of the filter under `Archived`.
- `Grouping` adds `Label` and each label group by name. A Task appears under every label it has, `No labels` comes last, and the total counts each Task once.
- Grouped by label, the list is flat and hides completed and canceled Tasks unless `Show completed` is on.
- On Kanban, dragging a card to another column swaps the source label for the target one. Dragging from `No labels` adds; dragging to it removes the source label.
- The Command palette finds labels by name and opens the list filtered by that label.

### Selecting several Tasks

- `X`, the row checkbox, and `Shift`-click select. The bar at the bottom has `Status`, `Priority`, `Labels`, `Owner`, and `Delete`.
- In the label picker each label is on for all, for some (a dash and `3/8`), or for none. Picking a partial one adds it to all; picking a full one removes it from all.
- A change to a selection is one write and one `Undo`, up to 500 Tasks.

### `Workspace settings` > `Labels`

- Labels are listed under their group, ungrouped ones last, with description, Task count, and when they were last changed. The count opens the list filtered by that label. A field filters the page, and `Active`, `Archived`, and `Deleted` switch the list.
- Name, description, color, and group are edited in place.
- The row menu has `Rename`, `Change color`, `Move to group`, `Merge into…`, `Archive`, and `Delete`. A group's menu has `Rename`, `One per Task` or `Several per Task`, and `Delete group`, which leaves its labels ungrouped.
- Merge, archive, and delete act at once and show `Undo`; there is no confirmation dialog. `Merge into…` is a label picker that names the Task count.
- Renaming to a name in use shows "Bug already exists." with `Merge into Bug`.
- The description field is labeled `When to use it`, with the helper text "Shown in the picker and read by agents."
- The Owner and Members edit. Guests do not see the page.
- With no labels, the page and the picker offer `Add starter labels`: a single-select `Type` group with `Bug`, `Feature`, and `Improvement`, each with a description. Nothing is created unasked.

### Activity

- One line per action: "Mei added Bug and Safari, removed Triage". Changes by the same person through the same agent within five minutes join into one line, and those that cancel out disappear.
- A change through an agent reads "Mei via Codex added Bug", with the reason under it in muted text.
- Events keep the label's name at that time. Merging, archiving, or deleting a label adds no line to its Tasks.

### Notices

| When                                  | Text                                                                              | Actions |
| ------------------------------------- | --------------------------------------------------------------------------------- | ------- |
| Labels changed on one Task            | PAY-41 labels changed                                                             | `Undo`  |
| Labels changed on several             | Labels changed on 8 Tasks                                                         | `Undo`  |
| Merged                                | Bugs merged into Bug / 12 Tasks now show Bug.                                     | `Undo`  |
| Archived                              | Triage archived / Tasks that have it keep it.                                     | `Undo`  |
| Deleted                               | Triage deleted / Removed from 12 Tasks. Restore it within 30 days.                | `Undo`  |
| Group set to `One per Task`           | Type now allows one label per Task / 3 Tasks keep several until you change them.  | `Undo`  |
| Label was deleted before a write sent | Triage was not added to PAY-41 / Mei deleted it. Your other changes were saved.   | none    |
| Undo refused                          | Could not undo / Mei changed labels on PAY-41 after you did. Nothing was changed. | none    |

### Platforms

Web and Desktop. The `sigo` CLI follows in Rust. Mobile has no Task screens yet.

## Rationale

- Labels are only useful when adding one costs less than a second, so the picker favors what the person is likely to want over the alphabet.
- Duplicates are cheaper to prevent in the picker and to merge later than to forbid with permissions.
- Every cleanup action can be undone exactly, so a dialog would only slow down the person who is tidying.
- One labels row in New Task, instead of chosen labels in one place and suggestions in another, lets a suggestion become a label where it stands.
- An agent's label is as easy to undo as a person's. Showing who and why builds more trust than a queue.

## Revised while drawing

Three pickers and three places for labels on the Task page were drawn and compared (SIGO-925).

- Picker: a list with every description in its row was noisy and cut most descriptions short; a cloud of chips was compact but could not show radio and check marks, needs two-dimensional keys, and does not hold 500 labels. The single-column list with one description under it won.
- Task page: chips squeezed into the value column wrapped two to a line; chips under the title pushed the description down, and the picker then covered the text a person reads to choose a label. The full-width block in the property column won.
- The property column was redrawn with it: every value starts with a glyph in the same position, unset people show an empty ring, `Execution` appears only with a Bot, and created and updated are two quiet lines at the end.
- Added above: what is highlighted at open, `Replaces Bug`, each label listed once, the hollow dot of archived labels, the `Change labels` button, the 500-label row, and the single labels row in New Task.

## Superseded old decisions

- [0072](./0072-task-properties-relations-subtasks.md): "Owners rename, recolor, merge, and delete them" becomes the Owner and Members; "No label groups" is reversed.
- [0073](./0073-task-list-and-board-views.md): the `Labels` filter, `Label` grouping, and the bulk bar are specified as above. `Move to another Workspace` joins the bulk bar when moving exists.
- [0074](./0074-workspace-settings-dialog.md): the Labels page is grouped rather than flat, adds archive and restore, drops the confirmation for delete, and is editable by Members.

## Corresponding check rules

Pending check: none yet; relies on design review. The picker is drawn once, in `LabelPicker`, and other boards import it. Boards to redraw before implementation, each in light and dark: `DeskWorkspaceLabels`, `DeskTaskList` (picker, filter, label grouping, label Kanban, bulk bar), `DeskTaskDetail` (picker, chips, agent activity line), and `DeskNewTask` (suggested labels).
