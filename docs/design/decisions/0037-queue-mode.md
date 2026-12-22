---
id: 0037
title: "Queue mode: clear Needs you items one by one"
group: AI workbench experience (decided 2026-11-27)
date: 2026-11-27
---

# 0037 Queue mode: clear Needs you items one by one

> Superseded on the desktop by [0169](./0169-one-main-line-and-home.md) (2026-12-22): the stack on Home replaces the full-screen page and its button, and `⇧⌘J` goes to the next thing that waits. Mobile keeps this decision.

## Background

"Needs you" is Sigo's core action. Today it is an amber outline in a fixed grid plus ⌘J to jump. After handling one, you still have to find the next one yourself.

## Decision

- **Desktop / Web / iPad**: the entry points are the "Handle one by one (N)" button in the Inbox title bar and ⌘⇧J. Cards in Needs you state are shown one at a time in the center, and the rest are dimmed. After a reply, the next card appears automatically; esc exits. ⌘J keeps its "jump to next" behavior.
- **PTY size unchanged**: the queue shows the request card plus recent context. If there is a chat record, use chat view. If not, show the terminal scaled proportionally at its original PTY size, without resizing it up.
- **iOS / Android**: "Handle one by one (N)" at the top of Inbox enters full-screen paging, with one request card per page plus recent chat. After a reply, it turns to the next page automatically. Swiping left or right only skips and does not count as a reply.
- When the queue is empty, show a completion state and return to the original layout.

## Rationale

Handling one item at a time focuses attention on one card, so items can be cleared in sequence like an inbox, with no cost to finding the next one. Not changing the PTY size avoids disrupting the agent's layout and avoids triggering the size change of implicit take-over ([0012](./0012-implicit-take-control.md)). Swiping only skips, which fits [0014](./0014-swipe-harmless-actions-only.md).

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
