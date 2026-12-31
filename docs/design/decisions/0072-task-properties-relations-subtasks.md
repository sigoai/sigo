---
id: 0072
title: "Task properties align with Linear: priority, labels, due date, relations, sub-tasks, threaded comments"
group: Workspaces (decided 2026-12-06)
date: 2026-12-06
---

# 0072 Task properties align with Linear: priority, labels, due date, relations, sub-tasks, threaded comments

> **Amended 2026-12-31 by [ADR-0132](../../adr/0132-sigo-is-built-with-sigo-tasks.md) (not implemented yet)**: under one top-level Task a blocker stops counting once it is delivered; elsewhere once it is Completed or Canceled. `Request changes` on a delivered blocker makes it count again for work that has not started. A Task cannot be blocked by its own parent or sub-task.

> **Revised 2026-12-28 by [ADR-0114](../../adr/0114-attempts-are-their-own-context.md) and [ADR-0115](../../adr/0115-a-workspace-task-is-worked-on-a-computer.md) (both proposed)**: Owner and Bot are one property, Assignee, and `Agent` says who works on the Task ([0065](./0065-task-first-class.md#one-assignee-and-who-works-on-it)); blockers cannot form a cycle; what the work on a blocked Task starts from is settled.

> "Activity and comments" is completed and partly revised by [0215](./0215-task-comments.md) (2026-12-27): threads can be resolved, the Owner may delete any comment, and a mention shows on the Workspaces icon.

> **Revised 2026-12-16 by [0147](./0147-task-labels.md)**: labels can be grouped, and Members as well as the Owner manage them.

> **Revised 2026-12-15 by [0145](./0145-sub-tasks.md)**: how sub-tasks are written, ordered, shown in lists, closed, and deleted; Bots' sub-tasks no longer copy labels; rows carry the parent's title, not its number.

> 2026-12-06, decided by the owner: Workspace Tasks align with Linear issues. This revises [ADR-0033](../../adr/0033-personal-accounts-and-boards.md)'s "no labels" rule. Estimates, cycles, and Projects stay out.

## Background

The Task detail ([0066](./0066-task-detail.md)) had status, owner, Bot, execution, reviewer, links, and dates. Compared with a Linear issue it lacked priority, labels, due date, relations between Tasks, sub-tasks, threaded comments, reactions, subscriptions, and most of the issue menu.

## Decision

### Properties

- **Priority**: `No priority`, `Urgent`, `High`, `Medium`, `Low`. Glyph: three rising bars filled by level; `Urgent` is a filled `status-attention` square with `!`; `No priority` is three dashes. Shortcut `P`. Lists sort by priority inside each group by default.
- **Labels**: Workspace-scoped. A label has a name and a color from a fixed eight-color label palette, the `label-*` tokens (`gray`, `red`, `orange`, `yellow`, `green`, `teal`, `blue`, `violet`); new labels take the next unused color. Members create labels from the label picker by typing a new name. Owners rename, recolor, merge, and delete them in `Workspace settings` > `Labels`. No label groups. Shortcut `L`. Moving a Task to another Workspace keeps labels whose names exist there and records the dropped ones in the timeline.
- **Due date**: optional date. Shown in rows and cards only when it is within 7 days (`fg-muted`) or past (`status-attention`). An overdue Task does not enter `Needs you`. Shortcut `Shift D`.
- **Right column order** (wide) and chip order (narrow): Status, Priority, Assignee, Agent (only while someone works on the Task; the execution state is shown there), Reviewer, Labels, Due date, then the Relations block, Links, Created, Updated.

### Relations

- Four kinds, as in Linear: `Blocked by` / `Blocking` (one relation seen from both sides), `Related to`, `Duplicate of`. Set from `Mark as` in the More actions menu or with `M` then `B`, `X`, `R`, `M`.
- The right column shows one block per kind with the related Task's status glyph, number, and title. Each change adds a system line ("Mei marked this as blocked by PAY-38").
- A relation can point to any Task the person can see. Members who cannot see the other Workspace see "A Task on another Workspace" with no title.
- Rows and cards show a `status-attention` blocked glyph with the count of open blockers. A blocker stops counting once it reaches a Completed or Canceled status.
- **No cycles**: two Tasks that wait for each other would never start, so a `Blocked by` that closes a circle is refused, and the message names the Task that already waits.
- **Blocked Tasks and Bots**: assigning a Task with open blockers to a Bot is allowed. The Bot does not start; execution shows `Waiting on PAY-38` (the execution state `Waiting on blockers`). It starts by itself when the last blocker is accepted or canceled, and the timeline records "Ada started: PAY-38 was accepted". For now only the owner of a Bot can assign a Task to it.
- **What the work starts from**: the base branch when it already has the accepted results of the blockers, otherwise the result of the blocker, or a merge of them when there are several. A result nobody has accepted is never built on. A merge that conflicts is a `Question`.

### Sub-tasks

- Any Task can have sub-tasks on the same Workspace; nesting is allowed, and each page lists only direct children.
- Under the title: "Sub-task of PAY-40 Safari checkout fixes" with the parent's progress.
- Between the description and Activity: a `Sub-tasks` section with `done/total` progress and `+`. Rows show status glyph, number, title, priority, and the Assignee. Progress counts Completed sub-tasks; Canceled ones leave the total.
- **No status roll-up**: the parent's status never changes because of its sub-tasks. When every sub-task is Completed, the progress reads "All sub-tasks accepted", a system line is added, and the person behind the parent's Assignee gets the parent in `Inbox` > `Needs you` until they accept, reopen, or open it.
- **Bots may split work**: a Bot that has a Task may create sub-tasks on the same Workspace. They start in `Todo`, keep the parent's priority, and are assigned to the same Bot. The timeline records "Ada created 3 sub-tasks".
- List rows of a sub-task carry the parent number as a muted prefix (`PAY-40 ›`). `Show sub-tasks` in display options can hide them ([0073](./0073-task-list-and-board-views.md)).

### Activity and comments

- **Collapsing**: runs of more than three system lines collapse into "Show N earlier events". Comments, review blocks, execution lines, and revision cards never collapse.
- **Subscriptions**: the Activity header has `Subscribe` / `Unsubscribe` and the subscribers' avatars. The Assignee (for a Bot, its owner), whoever assigned the Task, reviewers, commenters, and anyone mentioned are subscribed automatically. Subscribers get comments, status changes, and review decisions as unread updates on the Task's Inbox row; this never by itself places the Task in `Needs you`.
- **Threads**: every comment has `Reply`; replies form one level under it, with their own composer ("Leave a reply…").
- **Reactions**: emoji reactions on comments and replies, shown as count chips under the body.
- **Mentions**: `@` mentions Workspace members, `#` or a bare `PAY-12` links Tasks. Mentioning a person puts the Task in their `Needs you` until they reply or open it. Mentioning a Task adds "mentioned in PAY-41" to the target's timeline.
- **Attachments**: images and files, stored as Workspace data, readable by every member.
- **Edit and delete**: authors edit (shown as "edited") and delete their own comments. Bot comments are edited only by the Bot.
- **Earlier versions** in the More actions menu lists saved versions of the description with their authors and times ([0077](./0077-workspace-documents-screen.md#earlier-versions-m2)).

### More actions menu

`Copy link`, `Copy ID`, `Copy branch name` (`pay-41-fix-safari-pay-click`, the name Bots use for their branches), separator, `Mark as` (`Parent of…`, `Sub-task of…`, `Blocked by…`, `Blocking…`, `Related to…`, `Duplicate of…`), `Create related` (`Sub-task…`, `Blocked Task…`, `Blocking Task…`), `Make a copy…`, `Move to another Workspace…`, separator, `Show goal history`, `Cancel Task`, `Delete Task`. Each item shows its shortcut. A deleted Task goes to the Workspace's trash and Owners can restore it for 30 days.

## Rationale

- Priority, labels, and relations are the parts of Linear people use daily; without them a Workspace cannot replace a tracker.
- Workspace-scoped labels follow ADR-0033: the Workspace is the only shared container, so there is no wider scope to put labels in.
- Holding blocked Bots back avoids spending the Bot owner's allowance on work that cannot land.
- No roll-up keeps the parent's status a human decision, consistent with review-driven status ([0065](./0065-task-first-class.md)).

## Superseded old decisions

- [ADR-0033](../../adr/0033-personal-accounts-and-boards.md): "There are no ... labels" is revised: Workspaces have labels. Projects, cycles, and estimates stay out.
- [0066](./0066-task-detail.md): the More actions menu, the property list, and the composer are extended as above.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: `DeskTaskDetail` (states `blocked`, `parent`, `menu`), `DeskTaskList`, `DeskNewTask`. `Workspace settings` > `Labels`: `DeskWorkspaceLabels` ([0074](./0074-workspace-settings-dialog.md)).
