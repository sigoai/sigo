---
id: 0097
title: "Chat composer: a two-row box with card corners, text above a toolbar"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0097 Chat composer: a two-row box with card corners, text above a toolbar

## Background

[0032](./0032-chat-input-box.md), [0055](./0055-desktop-macos-native-style.md) and [0090](./0090-chat-composer-files-and-images.md) drew the Chat composer as a full capsule that turns into a `radius-bubble` box when it grows. In the Chat column it sits right under the request card and running strip (both `radius-card`), and next to them the capsule read as too round. Multi-line fields elsewhere (`Textarea`) use `radius-card`; capsules are for one-line controls (inputs, buttons, chips). Boards [ChatThread](../ChatThread.dc.html) and [ChatComposer](../ChatComposer.dc.html).

A one-line capsule with a caption under it also looked thin and busy at the bottom of a wide Chat; desktop chat apps (Codex among them) use a taller box with the text on top and the controls in a row below.

## Decision

- **Shape**: `radius-card` (12) at every height, `surface-float`, `elevation-rest` and the hairline, padding 12 / 8 / 8.
- **Text row** on top, indented 8 inside the box: one line when empty, grows to eight lines, then scrolls. Pasted images sit above it inside the box (0090).
- **Toolbar** below, 32 high: a 28px ghost `+` (`fg-muted`, "Add image or file") on the left opens image and file-reference choices; on the right, status text when there is some (`Uploading 1 image · sends when it finishes`, `fg-subtle`), then a 32px circular Send.
- **Send** is `fill-regular` with a `fg-muted` arrow and disabled while the draft is empty, and `fill-primary` once there is text. Its tooltip carries the keys (`Send (⏎) · New line (⇧⏎)`).
- **No caption** under the box: the placeholder (`Message claude; sending takes control`) already says where the text goes.
- Bot chat's `MessageComposer` is not changed by this decision.

## Rationale

The composer is a multi-line text field, so it takes the field radius, and the stack at the bottom of Chat (strip, request card, composer) now shares one corner. Text above controls gives the draft the full width and keeps attachments and Send in fixed places as the draft grows. A quiet Send while empty shows there is nothing to send yet, without a disabled-looking box.

## Superseded old decisions

For the Chat composer only: the growth rule in [0090](./0090-chat-composer-files-and-images.md) (one line stays a capsule, taller turns `radius-bubble`), the caption under the composer, and the "no `+`" rule of [0032](./0032-chat-input-box.md) and [0055](./0055-desktop-macos-native-style.md).

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
