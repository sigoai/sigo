---
id: 0261
title: "A Task row is one calm line, and its number is never broken"
group: Workspaces (decided 2026-12-31)
date: 2026-12-31
---

# 0261 A Task row is one calm line, and its number is never broken

> 2026-12-31. The owner compared the Task list with Linear, agreed to the plan, and decided that a row keeps its status circle. Changes the List rows of [0073](./0073-task-list-and-board-views.md) and how a row shows labels in [0147](./0147-task-labels.md). Board: [`DeskTaskList`](../DeskTaskList.dc.html), state `long-numbers`.

## Background

The board was redrawn on 2026-12-23 and the list in the app did not follow. A number such as `SIGO-676` broke into two lines, because its column was made for `PAY-43`. The board had the same narrow column, and its sample numbers never showed it. A heading stood closer to the group above it than to its own rows. Every row had outlined labels, a label button and the time of its last change, which was often the same on the whole page.

## Decision

- **A number is always one line.** Its column is as wide as the longest number in the Workspace, so titles stay in line, also after a filter or a fold.
- **A group is a heading and space, not a bar.** The space is above the heading, and its rows follow it at once.
- **A row always shows its status**, also in a group of that status. The circle is the button that changes it with one click.
- **A label is a dot and a word**, without an outline.
- **What only acts shows when it is needed.** The label button of a row and the checkbox of a heading come with the pointer or the keyboard focus. The checkboxes stay while something is selected. Their places are always kept, so nothing moves.
- **The time of the last change is off.** `Last change` in `Display` shows it, and each device remembers that. A due date always shows.
- **A row is 36px high.**

## Rationale

The eye reads titles down one line. A broken number, an outline or a repeated time pulls it away without telling the reader anything new.

## Rejected alternatives

- **Hiding the circle in a group of the same status**, as the board did. It is calmer, but changing a status with the pointer would take one step more.
- **Rows of 44px, as in Linear.** A fifth fewer Tasks on the screen.
- **A fixed, wider column for the number.** Too wide for `PAY-4` and too narrow again for a long key.

## Not covered

- Headings that stay at the top while the list scrolls, and lines between a Task and its sub-tasks.

## Corresponding check rules

- `apps/web/test/task-list-layout.browser.test.tsx` checks the height of a long number and the space around a heading.
