---
id: 0090
title: "Chat composer: grows into a box, @ opens a file picker, pasted images sit inside"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0090 Chat composer: grows into a box, @ opens a file picker, pasted images sit inside

## Background

[0032](./0032-chat-input-box.md) and [0055](./0055-desktop-macos-native-style.md) fixed the one-line composer: a floating capsule with a filled send button and no `+` or microphone. [ADR-0012](../../adr/0012-chat-view-from-agent-transcripts.md) adds `@` file references and image paste ([ADR-0027](../../adr/0027-terminal-image-paste.md)) to the V1 Chat scope. Board [ChatComposer](../ChatComposer.dc.html).

## Decision

- **Growth**: one line stays a capsule. Several lines or any attachment turn it into a `radius-bubble` box with the send button pinned to the bottom right, so the shape matches the user bubble the message becomes. (Corners superseded by [0097](./0097-chat-composer-card-corners.md): `radius-card` at every height.)
- **`@` file picker**:
  - Typing `@` opens a picker above the caret on `surface-popover`: file icon, name with the typed part emphasised, folder on the right, the first row selected.
  - `↑↓` move, `⏎` inserts the file as an inline chip, `esc` closes the picker and keeps the text.
  - No `+` button is added; files come in through `@` and drag and drop.
- **Images**:
  - Paste or drop puts 56px thumbnails inside the box above the text. An uploading image dims and shows a progress ring; a ready image has a remove button on its corner.
  - Send stays available during upload: the message goes once uploads finish, and the caption says `Uploading N images · sends when it finishes`.
  - The same chips and thumbnails then appear in the sent bubble ([0089](./0089-chat-message-blocks.md)).

## Rationale

A chip and a thumbnail in the composer look like what will be sent, so the user can check references and screenshots before they go to the terminal. Keeping the send button live during upload matches how typing never waits on uploads in terminal image paste (ADR-0027) and saves a second click.

## Superseded old decisions

None. Extends [0032](./0032-chat-input-box.md).

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
