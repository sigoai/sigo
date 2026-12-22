---
id: 0022
title: Pane card geometry
group: Pane card (decided 2026-11-27)
date: 2026-11-27
---

# 0022 Pane card geometry

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): cards are 8px apart and from the window edges, with a 0.5px `line` around each.

## Context

Sigo positions itself as an AI workbench, where each pane is an agent session object (decided 2026-11-27; renamed from "ADE" by [ADR-0055](../../adr/0055-ai-workbench-positioning.md)). So Desktop / Web panes changed from a 1px hairline grid to cards. The boards are [MainCards](../MainCards.dc.html) (dark, focus on the Needs you card) and [MainCardsLight](../MainCardsLight.dc.html) (light, focus on the zsh card). The original hairline-grid board Main has been deleted.

## Decision

**Card geometry**: 6px gap between cards, 10px corner radius, a 1px outline ring (`box-shadow: 0 0 0 1px`, does not take layout space), and no shadow. Even a single pane is a card: a 6px ground margin on all sides, rendered according to focus; a single terminal page is the same. When there are more than 4 panes, the gap shrinks to 4px, prioritizing terminal columns.

## Rationale

Tightening the gap beyond 4 panes prioritizes terminal columns. Making a single pane a card too keeps the shell (sidebar, tab bar, bottom bar) and the panes distinguishable under any layout: when a single pane fills the area, the terminal sits directly on ground, and the whole main area looks like one card, contradicting decision 0021 "only panes are cards" (owner decided 2026-11-28, SIGO-155).

## Superseded decisions

Superseded: the 1px hairline grid; "a single pane fills the area, no card" (replaced by SIGO-155 on 2026-11-28).

## Corresponding check rules

Pending checks: no automated check yet; relies on design review.
