---
id: 0222
title: "The Files card can be made wider or narrower by its edge"
group: Main window (decided 2026-12-28)
date: 2026-12-28
---

# 0222 The Files card can be made wider or narrower by its edge

> 2026-12-28, asked for by the owner. Rule: [M15](../rules/main-window.md). Amends [0168](./0168-main-window-one-tree-one-sheet.md), which fixed the card at 264px.

## Background

The right rail could be dragged from 280 to 480px ([0159](./0159-desktop-narrow-window-rail-and-sidebar.md)). When the main window was rebuilt around cards, Files became a card of 264px and the edge was left out. Long file names and paths are cut there, with no way to see more of them.

## Decision

- The gap at the left of the Files card can be dragged, and moved with the arrow keys once it has the focus. The card is 264px at first and goes from 220 to 480px. The width is remembered.
- The page keeps at least 480px. A smaller window takes from the card first and gives it back when there is room again.
- Inline, the panes and the Files card share one resizable group, so dragging the edge resizes both sides in real time while keeping the 8px gap constant (matching Bot home), and persists the final width on release.

## Rationale

Deferred pane resizing caused the Files card to overlap the panes while dragging left and left a blank void while dragging right, feeling broken compared to Bot home. Resizing both panels together inside `ResizablePanelGroup` keeps both cards aligned on every frame.

## Rejected alternatives

- **Only moving the Files card during drag.** Felt unresponsive when dragging left because the adjacent pane did not follow until release.
