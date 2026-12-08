---
id: 0031
title: "Chat view: request card"
group: Chat view (draft 2026-11-27)
date: 2026-11-27
---

# 0031 Chat view: request card

## Background

Board [MainChat](../MainChat.dc.html): when the claude card switches to chat, it shows the same conversation as the terminal view. The data source and boundaries are in [ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md). The `Terminal | Chat` switch in the card header is also clickable in MainCards.

## Decision

**Request card**: when the terminal is blocked, a fixed amber card sits above the input box. It shows how long it has been waiting, the question text (`status.msg`), and "N more need you ⌘J". Core does not provide an option list yet, so the card only offers the keys `1`–`3`, `⏎`, `esc`, highlights no option, and adds "Handle in terminal", which switches back to the terminal view (board `requestMode=keys`). Once core provides request options, switch to a full-row option button per option (`requestMode=options`), still without highlighting.

## Rationale

Core does not give an option list, so options cannot be inferred or highlighted (consistent with "quick reply").

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
