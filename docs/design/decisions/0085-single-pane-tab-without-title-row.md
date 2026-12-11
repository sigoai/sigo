---
id: 0085
title: "Single-pane tab: the card drops its title row; meta, view switch and Pane menu move to the title bar"
group: Pane cards (decided 2026-12-08, superseded by 0115)
date: 2026-12-08
---

# 0085 Single-pane tab: the card drops its title row; meta, view switch and Pane menu move to the title bar

> Superseded by [0115](./0115-pane-title-row-stays-on-the-card.md) (2026-12-10): every pane card keeps its title row; the title bar holds no pane controls.

## Background

After [0084](./0084-title-bar-tabs-without-track.md) the tab carries the agent mark, title and status badge. A tab with one pane still drew the card's own 32px title row, repeating the same mark, title and status right below the tab. Most tabs hold one pane, so the repeated row cost every terminal about 32px of height for nothing.

## Decision

- **When a tab holds exactly one pane**, the pane card has no title row. The card starts directly with terminal content; its footer (request strip, offline notice) stays.
- **Controls move to the right end of the title bar**, in this order: meta (`<agent> · <Project> · <branch>`, `fg-subtle`, 12px), the `Terminal | Chat` segmented control when a chat view exists, and the Pane menu `⋯`. Conditional indicators (`<Device> is observing`, decision 0063) stay to their right.
- **Status** shows only as the tab's badge; the card keeps its focus surface and attention border.
- **Splits bring the title row back** on every card, because cards then need to be told apart and focus must be visible per card. Leaving a split (closing down to one pane, or Zoom pane) hides it again; the title bar controls follow the remaining or zoomed pane.
- **Drag to rearrange** ([0082](./0082-pane-drag-rearrange.md)) starts from the title row, so a lone pane has nothing to rearrange; splitting is still available from the Pane menu and shortcuts.

## Board

`DeskShell` state `paneLayout = single`; `PaneCard` prop `head = false`.
