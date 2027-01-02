---
id: 0275
title: "The Task list can show only Tasks that have sub-tasks"
group: Workspaces (decided 2026-12-06)
date: 2027-01-02
---

# 0275 The Task list can show only Tasks that have sub-tasks

> 2027-01-02, asked for by the owner. Board: [DeskTaskList](../DeskTaskList.dc.html) (`filter-sub-tasks`, `filter-menu`).

## Background

- **Large pieces of work were lost among their parts.** With 994 open Tasks, a person could hide sub-tasks, but Tasks that were never split up stayed in the list. [0073](./0073-task-list-and-board-views.md) planned a `Relations` filter for this, which was never built.

## Decision

- **`Has sub-tasks` is one row of the Filter menu that turns on and off.** It has no submenu. While it is on, the second row shows `Has sub-tasks` with a button that clears it.
- **A Task has sub-tasks when at least one direct sub-task is not deleted**, whatever its status. Other filters apply to the Task itself and never to its sub-tasks, so a Task in review whose sub-tasks are all Done is still found.
- **A sub-task with its own sub-tasks is shown too.** `Display` > `Sub-tasks` > `Hidden` leaves only the top level.
- **A View keeps it**, like every other filter.

## Rationale

P1 decides: the filter is one click away from the menu, and accepting a parent accepts its sub-tasks, so this list is the short way through a review. P3 keeps it to one condition.

## Rejected alternatives

- **A `Relations` submenu.** With one entry it is one more click for nothing.
- **`Is sub-task`, `Blocked` and `Blocking` at the same time.** Nobody has asked for them yet. Each can become a row of its own.

## Superseded old decisions

- [0073](./0073-task-list-and-board-views.md): the `Relations` filter.

## Corresponding check rules

- `contexts/tasks/src/query.test.ts` checks which Tasks are found, and `tooling/tests/workspace-task-sub-task-views.spec.ts` checks the filter and its View in the browser.
