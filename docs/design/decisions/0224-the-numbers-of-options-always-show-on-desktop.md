---
id: 0224
title: "The numbers of options always show, and are fainter while they do not work"
group: Chat (decided 2026-12-28)
date: 2026-12-28
---

# 0224 The numbers of options always show, and are fainter while they do not work

> 2026-12-28, decided by the owner on a comparison of both. Rules: [A5 and A6](../rules/answering.md). Boards: [RequestCard](../RequestCard.dc.html), `longPermission`, and [BotDecisionCard](../BotDecisionCard.dc.html), `agentQuestion`. Replaces one part of [0221](./0221-a-permission-of-codex-reads-like-a-card.md).

## Background

A question that came while the message field had the focus showed no numbers. A click somewhere else brought them and moved the words by 20px. It looked like a mistake, not like a rule.

## Decision

- **The numbers are always there**, in their own column, so the words never move.
- **While a digit goes into the message field, they are at 55%.** They come to full strength when they work. This is how a control that cannot be used looks, so 4.5:1 does not apply to it.
- When the keys work does not change (rule A6). A screen reader hears the key only while it works.

This holds on Desktop and on Web, also for the card of an agent that works for a Bot. On Web the numbers work with the focus on the card (rule A17). The phone has no numbers.

## Rejected alternatives

- **Numbers that come and go** (0221). See above.
- **Numbers of one strength.** They would promise a key that types a digit instead.
