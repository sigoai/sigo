---
id: 0025
title: Card header
group: Pane card (decided 2026-11-27)
date: 2026-11
---

# 0025 Card header

## Context

Sigo positions itself as an AI workbench, where each pane is an agent session object (decided 2026-11-27; renamed from "ADE" by [ADR-0055](../../adr/0055-ai-workbench-positioning.md)). So Desktop / Web panes changed from a 1px hairline grid to cards. The boards are [MainCards](../MainCards.dc.html) (dark, focus on the Needs you card) and [MainCardsLight](../MainCardsLight.dc.html) (light, focus on the zsh card). The original hairline-grid board Main has been deleted.

## Decision

**Card header**: 34px tall; from left to right: status icon, title (preferring `status.title`), `agent · worktree · branch`, and the `Terminal | Chat` segmented switch. A terminal with no chat record has "Chat" greyed out, with a hover explaining why ([ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md)). Split, maximize and close appear only on hover or focus. Clicking the card header moves focus to this card.

## Rationale

The original README did not list a rationale separately.

## Superseded decisions

None.

## Corresponding check rules

Pending checks: no automated check yet; relies on design review.
