---
id: 0030
title: "Chat view: tool calls and thinking collapse to one line"
group: Chat view (draft 2026-11-27)
date: 2026-11-27
---

# 0030 Chat view: tool calls and thinking collapse to one line

## Background

Board [MainChat](../MainChat.dc.html): when the claude card switches to chat, it shows the same conversation as the terminal view. The data source and boundaries are in [ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md). The `Terminal | Chat` switch in the card header is also clickable in MainCards.

## Decision

**Tool calls and thinking**: collapse to one line, 28px high. From left to right: expand arrow, type icon, command or path (monospace), a one-sentence result summary, and a status dot at the end. Thinking only reads "Thinking · N s" and is collapsed by default.

## Rationale

The original README did not list a rationale separately.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
