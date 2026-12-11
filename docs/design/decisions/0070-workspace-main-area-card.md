---
id: 0070
title: "Workspace screens sit in an inset card, like a pane card"
group: Workspaces (decided 2026-12-06)
date: 2026-12-06
---

# 0070 Workspace screens sit in an inset card, like a pane card

> 2026-12-06, decided by the owner: the Workspace main area should read as a card, like the terminal pane cards in the workbench and like Linear's content panel.

> **Revised 2026-12-06 by [0076](./0076-workspace-top-bar-tasks-documents-designs.md).** The card now starts below the Workspace top bar instead of 8px from the window top.

## Background

[0055](./0055-desktop-macos-native-style.md) spread the main area directly on the canvas with no framed card. The workbench later settled on pane cards floating on `surface-ground` ([0021](./0021-pane-card-shell.md), [0022](./0022-pane-card-geometry.md)). The Workspace Task list and Task detail still ran flush to the window edge on `surface-canvas`, so switching between the workbench and a Workspace changed the window's whole structure.

## Decision

- The Workspace Task list and Task detail render inside **one inset card** on `surface-ground`: 8px from the top, right and bottom window edges, 12px from the sidebar (the same left gap as pane cards), `radius-panel`, `surface-card`, a `line-hair` hairline and `elevation-rest`. No focus or attention stroke: there is only one card.
- The card header is 44 high with 16px left padding, so its center lines up with the 52px sidebar header.
- Overlays on a Workspace (New Task dialog, menus) keep their own surfaces over the card.

## Consequences

- Revises [0055](./0055-desktop-macos-native-style.md)'s "no bordered cards" rule for Workspace screens.
- `DeskTaskList` and `DeskTaskDetail` boards updated; `DeskNewTask` inherits it through its `DeskTaskList` import.
