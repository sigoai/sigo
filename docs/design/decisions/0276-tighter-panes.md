---
id: 0276
title: "Panes give their room to the work: 4px gaps and a 36px title row"
group: Main window (decided 2027-01-02)
date: 2027-01-02
---

# 0276 Panes give their room to the work: 4px gaps and a 36px title row

> 2027-01-02, decided by the owner, who found the gaps of the workbench too large: the space to work in matters most. Boards: [DeskShell](../DeskShell.dc.html), [PaneCard](../PaneCard.dc.html), [DeskFiles](../DeskFiles.dc.html) and [DeskPaneResize](../DeskPaneResize.dc.html). Changes the sizes of [0168](./0168-main-window-one-tree-one-sheet.md); its cards stay.

## Background

- **The gap grew without a reason of its own.** It was 6px, and 4px above four panes ([0022](./0022-pane-card-geometry.md)). 0168 made it 8px for any number.
- **The title row was 44px to be level with the window controls.** Since the tabs are on top again ([0179](./0179-tabs-on-top-places-and-agents.md)), no pane is beside them.
- **The terminal kept 20px free at its bottom**, more than one row of text in every pane.

## Decision

- **Cards are 4px apart and 4px from the window edges**, for any number of panes, so adding one never moves the others by a changed gap. Files, pages and the Bot page follow the same gap.
- **A divider can be grabbed 2px over each pane beside it**, so its target stays 8px wide.
- **The title row of a pane is 36px**, and so is the one of the Files card beside it. Pages keep 44px, because without tabs their title row is level with the window controls.
- **The terminal keeps 8px free at its bottom**, the same as at its sides.
- **The browser has the same sizes** for panes, Files and their divider, as [0272](./0272-the-browser-has-the-desktop-window.md) asks. Its Workspaces pages still have their own frame.

Two panes one above the other get 44px back, between two and three rows of text.

## Alternatives

- **A 1px line between panes.** Focus is the background alone ([0138](./0138-pane-focus-by-background-only.md)), and two surfaces that touch are harder to tell apart.
- **Only a smaller gap.** It gives back 4px; most of the room was inside the cards.

## Corresponding check rules

`sigo-layout-machine` tests hold the gap and the target of a divider; `DeskShell.test.tsx` and `PaneResizeActions.test.tsx` hold the margins and the title row.
