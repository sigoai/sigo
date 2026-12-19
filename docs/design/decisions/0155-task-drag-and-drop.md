---
id: 0155
title: "Task drag and drop: Manual order, every grouping, swimlanes, multi-select, keyboard, and Undo in one system"
group: Workspaces (decided 2026-12-19)
date: 2026-12-19
---

# 0155 Task drag and drop: Manual order, every grouping, swimlanes, multi-select, keyboard, and Undo in one system

> 2026-12-19, decided by the agent on delegation from the owner under the brief "best user experience, no legacy constraints, no technical debt, large changes are fine, follow best practice". Builds on [ADR-0089](../../adr/0089-manual-order-separate-from-sub-task-order.md). Revises [0073](./0073-task-list-and-board-views.md), [0147](./0147-task-labels.md), and [0154](./0154-workspace-statuses.md).

## Background

Kanban moves a card only between status or label columns, through native HTML5 drag: no reordering inside a column, no keyboard path except the label menu, no live placeholder, no multi-select drag, and nothing on touch screens. The List layout has no drag at all, and sub-task rows and the Statuses settings page each have their own drag code. Linear offers Manual ordering, eight column and row groupings, and keyboard moves; Multica reorders inside columns and moves across any grouping.

## Decision

### Scope

- One drag system serves every Task surface on Web and Desktop: Kanban, List, sub-task rows, and status rows in `Workspace settings` > `Statuses`.
- Mobile Kanban is a separate decision. Workbench tabs, panes, and the Files tree keep native drag, which they need for windows and OS files.

### Ordering

- `Ordering` gains `Manual`, listed first. It shows the Workspace's Manual order ([ADR-0089](../../adr/0089-manual-order-separate-from-sub-task-order.md)), shared by everyone.
- In `Manual`, dragging inside a column or group reorders. Other cards make room live (150 ms), and the card glides into the gap on drop.
- In any other ordering, a card can still move to another column or group and lands where the ordering puts it, with no insertion gap; the target's change line adds `Placed by Priority`. From lift until drop, the source column shows `Sorted by Priority` with a `Switch to Manual` action at its top, as quiet inline text; there is no toast.
- The `Ordering` menu lists `Manual` first, described as "Drag to arrange. Shared with everyone".

### Groupings and swimlanes

- Kanban `Columns` and List `Grouping` offer the same properties: Status, Priority, Owner, Label, and Project, each with a `No <property>` column or group. Kanban columns follow the List grouping, so Priority, Owner, and Project boards exist.
- Kanban gains `Swimlanes` with the same properties, never the same one as `Columns`. A cell sets both properties in one move.
- Moving to another column, group, or swimlane sets that property. Label columns keep 0147's swap rules. There is no Bot grouping: delegation is always explicit.
- `Show empty columns` is a Kanban display option, on by default for Status. The narrow Completed and Canceled columns of 0154 stay drop targets while collapsed.
- Dragging never changes a Task's parent.

### Feedback

- The dragged card lifts (shadow, 1.03 scale, no tilt); a dragged List row lifts with the shadow only, since scaling a full-width row overflows. The origin stays as a 25% ghost.
- The target column, group, or cell says the change before the drop in a compact line at its top, one line per property: `Status → In review`, `Owner → Leen · 3 Tasks`, `Priority → Urgent` over `Status → In progress`. In `Manual` the landing point is a separate dashed gap, so "what changes" and "where it lands" stay distinct. The label Kanban keeps 0147's `Swap Bug for Improvement` slot.
- With Owner columns, `You` comes first, then members by name, then `No owner`; cards hide the owner avatar.
- A target the move cannot enter dims while dragging and says why (`Project is Completed`, `Guests can't edit`). A card the person cannot edit does not lift.
- Under reduced motion, nothing animates; the gap and target outline still show.

### Selection

- Selected Tasks (`X`, `⇧`-click, `⌘`-click), from any columns, move together. The drag shows a stack with the count; the Tasks land together in their previous relative order, as one Undo step.

### Pointer, touch, and scrolling

- A mouse drag starts after 4 px, so a click still opens the Task. A touch drag starts after a 250 ms press; a shorter swipe scrolls.
- Dragging near an edge scrolls the board or column. Pressing empty Kanban space and dragging pans the board.

### Keyboard and assistive technology

- With a card or row focused: `Space` lifts it, arrows move it between positions, columns, and swimlanes, `Enter` drops, `Esc` cancels. While lifted, a small key hint shows `← →` Column, `↑ ↓` Position, `↵` Drop, `Esc` Cancel. Screen readers hear each step, for example "Moved to In progress, position 2 of 3". After the drop the card keeps focus.
- `⌥⇧↑` and `⌥⇧↓` move the selection to the top or bottom of its column or group in `Manual`.
- Every card and row menu has `Move to…` (no shortcut of its own), listing the targets of the current grouping with the current one marked and disabled, plus `Move to top` and `Move to bottom` in `Manual`. Drag, keyboard, menu, and the bulk bar run the same Move command.

### Undo and failure

- Every drop shows an undoable toast and joins the Task Undo history, so `⌘Z` undoes moves one by one like other Task edits.
- A move the Workspace refuses on replay (access revoked, Task deleted) animates back and explains itself in an undoable toast, as in ADR-0059.

## Rationale

- Manual order is how people plan; without it the board only reflects properties and cannot carry priority within a status.
- One system means every surface gets keyboard, touch, multi-select, and Undo at once, instead of four drag implementations drifting apart.
- Saying the change before the drop and refusing in place keep drag predictable: nothing snaps back unexplained.

## Superseded old decisions

- [0073](./0073-task-list-and-board-views.md): `Ordering` gains `Manual`; Kanban columns follow every grouping instead of status only; swimlanes, multi-select drag, and keyboard moves are added.
- [0147](./0147-task-labels.md): the label Kanban's change preview becomes the pattern for every grouping.
- [0154](./0154-workspace-statuses.md): status rows use the shared drag system; their rule (reorder within a category only, `Move up` and `Move down`) is unchanged.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards, each in light and dark: `DeskTaskList` (`drag-manual`, `drag-sorted`, `drag-multi`, `drag-denied`, `swimlanes`, `keyboard-lift`, `keyboard-moved`, `list-drag`, `display-board`, `move-menu`) and `DeskProjectDetail` (`drag-manual`). They share the Payments Tasks, so a name, number, or count that differs between them is a mistake.
