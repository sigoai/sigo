---
id: 0084
title: "Title bar: 44px, free-standing 32px tabs with agent marks, one 6px spacing unit"
group: Workbench shell (decided 2026-12-08)
date: 2026-12-08
---

# 0084 Title bar: 44px, free-standing 32px tabs with agent marks, one 6px spacing unit

> Superseded on the desktop by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22): there is no title bar and no tab strip. Each card has its own title row, and the menu of its name lists the agents of the Space.

## Background

The tab bar was 52px tall with tabs in a `fill-regular` capsule track (segmented-control pattern, [0059](./0059-flat-selection-no-shadow.md)). Tabs were 28px inside a 34px track, so the tab read small while about 15px of empty ground sat between the tab and the pane card, more than the 6px pane gap. A segmented track also suggests "pick one of a few modes"; workbench tabs are open documents that close, reorder and overflow. Selected tabs were semibold, so switching changed text width and the strip jumped. Every tab started with the same 6px dot, so tabs were hard to tell apart at a glance.

## Decision

- **Height**: the title bar is 44px on Desktop and Web, and the sidebar header row matches it. A 32px tab sits with 6px above and below. Desktop traffic lights are centered on the same line (`trafficLightPosition.y` 16).
- **One spacing unit**: tab-to-card, pane-to-pane and card-to-window are all 6px (main area padding `0 6px 6px 6px`). Above 4 panes the pane gap still clamps to 4px ([0022](./0022-pane-card-geometry.md)).
- **No track**: tabs sit directly on the window ground. Unselected tabs are text only (`fg-muted`) with a `fill-hover` hover; the selected tab is `fill-strong` with `fg` (superseded by [0086](./0086-selected-tab-raised-surface.md): a raised `surface-float` capsule). Tabs, `+` and the close button are fixed-height controls, so they use `radius-capsule` ([0056](./0056-concentric-radius-scale.md) rule 3).
- **Stable width**: every tab uses weight 500; selection never changes weight.
- **Agent mark with status badge**: a 16px agent mark (Claude Code, Codex, Antigravity; the shell prompt glyph for plain shells) leads each tab. Status (`Needs you`, `In progress`) is a 7px badge on the mark, ringed in `surface-ground`. `Done` and `Idle` show no badge.
- **Width and overflow**: tabs size to content up to 220px. When the strip is full they shrink evenly to 120px, then the strip scrolls with edge fades and keeps the selected tab in view.
- **Close**: the close button shows on the selected tab only, inside padding that tab already reserves, so hovering never changes any tab width. Other tabs close by middle click or the context menu. `+` follows the last tab at the same 32px size.
- The Desktop title bar has one **Create** button after the tabs. Its `Terminal` action opens a shell tab immediately. `New terminal...` opens the form for choosing the destination, program, and placement. The sidebar header has no separate terminal-creation button.
- **Details out of the tab**: Agent, Space and branch go in the tab's tooltip, not in the tab label.

## Supersedes

The capsule track and semibold selected tab from [0059](./0059-flat-selection-no-shadow.md) no longer apply to the workbench tab bar; they still apply to real segmented controls (`Terminal | Chat`, settings segments).

## Follow-up

Hiding the pane title row when a tab holds a single pane (its title already lives in the tab) is a separate decision, with its own board state.
