---
id: 0115
title: "A pane card keeps its title row in a single-pane tab; meta, view switch and Pane menu stay on the card"
group: Pane cards (decided 2026-12-10)
date: 2026-12-10
---

# 0115 A pane card keeps its title row in a single-pane tab; meta, view switch and Pane menu stay on the card

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): the title row is 44px and level with the window controls. The branch and the pane menu open from the name, and one button turns Terminal into Chat and back.

> 2026-12-10, decided by the owner after trying 0085 in the app.

## Background

[0085](./0085-single-pane-tab-without-title-row.md) removed the card's title row when a tab holds one pane, and moved its meta, `Terminal | Chat` and Pane menu `⋯` to the right end of the window title bar. In use, `⋯` at the far end of the title bar was easy to miss: it sat apart from the pane it acts on, next to window controls. It also moved whenever the tab was split or joined again.

## Decision

- **Every pane card has its title row**, whether its tab holds one pane or several: agent mark, title, meta, status, the `Terminal | Chat` control when a chat view exists, and the Pane menu `⋯` at the right end of the row.
- **The window title bar holds no pane controls.** It keeps the tabs and the conditional indicators (`<Device> is observing`, decision 0063).
- Drag to rearrange ([0082](./0082-pane-drag-rearrange.md)) starts from the title row as before.

## Rationale

- A control is found where its subject is: the menu of a pane belongs on the pane.
- Controls that stay in one place whether or not the tab is split are learned once.
- The 32px row costs less than a menu that is hard to find.

## Superseded old decisions

[0085](./0085-single-pane-tab-without-title-row.md) in full. `DeskShell` loses the `paneLayout` state and `PaneCard` the `head` prop that drew it.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
