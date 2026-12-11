---
id: 0032
title: "Chat view: input box"
group: Chat view (draft 2026-11-27)
date: 2026-11-27
---

# 0032 Chat view: input box

> Partly superseded by [0116](./0116-chat-quiet-by-default.md) (2026-12-11): the placeholder is `Message <agent>`; the hint line was already dropped by [0097](./0097-chat-composer-card-corners.md).

## Background

Board [MainChat](../MainChat.dc.html): when the claude card switches to chat, it shows the same conversation as the terminal view. The data source and boundaries are in [ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md). The `Terminal | Chat` switch in the card header is also clickable in MainCards.

## Decision

**Input box**: rounded box with a light fill. Placeholder text "Message claude; sending takes over the terminal". Bottom hint "⏎ send · ⇧⏎ newline · input goes to the same terminal". The send button is a filled indigo with a dark icon.

## Rationale

The original README did not list a rationale separately.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
