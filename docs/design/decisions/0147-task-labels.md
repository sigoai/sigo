---
id: 0147
title: "Task labels: add them without leaving the keyboard, keep the list tidy, and see when an agent did it"
group: Workspaces (decided 2026-12-16)
date: 2026-12-16
---

# 0147 Task labels: add them without leaving the keyboard, keep the list tidy, and see when an agent did it

> **Revised 2026-12-27 by [0216](./0216-task-views.md)**: a filter keeps a deleted label and shows no Tasks.

> 2026-12-16, decided by the agent on delegation from the owner; revised the same day while drawing the boards (SIGO-925 and SIGO-928, see "Revised while drawing"). Builds on [ADR-0076](../../adr/0076-task-labels.md) and [ADR-0077](../../adr/0077-task-writes-record-the-acting-agent.md). Revises [0072](./0072-task-properties-relations-subtasks.md), [0073](./0073-task-list-and-board-views.md), and [0074](./0074-workspace-settings-dialog.md).

## Background

0072 to 0074 drew labels as a flat list that Members could extend and only Owners could fix. They did not cover what labels suffer from in practice: near-duplicates, long pickers, exclusive sets such as bug or feature, and agents that add labels faster than people can review them.

## Decision

### On a Task

- A label shows as a color dot and its name on a neutral chip. Color never carries meaning alone.
- Order is the same everywhere: labels from single-select groups first, by group name, then the rest by name. An archived label has a hollow dot and a muted name, so the difference does not rest on color.
- The Task page shows every label, in its own block across the full property column, under the single-value properties. In a narrow window each label is its own chip in the property row. List rows show two, next to the owner, then `+N`; Kanban cards show three. `+N` lists the rest on hover and on keyboard focus: it is a button of its own beside the row's link, reached with `Tab` from the active row or card, and it shows the focus ring.
- A chip opens the picker, like every other property on a row. So does the `Change labels` button beside the chips, which is also there when a Task has no labels. Guests see plain chips and no button.

### Picker

- `L` opens it on a row, on the Task page, in New Task, and for a selection. It stays open while labels are toggled. On the Task page it opens beside the property column, so the description stays readable and the chips change in view.
- With an empty field the order is: labels already on the Task, `Suggested` (up to three), `Recent` (my last five), then groups and the remaining labels by name. Each label is listed once, in the first of these places, with its group named at the end of the row. The order does not change while the picker is open.
- The first suggestion is highlighted when the picker opens, or the first label that is not on the Task when nothing is suggested. `L` `Enter` therefore adds the most likely label and never removes one.
- Typing searches names, group names, and descriptions; a match outside the name is shown in the row. The first listed label is highlighted, so an existing label comes before a new one. A similar name counts as a match and reads `Similar name`: the same after ignoring case, spaces, hyphens, and a plural, or one letter apart. `Enter` toggles the highlighted label and clears the field. `Esc` closes. An `Enter` that ends IME composition does nothing else.
- Single-select groups use round radio marks; picking one replaces the other, and the highlighted row says so first: `Replaces Bug`. Everything else uses square check marks.
- The highlighted label shows its description under the list, in a place that keeps its height so the list never moves.
- `Create "Refunds"` is the last row whenever no label has exactly that name, below the similar ones. It shows the color the label will get. It creates the label with the least used color and adds it, in the same frame and offline too. It is highlighted only when no label is listed, so `Enter` never makes `Refunds` next to `Refund` by accident; one `Down` does.
- If an archived label has that name, the row reads `Restore "Refunds"` instead, with the date it was archived, and follows the same highlight rule.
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

- The list has one toolbar row. An applied filter turns into a chip where its button was: `Labels any of Bug Checkout`, or `Labels any of Bug, none of Safari`, with a clear button. A narrow window shows applied filters and `Filter`.
- The `Labels` filter has `any of` (default), `all of`, and `none of`, as one switch under the field. Each of the three keeps its own labels, and the ones that hold labels apply together, so "is a bug but not Safari" is `any of` Bug and `none of` Safari. The switch chooses which one the list below edits and shows how many labels each holds. A label is in one of them at a time: a row held by another one names it, and picking the row moves the label. Its rows look like the picker's, with square marks throughout, because a filter can name two labels of a single-select group. `No labels` is the first choice in the list. Choosing a group means any of its labels. Each choice shows how many open Tasks have it under the other filters.
- Completed and canceled Tasks stay under every filter as their usual folded lines, with the counts of that filter; a line with no match is left out. Open and folded counts therefore add up to the Task count in `Workspace settings`. When only closed Tasks match, their groups open by themselves under "No open Task has Triage. These are completed or canceled." `No Tasks match these filters` with `Clear filters` appears only when nothing matches, open or closed.
- Archived labels are listed at the end of the filter under `Archived`.
- `Grouping` adds `Label` and each label group by name. A Task appears under every label it has, `No labels` comes last, and the total counts each Task once. Grouped by one label group, the last section is named after it: `No Type`. Rows and cards leave out the label their section or column already names.
- Grouped by label, the list is flat and hides completed and canceled Tasks unless `Show completed` is on. The end of the list says how many are hidden and offers the switch.
- On Kanban, dragging a card to another column swaps the source label for the target one. Dragging from `No labels` adds; dragging to it removes the source label. The slot in the target column says the change before the card is dropped: `Swap Bug for Improvement`, `Add Bug`, `Remove Copy`.
- The `No labels` column stays at the right edge while the others scroll, so a Task can be sorted from it, and a label removed, without dragging across the whole board.

### Command palette

- A typed query searches active label names in Workspaces the member can access. Labels share the single `Results` list with Tasks and other kinds, using the match tiers and ranking in [0130](./0130-command-palette-states.md). Exact names rank above prefixes, so `Bug` comes before `Bugs`. Label counts do not affect rank, and the relative order of other result kinds stays the same. Archived, deleted, and merged source labels are omitted. Archived labels remain available in the list filter.
- A label result uses the same color dot as the picker. Its name is followed by its Workspace and group, when present. The trailing count is the number of open Tasks with that label in the Workspace, including Tasks with assignments that resolve to that label after a merge. Count each Task once, before list filters, and exclude accepted, canceled, duplicate, and deleted Tasks. A zero count remains selectable. The row ends with the `Label` kind. Long names end with an ellipsis when clipped, with the full name available on hover and to assistive technology.
- The keyboard highlight uses the shared Results row treatment. With a label selected, the Enter hint reads `Open filtered All tasks`. Enter opens its Workspace's `All tasks` with a single `Labels any of` filter for that label. If no label matches, other matching results stay visible. If nothing matches, the palette shows `No results found`.
- `DeskPalette` shows shared Payments fixtures from `LabelPicker` and `DeskTaskList`: `Checkout` alongside matching Tasks, `Bug` and `Bugs`, the long reproduction label, and an empty result for the archived `Stripe v2` label.

### Selecting several Tasks

- `X`, the row checkbox, and `Shift`-click select; the checkbox of a section header selects its Tasks. Checkboxes have their own gutter, so selecting never moves a title. The bar at the bottom has `Status`, `Priority`, `Labels`, `Owner`, and `Delete`, each with its key, and menus open above it. `Esc` clears the selection.
- In the label picker each label is on for all, for some (a dash and `3/8`), or for none. Picking a partial one adds it to all; picking a full one removes it from all. The highlighted row says so first: `Adds to 5`, `Removes from 8`. Labels on the most Tasks come first.
- A change to a selection is one write and one `Undo`, up to 500 Tasks.

### `Workspace settings` > `Labels`

- Labels are listed under their group, ungrouped ones last, with description, Task count, and when they were last changed. The count opens `All tasks` filtered by that label. A field filters the page; when no active label matches, it offers `Create "Onboarding"`, which opens the new label form with that name. `Active`, `Archived`, and `Deleted` switch the list.
- Name, description, color, and group are edited in place: the row opens into a small form with `Cancel` and `Save`. The dot opens the colors directly. A label without a description shows `Add when to use it`.
- The row menu has `Rename`, `Change color`, `Move to group`, `Merge into…`, `Archive`, and `Delete`. A group's menu has `Rename`, `One per Task` or `Several per Task`, and `Delete group`, which leaves its labels ungrouped.
- Merge, archive, and delete act at once and show `Undo`; there is no confirmation dialog. `Merge into…` is the label picker without marks. A label with a similar name is `Suggested` and highlighted, and the line under the list says the result: "4 Tasks with Bugs will show Bug."
- Renaming to a name in use shows "Bug already exists." with `Merge into Bug`.
- Restoring a deleted label whose name was taken since asks for another name in its row. `Deleted` shows the days left.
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
| Group deleted                         | Area deleted / Its 3 labels are now without a group.                              | `Undo`  |
| Label was deleted before a write sent | Triage was not added to PAY-41 / Mei deleted it. Your other changes were saved.   | none    |
| Undo refused                          | Could not undo / Mei changed labels on PAY-41 after you did. Nothing was changed. | none    |
| Undo of a merge or delete refused     | Could not undo / Another label is named Bugs now. Nothing was changed.            | none    |

A notice sits above the bar of a selection. `Workspace settings` shows its notices inside the dialog.

### Platforms

Web and Desktop. The `sigo` CLI follows in Rust. Mobile has no Task screens yet.

## Rationale

- Labels are only useful when adding one costs less than a second, so the picker favors what the person is likely to want over the alphabet.
- Duplicates are cheaper to prevent in the picker and to merge later than to forbid with permissions.
- Every cleanup action can be undone exactly, so a dialog would only slow down the person who is tidying.
- One labels row in New Task, instead of chosen labels in one place and suggestions in another, keeps everything about labels in one place. An added suggestion joins the chosen labels in the order used everywhere, so the New Task row reads like the Task it creates.
- An agent's label is as easy to undo as a person's. Showing who and why builds more trust than a queue.

## Revised while drawing

Three pickers and three places for labels on the Task page were drawn and compared (SIGO-925).

- Picker: a list with every description in its row was noisy and cut most descriptions short; a cloud of chips was compact but could not show radio and check marks, needs two-dimensional keys, and does not hold 500 labels. The single-column list with one description under it won.
- Task page: chips squeezed into the value column wrapped two to a line; chips under the title pushed the description down, and the picker then covered the text a person reads to choose a label. The full-width block in the property column won.
- The property column was redrawn with it: every value starts with a glyph in the same position, unset people show an empty ring, `Execution` appears only with a Bot, and created and updated are two quiet lines at the end.
- Added above: what is highlighted at open, `Replaces Bug`, each label listed once, the hollow dot of archived labels, the `Change labels` button, the 500-label row, and the single labels row in New Task.

The settings page, the list, and Kanban were drawn next (SIGO-928).

- Settings: a list of groups beside a detail pane put a second navigation inside the dialog, hid the descriptions, and left no way to compare counts. Two-line cards showed about ten labels at a time. One-line rows under section headers won: they are the rows of the Task list, they show a whole small vocabulary at once, and near-duplicates sit close together.
- Selection: turning the toolbar into an action bar hid the filters that a selection came from and swapped the layout under the pointer; a docked footer was far from the rows. The floating bar won because nothing in the list moves.
- Selected marks are neutral everywhere (`fill-primary`), in rows, menus, and the picker, as in the shared `Checkbox`. Accent on 20 rows outweighed the labels and statuses those rows are about; color stays with statuses, priorities, and labels.
- The first drawing highlighted `Create "Refunds"` while `Refund` was listed. A wrong `Enter` there makes a duplicate that someone has to merge later; a wrong `Enter` on `Refund` is one `Undo`. The similar label is highlighted now, for the same reason the CLI refuses near-duplicates.
- One match for the whole `Labels` filter could not say "is a bug but not Safari". Marking single rows as excluded would have needed a third mark state that looks like the partial mark of a selection. Keeping labels per match needs no new mark.
- Two toolbar rows became one, and the border around progress, blockers, and dates went away, so the labels are the only chips on a row. `Accepted`, `Canceled`, and `Duplicate` are narrow columns on Kanban until opened, which leaves the width to open work.

## Superseded old decisions

- [0072](./0072-task-properties-relations-subtasks.md): "Owners rename, recolor, merge, and delete them" becomes the Owner and Members; "No label groups" is reversed.
- [0073](./0073-task-list-and-board-views.md): the `Labels` filter, `Label` grouping, and the bulk bar are specified as above; the layout switch is in the toolbar only, not also in `Display`. `Move to another Workspace` joins the bulk bar when moving exists.
- [0074](./0074-workspace-settings-dialog.md): the Labels page is grouped rather than flat, adds archive and restore, drops the confirmation for delete, and is editable by Members.

## Corresponding check rules

Pending check: none yet; relies on design review. The picker is drawn once, in `LabelPicker`, and other boards import it. Boards, each in light and dark: `DeskWorkspaceLabels`, `DeskTaskList` (picker, filter, label grouping, label Kanban, bulk bar), `DeskTaskDetail` (picker, chips, agent activity line), `DeskNewTask` (suggested labels), and `DeskPalette` (label results). They share one vocabulary and the same Tasks, so a name, color, or count that differs between them is a mistake.
