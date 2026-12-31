---
id: 0123
title: "Projects: a Projects tab, a Project page with Overview, Tasks, and Documents, and a Project on every Task"
group: Workspaces (decided 2026-12-11)
date: 2026-12-11
---

# 0123 Projects: a Projects tab, a Project page with Overview, Tasks, and Documents, and a Project on every Task

> Revised 2026-12-15 by [0146](./0146-explainers.md). The top bar gains a fifth tab, `Explainers`, after `Designs`.

> **Amended 2026-12-31 by [0258](./0258-a-project-is-a-page-that-moves-forward.md), proposed and not built.** The Project page, New Project and the list become a page that a Bot moves forward. Until that is built, this decision describes the app.

> **Amended 2026-12-12 by [ADR-0064](../../adr/0064-project-lifecycle-and-workspace-content-naming.md).** Adds the `Backlog` status and a Project color, starts a Project by itself when its first Task starts, restores deleted Projects for 30 days like Tasks, and links Projects by a short id.

> 2026-12-11, decided by the owner. Implements [ADR-0058](../../adr/0058-projects-group-tasks-and-name-repositories-by-remote.md). Revises [0065](./0065-task-first-class.md), [0066](./0066-task-detail.md), [0072](./0072-task-properties-relations-subtasks.md), and [0076](./0076-workspace-top-bar-tasks-documents-designs.md).

## Background

A Workspace holds Tasks, Documents, and Designs, but nothing says which of them serve the same goal, and a Bot has no repository to start from. Linear and Multica both answer this with a Project. Sigo's Project is the same idea, held to one Workspace, one lead, and repositories named by remote.

## Decision

### Where Projects live

- The Workspace top bar ([0076](./0076-workspace-top-bar-tasks-documents-designs.md)) gets four tabs: `Tasks`, `Projects`, `Documents`, `Designs`. `Tasks` stays the default. The primary button follows the tab: `New Project` on `Projects`.
- No sidebar tree. A Project is reached from the `Projects` tab, from a Task's Project chip, or from a link.

### Projects list

- One row per Project: icon in the Project color, name, summary (muted, truncated), lead avatar, target date, progress ring with percent, and Task count.
- Rows are grouped by status in this order: `In progress`, `Planned`, `Backlog`, `Paused`, then `Completed` and `Canceled` folded into one collapsed `Closed` group with a count. Inside a group, rows sort by target date, earliest first, then by name; Projects without a target date come last.
- A target date in the past on an open Project shows in the danger color.
- Empty state: "Projects group Tasks toward one goal. Give a Project a brief and its repositories, and Bots start with both." and a `New Project` button.

### Project page

- The top bar keeps `Projects` selected. The card header holds a breadcrumb (`Projects / Payments v2`), the Project's icon and editable name, the one-line summary under it, and an overflow menu (`Copy link`, `Delete Project...`).
- A property row under the header: Status, Lead, Target date, Progress (ring, `12 of 18`: completed out of Tasks that are not canceled), Repositories (default first, `+2`). Each value edits inline; Guests see values only, as plain text with no pickers.
- Three tabs inside the card: `Overview`, `Tasks`, `Documents`. Overview is the default.
  - **Overview**: the Project brief, edited in place with the Document editor, and to its right an `Activity` column: status, lead, target date, name, and repository changes, Tasks completed, delivery revisions accepted, deletion and restore, newest first. A status change Sigo made by itself (the first Task starting) reads "Sigo moved to In progress"; a lead cleared because they left reads "Lead cleared: Leen left the Workspace".
  - **Tasks**: the Task list ([0073](./0073-task-list-and-board-views.md)) filtered to the Project, with its List / Kanban switch. The primary button reads `New Task` and the new Task starts in this Project.
  - **Documents**: Documents and Designs that belong to the Project, in one list with a kind icon, newest edit first. `Add existing...` and `New Document` sit in the tab header.
- When every Task is completed and the Project is open, a quiet banner above the tabs tells the lead "All tasks are done." with `Complete project`. Other members see the banner without the button.

### New Project

- A dialog, like New Task ([0065](./0065-task-first-class.md)): icon and color picker and name in one row, summary, brief (collapsed until clicked), and a property row: Status (`Planned`), Lead (the creator), Target date, Repositories. `Create Project` is the primary button; it opens the new Project.
- Repositories are typed or pasted as remotes (`github.com/acme/pay`, an `https://` or `git@` URL is normalized). Below the field, repositories already used by this Workspace's Projects are suggested. The first one added is the default.

### Tasks

- Task detail ([0066](./0066-task-detail.md)) gets the Project property back in its right column, after Status. The breadcrumb reads `Payments v2 / PAY-41` when the Task has a Project. `Move to Project` returns to the overflow menu.
- The Task list gets a Project filter and `Group by: Project` in its display options. A row shows at most one Project chip (icon and name) before the owner avatar.
- New Task gets a Project property, prefilled from the Project page or the current Project filter.
- A sub-task shows its parent's Project, not editable, with the hint "Follows PAY-38".
- Delegating a Task to a Bot shows the repository it will work in: the Project's default repository, changeable to another Project repository. Without a Project, the delegator picks a remote.

### Deleting

- Members and the Owner can create, edit, and delete Projects; Guests cannot. Deleting a Project needs confirmation that names how many Tasks it holds. The person who deleted it or the Workspace Owner can restore it for 30 days, like a Deleted Task; until it is purged its Tasks, Documents, and Designs keep it, and restore brings them back together. A link to a deleted Project opens a page reading "Payments v2 was deleted" with who and when, and `Restore` for people allowed to restore it.

## Consequences

- New boards: `DeskProjectList`, `DeskProjectDetail`, `DeskNewProject`. After ADR-0064 they need the `Backlog` group, the Project color, and registered states: `DeskProjectList` (`empty`, `guest`), `DeskProjectDetail` (`overview`, `tasks`, `documents`, `all-done`, `deleted`, `guest`), `DeskNewProject` (`default`, `repository-suggestions`). `DeskWorkspaceBar` gains the `Projects` tab and a `projects` tab state.
- `DeskTaskDetail`, `DeskTaskList`, and `DeskNewTask` need the Project property, chip, filter, and grouping; tracked as follow-up board edits.
- Open: mobile Workspace screens, Inbox grouping by Project, and whether workbench Spaces show a Project chip derived from their repository.
