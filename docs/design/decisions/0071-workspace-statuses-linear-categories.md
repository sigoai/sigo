---
id: 0071
title: "Workspace statuses follow Linear's fixed categories; Owners customize statuses inside them"
group: Workspaces (decided 2026-12-06)
date: 2026-12-06
---

# 0071 Workspace statuses follow Linear's fixed categories; Owners customize statuses inside them

> **Revised 2026-12-18 by [0154](./0154-workspace-statuses.md) and [ADR-0088](../../adr/0088-task-statuses-with-roles-and-merge-on-delete.md)**: anchored statuses become roles, Members edit, colors are per status, and deleting merges one status into another with `Undo`.

> **Revised 2026-12-29, asked for by the owner**: the default statuses `Planned` and `Accepted` are named `Todo` and `Done`, the names people know from Linear. See [0154](./0154-workspace-statuses.md).

> 2026-12-06, decided by the owner: Workspace Tasks align with Linear issues. Statuses borrow Linear's model: fixed categories, per-team statuses inside them.

## Background

[0065](./0065-task-first-class.md) fixed six Task statuses for every Workspace. Linear gives each team its own workflow: statuses are free to add, rename, and reorder, but each belongs to one of a few fixed categories (Backlog, Unstarted, Started, Completed, Canceled, plus an optional Triage). The category, not the name, decides the icon, the list order, what counts as done, and which automations apply. Our review flow needs a few statuses it can always rely on, so the categories alone are not enough.

## Decision

- **Five fixed status categories**, in this order, each with one glyph shape:

  | Category  | Glyph                                        | Counts as |
  | --------- | -------------------------------------------- | --------- |
  | Backlog   | dashed ring                                  | open      |
  | Unstarted | empty ring                                   | open      |
  | Started   | ring with a pie that grows with the position | open      |
  | Completed | filled circle with a check                   | closed    |
  | Canceled  | filled gray circle with a cross              | closed    |

  There is no Triage category: Workspaces have no intake integrations ([ADR-0033](../../adr/0033-personal-accounts-and-boards.md)).

- **Default statuses for every new Workspace**: `Backlog` (Backlog); `Planned` (Unstarted); `In progress`, `In review`, `Changes requested` (Started); `Accepted` (Completed); `Canceled`, `Duplicate` (Canceled).
- **Anchored statuses**: `In progress`, `In review`, `Changes requested`, `Accepted`, `Canceled`, and `Duplicate` are moved into by Sigo itself (delegation, review requests, review decisions, Cancel, Mark as duplicate). Owners can rename them but cannot delete them or change their category.
- **Workspace Owners customize** in `Workspace settings` > `Statuses`: add a status to any category, rename, reorder inside a category, write a one-line description, delete custom statuses (the dialog asks which status receives its Tasks), and choose the status new Tasks start in (`Planned` by default, or `Backlog`). Colors are not editable; they come from the category.
- **Transitions from [0065](./0065-task-first-class.md) are unchanged** and apply from any open status: delegating a Backlog or Planned Task moves it to `In progress`. Moving a Task by hand is allowed from the status menu, the `S` shortcut, or a drag on the Kanban view. Moving to `In review` by hand opens `Request review…`. Moving to `Accepted` without a decided revision records "marked accepted without review" in the timeline.
- **Duplicate**: `Mark as` > `Duplicate of…` moves the Task to `Duplicate` and adds the relation ([0072](./0072-task-properties-relations-subtasks.md)). Choosing `Duplicate` from the status menu asks for the original Task.
- **Lists** order groups by category, then by status position. Completed and Canceled groups fold into one line each by default ([0073](./0073-task-list-and-board-views.md)).

## Rationale

- Categories give every Workspace the same reading of "open", "done", and the glyph, which Inbox, sub-task progress, and blocked logic need across Workspaces.
- Anchored statuses keep delegation and review deterministic while still letting a Workspace call `Accepted` "Done".
- `Backlog` separates "captured" from "planned to do", which [0065](./0065-task-first-class.md) lacked and Linear users rely on.

## Superseded old decisions

- [0065](./0065-task-first-class.md): the fixed six-status set becomes the default set above. Status meanings and execution-state separation are unchanged.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: `DeskTaskList`, `DeskTaskDetail`, `DeskNewTask`. `Workspace settings` > `Statuses`: `DeskWorkspaceStatuses` ([0074](./0074-workspace-settings-dialog.md)).
