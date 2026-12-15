---
id: 0034
title: iOS chat view
group: Chat view (draft 2026-11-27)
date: 2026-11-27
---

# 0034 iOS chat view

> Partly superseded by [0095](./0095-ios-view-switch-in-title-menu.md) (2026-12-09): the `Terminal | Chat` segmented control below the navigation bar is gone; the title opens a view menu. Since [0139](./0139-ios-view-switch-in-more-menu.md) (2026-12-15), the choice is at the top of the `More` menu.

## Background

Board [MainChat](../MainChat.dc.html): when the claude card switches to chat, it shows the same conversation as the terminal view. The data source and boundaries are in [ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md). The `Terminal | Chat` switch in the card header is also clickable in MainCards.

## Decision

**iOS** ([IOSChat](../IOSChat.dc.html)): on the phone, an agent terminal opens in chat view by default. Below the navigation bar is a glass segmented control `Terminal | Chat`, which jumps to and from [IOSTerminal](../IOSTerminal.dc.html). On the terminal page, the segmented control and the "just typed" hint share one row. Chat is bottom-aligned, with the newest message at the bottom; earlier content scrolls up into a top fade zone. Body text is 16pt, tool-call rows are 40pt high. Request card corner radius is 20pt, and key and option buttons are 44pt high. "1 more" jumps back to Inbox, and "Handle in terminal" switches to the terminal page. Chat view does not show the key bar; the input box is the system input box (Chinese IME works directly), and the key bar appears only in terminal view.

## Rationale

The input box uses the system input box so that the Chinese IME works directly.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
