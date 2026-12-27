---
id: 0076
title: "Workspace top bar: Workspace switcher and Tasks, Documents, Designs tabs"
group: Workspaces (decided 2026-12-06)
date: 2026-12-06
---

# 0076 Workspace top bar: Workspace switcher and Tasks, Documents, Designs tabs

> **Revised 2026-12-27 by [0216](./0216-task-views.md)**: the card header of `Tasks` holds View tabs instead of the My tasks / All tasks switch.

> Revised 2026-12-15 by [0146](./0146-explainers.md). The top bar gains an `Explainers` tab after `Designs`.

> 2026-12-06, decided by the owner. A Workspace now holds Tasks, Documents, and Designs ([ADR-0034](../../adr/0034-board-docs-and-designs.md), [ADR-0056](../../adr/0056-workspace-space-document-terminology.md)). Revises [0069](./0069-workspaces-entry-in-sidebar-footer.md) and [0070](./0070-workspace-main-area-card.md).

## Background

0069 made the Task list title the Workspace switcher, and 0070 put the Task list in an inset card. That fit a Workspace with one feature. With Documents and Designs there are three features, and the switcher and the feature choice need a shared place that does not belong to any one feature's toolbar.

## Decision

- **Top bar**: every Workspace screen gets a top bar on the window ground, above the inset card. It is the same 52px row as the workbench top bar ([0055](./0055-desktop-macos-native-style.md), [0063](./0063-remove-workbench-status-bar.md)), so switching between the workbench and a Workspace keeps the window's structure.
- **Native Desktop** uses that same top-row placement for Workspace navigation. The Workspace top bar replaces the collapsed Space chip, terminal tabs, Create button, and Files toggle in the main area. The sidebar toggle and macOS window controls remain available. The Workspace loading state takes the same position immediately on entry. Selecting a Space in the sidebar or Command palette brings the Workbench forward. See [ADR-0087](../../adr/0087-native-desktop-workbench-on-nsh.md#5-web-surfaces).
- **Workspace switcher** at the left: Workspace color tile, name, and chevron, in the style of the workbench's collapsed-sidebar Space name. It opens the Workspace menu from 0069 (every Workspace, `All Workspaces`, `New Workspace...`, `Workspace settings`). A private Workspace shows the lock and `Only you` beside it.
- **Tabs** next to it, in a capsule track like the workbench tabs: `Tasks`, `Documents`, `Designs`, in that order. The selected tab is a flat thumb with no shadow ([0059](./0059-flat-selection-no-shadow.md)). `Tasks` is the default, and the last tab is remembered per person per Workspace. No icons or counts.
- **Right side**: the member avatar stack, `Invite`, and one primary button that follows the selected tab: `New Task`, `New Document`, or `New Design`.
- **Card**: the inset card of 0070 starts below the bar instead of 8px from the window top. Its header keeps only the controls of the selected tab. For `Tasks` that is the My tasks / All tasks switch and the List / Kanban layout switch ([0073](./0073-task-list-and-board-views.md)), with the filter row unchanged below. The headers of `Documents` and `Designs` are decided with their own screens.
- **Other Workspace screens** keep the bar: Task detail shows it with `Tasks` selected and keeps its breadcrumb header inside the card. The New Task dialog and Workspace settings open over the same layout.
- **Menus** on the bar (Workspace menu, members menu) render above the card, outside it.
- `Documents` and `Designs` show a one-line placeholder until their screens exist.

## Consequences

- `DeskTaskList` gains the top bar and a `tab` state (`tasks`, `documents`, `designs`). `DeskTaskDetail`, `DeskNewTask`, and the Workspace settings boards adopt the same layout.
- 0069's "the page title is the Workspace switcher" now means the top bar's switcher, not the card title. 0070's top gap of 8px becomes the top bar height.
- Open: whether the primary button should live in the bar or in each tab's own toolbar, and the content of the `Documents` and `Designs` cards.
