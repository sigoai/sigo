---
id: 0097
title: "Chat composer: card corners, like the request card and Textarea"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0097 Chat composer: card corners, like the request card and Textarea

## Background

[0032](./0032-chat-input-box.md), [0055](./0055-desktop-macos-native-style.md) and [0090](./0090-chat-composer-files-and-images.md) drew the Chat composer as a full capsule that turns into a `radius-bubble` box when it grows. In the Chat column it sits right under the request card and running strip (both `radius-card`), and next to them the capsule read as too round. Multi-line fields elsewhere (`Textarea`) use `radius-card`; capsules are for one-line controls (inputs, buttons, chips). Boards [ChatThread](../ChatThread.dc.html) and [ChatComposer](../ChatComposer.dc.html).

## Decision

- The Chat composer box uses `radius-card` (12) at every height: one line, several lines, with attachments.
- The send button stays a 36px circle; height, padding, `surface-float`, `elevation-rest` and the hairline are unchanged.
- Bot chat's `MessageComposer` is not changed by this decision.

## Rationale

The composer is a multi-line text field, so it takes the field radius, and the stack at the bottom of Chat (strip, request card, composer) now shares one corner.

## Superseded old decisions

The growth rule in [0090](./0090-chat-composer-files-and-images.md) (one line stays a capsule, taller turns `radius-bubble`), for the Chat composer only.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
