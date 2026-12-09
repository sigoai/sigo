---
id: 0096
title: "Chat view: one centred reading column, at most 720 wide"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0096 Chat view: one centred reading column, at most 720 wide

## Background

[ChatThread](../ChatThread.dc.html) filled the pane edge to edge. In a single pane on a wide window (Desktop, Web) assistant lines ran past 1,500px, the user bubble sat far from the reply, and status dots drifted to the far edge: hard to read and tiring to scan. [0055](./0055-desktop-macos-native-style.md) already caps body text at 680 for Bot chat ([DeskBotChat](../DeskBotChat.dc.html)).

## Decision

- Messages, the loading skeleton, the running strip, the request card and the composer sit in one column, centred in the pane, at most **720** wide including their existing gutters (list 20, strip, card and composer 12). Body text therefore stops at 680, as in 0055.
- The list still scrolls the full pane width, so the scrollbar stays at the pane edge; the jump-to-latest pill stays centred in the pane.
- Below 720 nothing changes: split panes and phones keep the full-width layout.

## Rationale

A line length near 680 keeps reading comfortable, and matches Bot chat, so the two chat surfaces read alike. Keeping the gutters inside the cap leaves the composer in the same relation to the text in narrow and wide panes.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
