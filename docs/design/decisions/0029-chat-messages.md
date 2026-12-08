---
id: 0029
title: "Chat view: message style"
group: Chat view (draft 2026-11-27)
date: 2026-11-27
---

# 0029 Chat view: message style

## Background

Board [MainChat](../MainChat.dc.html): when the claude card switches to chat, it shows the same conversation as the terminal view. The data source and boundaries are in [ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md). The `Terminal | Chat` switch in the card header is also clickable in MainCards.

## Decision

**Messages**: user messages are right-aligned in a light-tinted bubble. Assistant text has no bubble and sets directly as body text; inline code uses monospace on a light background. At a conversation switch (`/clear`, resume), insert a divider "New conversation · time".

## Rationale

The original README did not list a rationale separately.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
