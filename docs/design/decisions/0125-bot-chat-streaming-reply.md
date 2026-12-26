---
id: 0125
title: "Bot chat streams its reply: Markdown as it arrives, paced reveal, a live status line, Stop, and stick-to-bottom"
group: Bots (decided 2026-12-11)
date: 2026-12-11
---

# 0125 Bot chat streams its reply: Markdown as it arrives, paced reveal, a live status line, Stop, and stick-to-bottom

> Superseded by [0205](./0205-a-bot-is-one-calm-conversation.md) (2026-12-26): a Bot's conversation is Chat.

## Background

A Bot reply appeared only when the turn ended, rendered as plain text (`**bold**` showed literally), with `{bot.name} is thinking…` meanwhile. A turn can run for minutes, so the conversation looked stalled. The transport and protocol are decided in [ADR-0061](../../adr/0061-bot-turn-streaming.md). Boards [DeskBotChat](../DeskBotChat.dc.html), [IOSBotChat](../IOSBotChat.dc.html).

## Decision

- **Reply body**: the Live reply streams into the body as rendered Markdown. Unfinished syntax at the tail (an open `**`, code fence, link, or table row) is closed before rendering, so nothing flickers between raw and formatted text. Only the last block re-renders while text arrives.
- **Paced reveal**: arriving text is revealed at an even pace by grapheme or word (`Intl.Segmenter`, grapheme fallback where unavailable), never faster than it arrived and never more than about 300 ms behind it, so the reply catches up as soon as the turn ends. Text the device already missed (joining mid-turn, reload, reconnect), a hidden tab, and `prefers-reduced-motion` show text at once.
- **Live status line**: while the turn works, one quiet line above the body names the current step (`Thinking…`, `Reading MEMORY.md…`, a tool's label) with a pulsing dot; opening it lists the activity entries as they arrive. When the turn ends it collapses into `Worked for Xm ›` as in [0050](./0050-bot-chat-and-cards.md). Thinking text itself is never shown.
- **Stop**: as in [0108](./0108-chat-stop.md): while the Bot works and the draft is empty, Stop takes the Send slot (32px capsule on desktop and web, the 48px circle on the phone); `Stopping` while it waits; a stopped turn keeps its partial reply and ends with a quiet `Stopped` row. Typing brings Send back, and a message sent mid-turn steers the running turn as before.
- **Scroll**: while the reply streams, the conversation stays pinned to the bottom. Scrolling up releases the pin immediately and shows a `Jump to latest` pill above the composer; reaching the bottom again re-pins.
- **Accessibility**: the streaming reply is not announced token by token; the finished reply is announced once.
- **Platforms**: web, desktop, and mobile ship together.

## Rationale

Streaming is the expected feel of a chat with a model, and a visible current step tells the owner the Bot is working rather than stuck. [0033](./0033-chat-generating.md) forbids a character-by-character typing effect in the agent Chat view, where transcript sources arrive in blocks and a typing effect would be fake. Bot text is real model output arriving in bursts; pacing only evens out the bursts and is capped so it never holds text back.

## Superseded old decisions

Narrows [0033](./0033-chat-generating.md) to the agent Chat view: Bot chat reveals streamed text at a paced rate. Replaces the `{bot.name} is thinking…` placeholder. Complements [0050](./0050-bot-chat-and-cards.md) and [0108](./0108-chat-stop.md).

## Corresponding check rules

Pending check: Playwright covers a reload mid-turn, a second device joining mid-turn, and Stop keeping the partial reply; visuals rely on design review.
