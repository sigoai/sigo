---
id: 0091
title: "Chat view states: skeleton while loading, one centred message when Chat cannot show a conversation, a pill back to the latest"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0091 Chat view states: skeleton while loading, one centred message when Chat cannot show a conversation, a pill back to the latest

## Background

[ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md) has Chat open on the latest entries, page older ones in by cursor, stream new ones, and become unavailable with a reason when an agent version is unsupported or parsing keeps failing. It also says Codex terminals show that no conversation has started until the first message. The ChatThread board only drew an open conversation. Board [ChatThread](../ChatThread.dc.html).

## Decision

- **Loading**: a `fill-faint` skeleton in the shape of a conversation (bubbles, text bars, tool bars), bottom-aligned like the list. The composer stays usable, because input goes to the terminal either way.
- **Not started**: centred `No conversation yet` with `Messages you send here start one in this terminal.` The composer stays.
- **Unavailable**: centred `Chat isn't available for this terminal` with the reason, and `Open in terminal`.
- **Error**: `Couldn't load this conversation`, with `Try again` and `Open in terminal`.
- The centred states share one layout: a 40px icon disc, title, one line of body, actions. Unavailable and error hide the request card and the composer, so nobody types into a conversation they cannot see.
- **Loading earlier messages**: a 24px row with a spinner at the top of the list while the previous page loads; the list keeps its scroll position.
- **Jump to latest**:
  - When the user has scrolled up and new entries arrive, the list stays where it is. A capsule (`surface-float`, `elevation-overlay`) floats 10px above the bottom of the list with the count, `↓ 3 new messages`.
  - Clicking it, or scrolling to the bottom, removes it. At the bottom, new entries follow automatically.

## Rationale

A skeleton keeps the pane's shape steady while the first page loads, instead of flashing a centred spinner and then jumping to a bottom-aligned list. Unavailable and error offer the terminal because the terminal always works: Chat is only a view of it (ADR-0012). Pulling a user to the bottom while they read history is the most common streaming-chat annoyance, so the list never moves on its own while scrolled up.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
