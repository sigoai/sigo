---
id: 0065
title: "Task is a first-class Workspace object with workflow-only status"
group: Workspace collaboration (decided 2026-12-06)
date: 2026-12-06
---

# 0065 Task is a first-class Workspace object with workflow-only status

> **Amended 2026-12-31 by [ADR-0132](../../adr/0132-sigo-is-built-with-sigo-tasks.md).** An agent in a desktop app or an editor can take a Task too. `Agent` names it and its computer in the same way, and the menu there has `End work`, because Sigo cannot see when that agent is gone.

> **Revised 2026-12-28 by [ADR-0114](../../adr/0114-attempts-are-their-own-context.md) and [ADR-0115](../../adr/0115-a-workspace-task-is-worked-on-a-computer.md) (both proposed).** The human owner and the delegated Bot become one **Assignee**. The section [One Assignee, and who works on it](#one-assignee-and-who-works-on-it) holds. Where a decision that builds on this one says owner of a Task or delegate, read Assignee. A Project keeps its `Lead`.

> **Amended 2026-12-26 by [ADR-0103](../../adr/0103-one-task-kept-on-a-computer-or-a-workspace.md).** A Task may also be kept on one computer as a **Local Task**. Everything here describes a Workspace Task.

> **Amended 2026-12-06 by [ADR-0033](../../adr/0033-personal-accounts-and-boards.md).** Tasks are numbered per Workspace (`PAY-41`). Projects and the Project filter are removed. Status, execution state, and per-person `Needs you` rules are unchanged.

> 2026-12-06, decided by the owner for SIGO-391: Tasks belong to the Workspace and have their own list and detail pages. Task status describes workflow only. "Needs you" is derived per member in Inbox.

## Background

[0049](./0049-bot-model.md) made the task a layer under the Bot: it was created by a Bot, listed on the Bot home page, and had no detail page of its own ([0051](./0051-bot-home-and-sidebar.md)). Its seven statuses mixed workflow (Planned, Done), execution (Failed, Waiting), and attention (Needs you).

SIGO-391 needs a Task that a human can create before any Bot is involved, group into a Project, assign to a human owner, discuss, review, and keep after the Bot or its computer is gone (SIGO-394, SIGO-399, SIGO-400). With several members, "Needs you" is no longer a property of the Task: the same Task needs the reviewer but not the owner.

## Decision

- **A Task belongs to exactly one Workspace.** It has a Workspace-scoped number (`#41`), a title, a description (markdown; a `- [ ]` list in it is the acceptance checklist, [0075](./0075-task-description-no-acceptance-field.md)), a status, an optional Assignee, an optional Project, GitHub references, and comments. Moving between Projects or changing Bots keeps the number and history.
- **Task status** has six values:

  | Status            | Meaning                                        |
  | ----------------- | ---------------------------------------------- |
  | Todo              | Captured, not started                          |
  | In progress       | Someone or a Bot is working on it              |
  | In review         | A delivery revision waits for a named reviewer |
  | Changes requested | The reviewer sent feedback; work resumes       |
  | Done              | The reviewer accepted a revision               |
  | Canceled          | Dropped                                        |

  The first start of work moves Todo to In progress. Requesting review moves to In review. A decision moves to Done or Changes requested. New work on feedback moves back to In progress. `Reopen` on an Done or Canceled Task moves it to In progress.

- **Execution state is not Task status.** One execution line shows in the Task properties and timeline ([0066](./0066-task-detail.md)). Its values are listed [below](#one-assignee-and-who-works-on-it). A failed attempt never changes the Task status; it adds a `Retry` action and a Needs you row for the people listed below.
- **"Needs you" is derived per member**, never stored on the Task. A Task appears in my Inbox `Needs you` group when:
  - a review request names me;
  - my Bot has the Task and its latest attempt failed;
  - I am the Assignee and the status is Changes requested.

  Bot questions and guardrail approvals stay private: they reach only the owner of the bound computer, through the Bot conversation ([0068](./0068-workspace-bots.md)).

- **Task list page** (main area, [0064](./0064-workspace-boundary-and-sidebar.md)):
  - Header: the title "Tasks", a view switch `My tasks` / `All tasks`, filters for Project and Assignee, and a `New Task` button.
  - Groups in this order: In review, Changes requested, In progress, Todo. Empty groups are hidden. "Done N" folds into one line. Canceled Tasks appear only through a status filter.
  - Each row is single line: status glyph, number, title, at most one Project chip, the Assignee's avatar, and the updated time on the right.
- **Projects** are a filter, not a sidebar tree. The Project filter menu lists Projects, `No project`, and `Create Project`. Renaming and archiving Projects live in Workspace settings.
- **New Task** opens a dialog: title, description, optional Project, optional Assignee (unassigned by default), and a secondary `Import GitHub Issue` entry. The Task is created in Todo.
- **Bot conversation**: when a Bot accepts work in its conversation, it creates a Workspace Task with the same identity. Cards in the conversation link to the Task detail. The Bot home "Tasks" tab lists the Workspace Tasks assigned to that Bot.

### One Assignee, and who works on it

- **A Task has one Assignee: a member, a Bot, or nobody.** The interface has one set of words for it: `Assignee`, `Assign to <name>`, `Assign to me`, `Unassign`, `Unassigned`. It does not say owner, delegate or hand off for a Task. `A` opens the picker everywhere: the property, a row, the bulk bar. New Task and a sub-task have the same field.
- **One picker** ([AssigneePicker](../AssigneePicker.dc.html)). You come first as `Assign to me`, then the members; `Unassign` is last and only there while someone has the Task. Guests are not listed, and typing the name of one says why. Your own Bots stand under you, each with its computer, once a Workspace Task can be assigned to a Bot (step 2 of ADR-0115); until then every Bot that a board shows as an Assignee is left out. The next step of a Task offers those Bots in a menu of its own, because it starts work.
- **Nobody is drawn, not left out:** a dashed ring in the place of the face, with `Unassigned`. A Task that is unassigned offers `Assign to me` as its next step.
- **A member who leaves or becomes a Guest** loses their Tasks, and the Activity gives the reason. Where the name of someone who left still stands, it has `Former member` beside it and cannot be picked.
- **`My tasks`, and the filter `Me`, hold what is assigned to me or to one of my Bots.** A list grouped by Assignee puts a Bot under its owner.
- **Who works on it is a fact of its own, `Agent`:** `Claude Code on Leen's MacBook` with the time it started, on the page, in rows and on cards. It is there from the start of the work until its end, and nothing stands in its place otherwise. It has no `Working` mark and does not say whether the agent runs now or the computer is online, because the Workspace does not know. The full Execution state extends this fact in step 2. The states of `DeskTaskDetail` where a Bot works (`running`, `question`, `offline` and those after them) belong to that step: there the computer reports, and its owner sees more.
- **Taking a Task away from an agent at work asks once.** `Unassign` or another Assignee ends that work and cannot be undone, so the dialog names the agent and its computer, and says that Sigo does not stop the agent and that its files stay (rule D10). That is true of every agent a person started, in a terminal or outside of one; the Workspace does not know which it is. A Bot terminal is stopped and cleaned up by Sigo, so its question gets its own words with step 2 of ADR-0115. The same question comes before a change of several Tasks and after a drop on a Kanban column. Handing the Task between a person and their own Bot on that computer ends nothing and does not ask, except from an agent outside of a terminal: a Bot has nothing to read or type into there, so assigning the Task to it ends that work and asks first.
- **The person whose work it is can end it** (decided 2026-12-31). For them `Agent` is a button with one entry, `End work…`; for everyone else it is plain text. It is on the page and not on rows and cards, because one place is enough for what is rare. The question says that the agent can no longer report, that Sigo does not stop it, and that its files stay. The Task stays theirs and keeps its status. It works while the computer is offline or no longer linked, and the agent is told at its report. There is no Undo.
- **The Activity says who and what in one line each:** assigned, unassigned with the reason, started, and each end of the work (finished, could not finish, ended without a report, ended by a person, the Task went to someone else). Without a report covers a terminal that was closed and an agent that another one took over from. An event of a kind this version does not know is a plain line with its person and time, never an error.

The Execution states are now those of [ADR-0115](../../adr/0115-a-workspace-task-is-worked-on-a-computer.md): `Queued`, `Waiting on blockers`, `Running`, `Waiting on <person>`, `Waiting for computer`, `Waiting for agent limit`, `Failed` and `Finished`. The first start moves the Task to the status for started work and a presented result to the one for review. Work that ends without a result moves nothing.

## Rationale

- A Task must exist before execution, outlive it, and carry the acceptance decision ([0049](./0049-bot-model.md) already listed these reasons for a separate layer). In a team the same reasons put the Task above the Bot, not under it.
- Workflow-only status means every member sees the same status. Attention depends on who is looking, so it belongs in each member's Inbox, the same way agent `Needs you` already works.
- Separating execution from workflow keeps a flaky retry from flipping the Task status that reviewers and owners rely on.
- Unassigned by default supports capturing work during triage (SIGO-394) without implying responsibility.

## Superseded old decisions

- [0049](./0049-bot-model.md): "the unit of work has two layers" keeps the Task and Run split, but the Task now belongs to the Workspace and the Bot is a delegate. The seven task statuses are replaced by the six above plus the separate execution line. The Inbox mapping table is replaced by the rules above and in [0067](./0067-delivery-and-review.md).
- [0051](./0051-bot-home-and-sidebar.md): "There is no separate task detail page" and "clicking a row scrolls the session to the most recent card" are replaced: a Task row opens the Task detail ([0066](./0066-task-detail.md)).

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: `AssigneePicker`, `TaskActivity` (`assignments`, `work`), `DeskTaskDetail` (`unassigned`, `former-member`, `working`, `assignee-picker`, `confirm-unassign`, `confirm-assign`, `agent-menu`, `confirm-end`), `DeskTaskList` (`assignee-filter`, `assignee-picker`, `bulk-assign`, `bulk-confirm`), `DeskNewTask`.
