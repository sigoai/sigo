---
id: 0216
title: "Views: the Task list has tabs for saved filters and layouts, for one person or the whole Workspace"
group: Workspaces (decided 2026-12-06)
date: 2026-12-27
---

# 0216 Views: the Task list has tabs for saved filters and layouts, for one person or the whole Workspace

> 2026-12-27, asked for by the owner, who delegated the choices, with Linear and Multica as references. Board: [DeskTaskList](../DeskTaskList.dc.html) (`view`, `view-changed`, `view-menu`, `view-more`, `view-new`, `view-label-gone`, `view-gone`). Storage: [ADR-0113](../../adr/0113-changes-for-one-member-in-workspace-sync.md).

## Background

A person who looks at the same Tasks every day had to set the filters again each time. Filters, the layout and the My tasks / All tasks switch were lost on reload, although [0073](./0073-task-list-and-board-views.md) says that the layout is remembered. Grouping, sorting and label filters were kept, but only on one device, and nothing could be shared.

## Decision

- **A View is a name for what the Task list shows and how**: the filters, List or Kanban, grouping, swimlanes, sorting, sub-tasks, and whether completed Tasks and empty columns show. Folded rows, the scroll position and the selection are not part of it.
- **Views are tabs at the top of the Task list**, in place of the My tasks / All tasks switch. First the built-in `All tasks`, `My tasks`, `Active` and `Backlog`, then the shared Views, then a person's own ones with a lock. Tabs that do not fit are behind `More`; the open View always has its tab. Guests have no `My tasks`, since they never own a Task.
- **`Only me` or `Everyone in <Workspace>`.** A new View is private. Members can rename, change, move and delete shared Views, as they can statuses and labels. Only its creator can make a shared View private, since that takes it away from everyone else. When a person leaves the Workspace, their private Views are deleted and the shared ones stay.
- **Changes are yours until you save them.** Filters, layout and display options change what you see at once, stay on this device through a reload, and touch nobody else. A second row then offers `Reset` and `Save`, or `Save as View...` on a built-in View. Saving and deleting can be undone.
- **A new View keeps what is on the screen.** The form is titled `New View`, says what the View keeps, and asks for a name and who sees it, nothing else.
- **The second row says what is kept out.** It holds the filters of a saved View and any change. A built-in View without changes has no second row, because its name says what it shows.
- **`Me` is an owner filter** that stands for whoever looks, so one shared View works for everyone. `My tasks` is that filter.
- **A status category picked in full stays a category**, so a status added to it later is included. On a Kanban, a status that is filtered out has no column.
- **A View whose label or label group was deleted shows no Tasks and says why.** Dropping the condition would silently show every Task.
- **Each View has an address** (`?taskView=`). Back and Forward go through Views, and a Task returns to the View it was opened from. An address without a View shows the last one opened. When a View is deleted or made private while others have it open, they go to `All tasks` with a notice.
- **Search lists Views** on the Web.

`Updates` ([0215](./0215-task-comments.md)) is a tab after the built-in Views. It lists what changed, not Tasks by a filter, so it has nothing to arrange and cannot be saved. It is drawn here and built with Task comments.

A Project's own Task list has no tabs. It remembers its filters and layout on the device.

## Rationale

P1 decides: a View is one click, and nobody can change it for others by accident. Automatic saving would be one step shorter, but one person's quick filter would change what the whole team sees.

## Rejected alternatives

- **Views in the sidebar.** The sidebar holds Bots, Spaces and Agents, and [0123](./0123-projects.md) already keeps Projects out of it.
- **A page that lists all Views.** Tabs with `More` do the same with one place less.
- **Views for Projects and Documents.** Those lists have few filters. A Project view would be its own kind, as in Linear, so it can come later without changing this one.
- **Hiding built-in Views, icons for Views, and dragging tabs.** `Move left` and `Move right` are in the menu. The rest waits until someone needs it.

## Superseded old decisions

- [0073](./0073-task-list-and-board-views.md): the `My tasks` / `All tasks` switch, and where the layout is remembered.
- [0076](./0076-workspace-top-bar-tasks-documents-designs.md): the switch in the card header.
- [0147](./0147-task-labels.md): a deleted label no longer disappears from a filter by itself.

## Corresponding check rules

- `contexts/tasks/src/task-views.test.ts` checks privacy, permissions, limits and restoring.
- `tooling/tests/workspace-task-views.spec.ts` checks the flow with three people.
