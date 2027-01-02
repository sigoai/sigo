---
id: 0073
title: "Task list has List and Kanban layouts, display options, and bulk edit"
group: Workspaces (decided 2026-12-06)
date: 2026-12-06
---

# 0073 Task list has List and Kanban layouts, display options, and bulk edit

> **Revised 2027-01-02 by [0275](./0275-filter-tasks-that-have-sub-tasks.md)**: `Has sub-tasks` is a row of the Filter menu, and there is no `Relations` filter.

> **Revised 2026-12-31 by [0264](./0264-a-task-row-is-one-calm-line.md)**: how a row of the List shows its number, labels and last change, and what a group heading looks like.

> **Revised 2026-12-27 by [0216](./0216-task-views.md)**: the `My tasks` / `All tasks` switch becomes View tabs, and a View keeps the layout and filters.

> **Revised 2026-12-16 by [0147](./0147-task-labels.md)**: the `Labels` filter, grouping by label, and label changes on a selection.

> **Revised 2026-12-15 by [0145](./0145-sub-tasks.md)**: `Show sub-tasks` becomes `Sub-tasks` (`Nested`, `Flat`, `Hidden`), and setting the parent moves from `⌘⇧P` to `⇧P`.

> 2026-12-06, decided by the owner: Workspace Tasks align with Linear issues, including the Kanban layout.

## Background

The Task list ([0065](./0065-task-first-class.md)) was a single grouped list with Owner, Bot, and Status filters. Linear offers a list and a Kanban layout, display options for grouping, ordering, and visible properties, richer filters, and multi-select editing.

## Decision

- **Layout switch** in the header, next to `My tasks` / `All tasks`: `List` and `Kanban` icon buttons. The choice is remembered per person per Workspace.
- **Kanban layout**: one column per status in category order ([0071](./0071-workspace-statuses-linear-categories.md)). Completed and Canceled columns are hidden by default and listed at the end as "Hidden columns". Column header: status glyph, name, count, `+` (new Task in that status). Cards show the number with the parent prefix, priority glyph, title (up to two lines), then one meta row: labels, blocked glyph with count, sub-task progress, due date, links count; owner avatar and Bot avatar at the top right. Dragging a card to another column changes its status under the rules of 0071.
- **Display options** popover (the sliders button): `Grouping` (Status, Priority, Owner, Label, No grouping), `Ordering` (Priority, Last updated, Created, Due date), `Show sub-tasks`, `Completed Tasks` (All, Past week, None), and toggles for the properties shown on rows and cards: Priority, Labels, Due date, Sub-task progress, Links, Owner, Bot, Updated.
- **Filters** add Priority, Labels, Relations (Blocked, Blocking, Has sub-tasks, Is sub-task), Due date, and Creator to Owner, Bot, and Status.
- **List rows** (left to right): priority glyph, number, status glyph, parent prefix (`PAY-40 ›`, muted), title, up to two labels then `+N`, blocked glyph with count, sub-task progress, due date, owner avatar, Bot avatar, updated time.
- **Group order** in List follows the categories: Started (In review, Changes requested, In progress), Unstarted (Todo), Backlog, then folded Completed and Canceled lines.
- **Bulk edit**: a checkbox appears on row hover; selecting rows (also `X`, `Shift`-click) shows a floating bar at the bottom: "3 selected", `Status`, `Priority`, `Labels`, `Owner`, `Move to another Workspace`, `Delete`, and a close button.
- **Keyboard**: `C` new Task, `S` status, `P` priority, `L` labels, `A` owner, `Shift D` due date, `X` select, `⌘⇧P` set parent. Menus show these keys.

## Rationale

- Linear users switch between list and Kanban daily; the Kanban layout makes the status flow visible at a glance.
- Display options keep rows dense by default and let each person add properties without changing the design for everyone.

## Superseded old decisions

- [0065](./0065-task-first-class.md): the Task list header, filters, and row contents are extended as above; group order now follows status categories.

## Corresponding check rules

Pending check: none yet; relies on design review. Board: `DeskTaskList` (states `board`, `display`, `bulk`).
