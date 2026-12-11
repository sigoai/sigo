---
id: 0036
title: Each row in the mobile Inbox is a summary card
group: AI workbench experience (decided 2026-11-27)
date: 2026-11-27
---

# 0036 Mobile Inbox: each row is a summary card

## Background

The design guidelines require Mobile to follow the card style. The iOS / Android Inbox is still a v1 list, and replying requires a long press to expand quick reply ([0013](./0013-quick-reply.md)).

> Amended by [0060](./0060-mobile-inbox-density-and-terminal-input.md) (2026-12-04): on phones the summary card is kept for Needs you rows only.

## Decision

- Each iOS / Android Inbox row becomes a summary card. Its fields match the desktop summary card ([0035](./0035-summary-card.md)): status, title, last line or question text, elapsed time, and worktree.
- ~~Summary cards in Needs you state carry reply keys `1`–`3`, `⏎`, `esc` directly and highlight no option; the question text sits just above the keys.~~ Replaced by [0057](./0057-mobile-inbox-cards-match-desktop.md): cards carry no keys, and replies happen in the detail view.
- The long press is kept and expands to show the last few lines of terminal output (the original quick-reply view).
- The segmented control at the top of card details is `Terminal | Chat | Changes` (changes see [0038](./0038-changes-view.md)).

## Rationale

The question text and the keys sit on the same card, so a reply no longer takes an extra step. The keys remain where the visible question is, which fits [0014](./0014-swipe-harmless-actions-only.md).

## Superseded old decisions

In [0013](./0013-quick-reply.md), "in Inbox, keys can only be sent by long-press": cards in Inbox in Needs you state now carry keys directly, and the long press is used only to see the end of the terminal output. Expanded reply from lock-screen notifications is unchanged.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
