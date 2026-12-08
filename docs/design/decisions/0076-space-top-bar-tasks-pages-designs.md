---
id: 0076
title: "Space top bar: Space switcher and Tasks, Pages, Designs tabs"
group: Spaces (decided 2026-12-06)
date: 2026-12-06
---

# 0076 Space top bar: Space switcher and Tasks, Pages, Designs tabs

> 2026-12-06, decided by the owner. A Space now holds Tasks, Pages, and Designs ([ADR-0034](../../adr/0034-board-docs-and-designs.md), [ADR-0035](../../adr/0035-space-and-project-terminology.md)). Revises [0069](./0069-boards-entry-in-sidebar-footer.md) and [0070](./0070-board-main-area-card.md).

## Background

0069 made the Task list title the Space switcher, and 0070 put the Task list in an inset card. That fit a Space with one feature. With Pages and Designs there are three features, and the switcher and the feature choice need a shared place that does not belong to any one feature's toolbar.

## Decision

- **Top bar**: every Space screen gets a top bar on the window ground, above the inset card. It is the same 52px row as the workbench top bar ([0055](./0055-desktop-macos-native-style.md), [0063](./0063-remove-workbench-status-bar.md)), so switching between the workbench and a Space keeps the window's structure.
- **Space switcher** at the left: Space color tile, name, and chevron, in the style of the workbench's collapsed-sidebar Project name. It opens the Space menu from 0069 (every Space, `All Spaces`, `New Space...`, `Space settings`). A private Space shows the lock and `Only you` beside it.
- **Tabs** next to it, in a capsule track like the workbench tabs: `Tasks`, `Pages`, `Designs`, in that order. The selected tab is a flat thumb with no shadow ([0059](./0059-flat-selection-no-shadow.md)). `Tasks` is the default, and the last tab is remembered per person per Space. No icons or counts.
- **Right side**: the member avatar stack, `Invite`, and one primary button that follows the selected tab: `New Task`, `New Page`, or `New Design`.
- **Card**: the inset card of 0070 starts below the bar instead of 8px from the window top. Its header keeps only the controls of the selected tab. For `Tasks` that is the My tasks / All tasks switch and the List / Kanban layout switch ([0073](./0073-task-list-and-board-views.md)), with the filter row unchanged below. The headers of `Pages` and `Designs` are decided with their own screens.
- **Other Space screens** keep the bar: Task detail shows it with `Tasks` selected and keeps its breadcrumb header inside the card. The New Task dialog and Space settings open over the same layout.
- **Menus** on the bar (Space menu, members menu) render above the card, outside it.
- `Pages` and `Designs` show a one-line placeholder until their screens exist.

## Consequences

- `DeskTaskList` gains the top bar and a `tab` state (`tasks`, `pages`, `designs`). `DeskTaskDetail`, `DeskNewTask`, and the Space settings boards adopt the same layout.
- 0069's "the page title is the Space switcher" now means the top bar's switcher, not the card title. 0070's top gap of 8px becomes the top bar height.
- Open: whether the primary button should live in the bar or in each tab's own toolbar, and the content of the `Pages` and `Designs` cards.
