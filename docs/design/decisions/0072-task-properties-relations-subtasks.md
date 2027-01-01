---
id: 0072
title: "Task properties align with Linear: priority, labels, due date, relations, sub-tasks, threaded comments"
group: Workspaces (decided 2026-12-06)
date: 2026-12-06
---

# 0072 Task properties align with Linear: priority, labels, due date, relations, sub-tasks, threaded comments

> **Revised 2026-12-31 for [ADR-0132](../../adr/0132-sigo-is-built-with-sigo-tasks.md)**: `Relations` is written anew. When a blocker lets go, what a duplicate does to the status and what is refused are settled; the mark in a row is gray, relations stay inside one Workspace, and nothing starts by itself until Bots can have Workspace Tasks. Decided by the agent on delegation from the owner.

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

- **Three relations, five names**: `Blocked by` and `Blocking` are one relation read from its two ends, `Related to` reads the same from both, and `Duplicate of` reads `Duplicates` from the other end. Both Tasks are on the same Workspace.
- **Set** from `Mark as` in the More actions menu, or with `M` and then `B`, `X`, `R` or `M`. The picker is the one of `Sub-task of…`: one press sets the relation and closes it. A Task that cannot be chosen stays in the list, disabled, with the reason: `Waits for this`, `This waits for it`, `Duplicate of this`, `Parent` or `Sub-task`, and a tick when the relation is there already. Someone who looks for it learns why, and does not look in vain.
- **Shown** as facts under the others, one row for each Task: status circle, number and title. Pressing a row opens the Task. The cross that comes with the pointer or the keyboard focus takes the relation away. Setting and taking away do not ask, and the notice offers `Undo`.
- **`Waiting on PAY-39`** stands under the status while a blocker holds the Task: `Waiting on PAY-39 and PAY-44`, and from three on `Waiting on 3 Tasks`. A Task that waits for nothing says nothing, and so does one that is finished.
- **In rows, cards and sub-tasks** an hourglass with the number of Tasks it waits on, in the gray of the other facts, with the sentence above as its name. It is not `status-attention`: red is for what needs you, and nobody has to act on a Task that waits (rule W3, [words and marks](../rules/words-and-marks.md)).
- **When a blocker lets go**: once it is Completed or Canceled. Under the same top-level Task it is enough that it is delivered, because its parts are built on one branch and reviewed as a whole. A blocker that was deleted holds nothing. A blocker of a parent does not hold its sub-tasks. Delivered means that its newest Delivery revision waits for a decision or is accepted, whatever its status is; after `Request changes` it holds again what has not started. A Task without a revision counts as delivered while a person put it in the status for review requests, unless that status is also the one for started work or for changes.
- **Starting**: `sigo task start` is refused while a blocker holds, and the message names the Tasks. There is no way to start anyway: take the relation away, and the Activity shows who did. This is asked at every start, also after an earlier one. Work that has started goes on. A person can still move the Task to any status by hand.
- **No circles**: a `Blocked by` that closes a circle is refused, and so is a `Duplicate of`, and the message names the Task that already waits. A Task has no relation with its own parent, sub-task or anything further up or down, because the tree says that already. Moving a Task under one that it has a relation with is refused for the same reason, and names the relation.
- **`Duplicate of`** names one Task; setting another replaces it. The Task moves to the status for duplicates, whichever the Workspace chose ([0154](./0154-workspace-statuses.md)). Taking the relation away, by hand or with `Undo`, moves it back to the status it had, unless someone gave it another status in between: that one stays.
- **Activity**: both Tasks get a line: "Mei marked it as blocked by PAY-39", and on PAY-39 "Mei marked it as blocking PAY-44". Several Tasks set at once are one line.
- **Later, with Bots on Workspace Tasks**: a Bot can be given a Task that waits. It starts by itself when the last blocker lets go, and the timeline records "Ada started: PAY-39 was accepted". What the work starts from is in [ADR-0115](../../adr/0115-a-workspace-task-is-worked-on-a-computer.md#blocked-by).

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

`Copy link`, `Copy ID`, `Copy branch name` (`pay-41-fix-safari-pay-click`, the name Bots use for their branches), separator, `Mark as` (`Parent of…`, `Sub-task of…`, then after a line `Blocked by…`, `Blocking…`, `Related to…`, `Duplicate of…`), `Create related` (`Sub-task…`, `Blocked Task…`, `Blocking Task…`), `Make a copy…`, `Move to another Workspace…`, separator, `Show goal history`, `Cancel Task`, `Delete Task`. Each item shows its shortcut. A deleted Task goes to the Workspace's trash and Owners can restore it for 30 days.

## Rationale

- Priority, labels, and relations are the parts of Linear people use daily; without them a Workspace cannot replace a tracker.
- Workspace-scoped labels follow ADR-0033: the Workspace is the only shared container, so there is no wider scope to put labels in.
- Holding blocked Bots back avoids spending the Bot owner's allowance on work that cannot land.
- No roll-up keeps the parent's status a human decision, consistent with review-driven status ([0065](./0065-task-first-class.md)).

## Superseded old decisions

- [ADR-0033](../../adr/0033-personal-accounts-and-boards.md): "There are no ... labels" is revised: Workspaces have labels. Projects, cycles, and estimates stay out.
- [0066](./0066-task-detail.md): the More actions menu, the property list, and the composer are extended as above.

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: `DeskTaskDetail` (states `blocked`, `mark-as`, `relation-picker`, `relation-remove`, `duplicate`, `menu`), `DeskTaskList`. `DeskNewTask` has no relations: they are set on the page of the Task. `Workspace settings` > `Labels`: `DeskWorkspaceLabels` ([0074](./0074-workspace-settings-dialog.md)).
