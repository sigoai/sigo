---
id: 0213
title: "Kanban columns are 320 px wide, and a card keeps its facts on one line"
group: Workspaces (decided 2026-12-06)
date: 2026-12-27
---

# 0213 Kanban columns are 320 px wide, and a card keeps its facts on one line

> 2026-12-27, asked for by the owner, with the Linear board as the reference. Board: [DeskTaskList](../DeskTaskList.dc.html) (`board`, `board-scrolled`, `swimlanes`, `label-board`, and the dragging states).

## Background

[0154](./0154-workspace-statuses.md) set open status columns to 200 px, which leaves 188 px for a card. Most titles took two lines or were cut off, and every second label began a new line, so one Task could be 170 px high. Label, owner and Project columns were drawn at 236 px. On a 1900 px window the board still left a fifth of its width empty. Linear uses 340 px columns with 322 px cards.

## Decision

- **Every open column is 320 px wide**, whatever the board is grouped by, with and without swimlanes. Columns do not grow or shrink with the window; the board scrolls sideways. The one exception is `No labels`, which stays at the right edge and takes at most 45% of a narrow window.
- **The parent stands on the line of the number**: `PAY-45 > Safari checkout fixes`, cut off at the end when it is long.
- **Labels, due date, blockers and sub-task progress share one line** and wrap only when they do not fit. A card shows up to three labels, then `+N`.
- **The dots of a card show on hover and on keyboard focus**, and always on a touch screen, as on a row.
- The narrow columns of finished statuses stay 36 px.

## Rationale

P1 decides: a board is read by its titles. At 320 px most titles fit on one line and a column is about 30% shorter, so more Tasks are in view. The cost is that a 1440 px window shows a little over three columns instead of a little over five. The cut column and the scrollbar show that there is more, dragging near an edge scrolls, and without swimlanes the finished statuses stay at the right edge.

## Rejected alternatives

- **340 px, as Linear.** At 1440 px our sidebar and the finished columns leave room for only three columns and a sliver.
- **Columns that share the free width.** Widths would change with the window and with each status that is added, and long lines are harder to scan.
- **Keeping 200 px for status and 236 px for the rest.** Two widths for the same card, with no reason a person could see.

## Superseded old decisions

- [0154](./0154-workspace-statuses.md): the 200 px width of open Kanban columns.

## Corresponding check rules

- `tooling/tests/workspace-task-list-statuses.spec.ts` checks the width of open and finished columns.
