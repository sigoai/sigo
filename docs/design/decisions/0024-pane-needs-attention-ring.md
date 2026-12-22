---
id: 0024
title: Amber outline on cards in Needs you state
group: Pane card (decided 2026-11-27)
date: 2026-11
---

# 0024 Amber outline on cards in Needs you state

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): no ring at all. A pane in a split that needs you and is not focused has a red dot after its name.

> Partly superseded by [0116](./0116-chat-quiet-by-default.md) (2026-12-11): the focused pane no longer gets the ring; the ring marks panes that need you and are not focused.

## Context

Sigo positions itself as an AI workbench, where each pane is an agent session object (decided 2026-11-27; renamed from "ADE" by [ADR-0055](../../adr/0055-ai-workbench-positioning.md)). So Desktop / Web panes changed from a 1px hairline grid to cards. The boards are [MainCards](../MainCards.dc.html) (dark, focus on the Needs you card) and [MainCardsLight](../MainCardsLight.dc.html) (light, focus on the zsh card). The original hairline-grid board Main has been deleted.

## Decision

**Needs you**: a card in Needs you state gets an amber outline ring (`needs-ring`), and the focused card also gets one. Focus no longer occupies the outline, so the two do not conflict. The amber outline stays low-saturation; the primary signal is still the status icon and the "Waiting for reply" bar at the bottom.

## Rationale

Focus no longer occupies the outline, so the amber outline can be reserved exclusively for "Needs you", and focused cards can have one too.

## Superseded decisions

None.

## Corresponding check rules

Pending check: amber only means Needs you (same kind of rule as "Agent status color semantics").
