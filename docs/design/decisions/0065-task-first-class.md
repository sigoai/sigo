---
id: 0065
title: "Task is a first-class Workspace object with workflow-only status"
group: Workspace collaboration (decided 2026-12-06)
date: 2026-12-06
---

# 0065 Task is a first-class Workspace object with workflow-only status

> **Amended 2026-12-26 by [ADR-0103](../../adr/0103-one-task-kept-on-a-computer-or-a-workspace.md).** A Task may also be kept on one computer as a **Local Task**. Everything here describes a Workspace Task.

> **Amended 2026-12-06 by [ADR-0033](../../adr/0033-personal-accounts-and-boards.md).** Tasks are numbered per Workspace (`PAY-41`). Projects and the Project filter are removed. Status, execution state, and per-person `Needs you` rules are unchanged.

> 2026-12-06, decided by the owner for SIGO-391: Tasks belong to the Workspace and have their own list and detail pages. Task status describes workflow only. "Needs you" is derived per member in Inbox.

## Background

[0049](./0049-bot-model.md) made the task a layer under the Bot: it was created by a Bot, listed on the Bot home page, and had no detail page of its own ([0051](./0051-bot-home-and-sidebar.md)). Its seven statuses mixed workflow (Planned, Done), execution (Failed, Waiting), and attention (Needs you).

SIGO-391 needs a Task that a human can create before any Bot is involved, group into a Project, assign to a human owner, discuss, review, and keep after the Bot or its computer is gone (SIGO-394, SIGO-399, SIGO-400). With several members, "Needs you" is no longer a property of the Task: the same Task needs the reviewer but not the owner.

## Decision

- **A Task belongs to exactly one Workspace.** It has a Workspace-scoped number (`#41`), a title, a description (markdown; a `- [ ]` list in it is the acceptance checklist, [0075](./0075-task-description-no-acceptance-field.md)), a status, an optional human owner, an optional Project, an optional delegated Bot, GitHub references, and comments. Moving between Projects or changing Bots keeps the number and history.
- **Task status** has six values:

  | Status            | Meaning                                        |
  | ----------------- | ---------------------------------------------- |
  | Planned           | Captured, not started                          |
  | In progress       | Someone or a Bot is working on it              |
  | In review         | A delivery revision waits for a named reviewer |
  | Changes requested | The reviewer sent feedback; work resumes       |
  | Accepted          | The reviewer accepted a revision               |
  | Canceled          | Dropped                                        |

  Delegating moves Planned to In progress. Requesting review moves to In review. A decision moves to Accepted or Changes requested. New work on feedback moves back to In progress. `Reopen` on an Accepted or Canceled Task moves it to In progress.

- **Execution state is not Task status.** One execution line shows in the Task properties and timeline ([0066](./0066-task-detail.md)): Not started, Running, Waiting for computer, Waiting for cloud time, Failed, Finished. A failed attempt never changes the Task status; it adds a `Retry` action and a Needs you row for the people listed below.
- **"Needs you" is derived per member**, never stored on the Task. A Task appears in my Inbox `Needs you` group when:
  - a review request names me;
  - I own the Task, or delegated it, and its latest attempt failed;
  - I own the Task, no Bot is delegated, and the status is Changes requested.

  Bot questions and guardrail approvals stay private: they reach only the owner of the bound computer, through the Bot conversation ([0068](./0068-workspace-bots.md)).

- **Task list page** (main area, [0064](./0064-workspace-boundary-and-sidebar.md)):
  - Header: the title "Tasks", a view switch `My tasks` / `All tasks`, filters for Project, Owner, and Bot, and a `New Task` button.
  - Groups in this order: In review, Changes requested, In progress, Planned. Empty groups are hidden. "Accepted N" folds into one line. Canceled Tasks appear only through a status filter.
  - Each row is single line: status glyph, number, title, at most one Project chip, owner avatar, Bot avatar, and the updated time on the right.
- **Projects** are a filter, not a sidebar tree. The Project filter menu lists Projects, `No project`, and `Create Project`. Renaming and archiving Projects live in Workspace settings.
- **New Task** opens a dialog: title, description, optional Project, optional owner (unassigned by default), and a secondary `Import GitHub Issue` entry. The Task is created in Planned.
- **Bot conversation**: when a Bot accepts work in its conversation, it creates a Workspace Task with the same identity. Cards in the conversation link to the Task detail. The Bot home "Tasks" tab lists the Workspace Tasks delegated to that Bot.

## Rationale

- A Task must exist before execution, outlive it, and carry the acceptance decision ([0049](./0049-bot-model.md) already listed these reasons for a separate layer). In a team the same reasons put the Task above the Bot, not under it.
- Workflow-only status means every member sees the same status. Attention depends on who is looking, so it belongs in each member's Inbox, the same way agent `Needs you` already works.
- Separating execution from workflow keeps a flaky retry from flipping the Task status that reviewers and owners rely on.
- Unassigned by default supports capturing work during triage (SIGO-394) without implying responsibility.

## Superseded old decisions

- [0049](./0049-bot-model.md): "the unit of work has two layers" keeps the Task and Run split, but the Task now belongs to the Workspace and the Bot is a delegate. The seven task statuses are replaced by the six above plus the separate execution line. The Inbox mapping table is replaced by the rules above and in [0067](./0067-delivery-and-review.md).
- [0051](./0051-bot-home-and-sidebar.md): "There is no separate task detail page" and "clicking a row scrolls the session to the most recent card" are replaced: a Task row opens the Task detail ([0066](./0066-task-detail.md)).

## Corresponding check rules

Pending check: none yet; relies on design review. Boards: Task list and New Task (to be added). Glossary: `Bot task` and its statuses need to be replaced by `Task` in [GLOSSARY.md](../../../GLOSSARY.md).
