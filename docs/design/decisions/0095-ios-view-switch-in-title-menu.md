---
id: 0095
title: "iOS: Terminal / Chat / Changes switch from the title menu, not a segmented control"
group: Chat view (decided 2026-12-09)
date: 2026-12-09
---

# 0095 iOS: Terminal / Chat / Changes switch from the title menu, not a segmented control

> Superseded by [0139](./0139-ios-view-switch-in-more-menu.md) (2026-12-15): the Terminal / Chat choice and `Changes` moved to the `More` menu. The removal of the segmented row below the bar stands.

## Background

[0034](./0034-chat-ios.md) and [0038](./0038-changes-view.md) put a glass `Terminal | Chat (| Changes)` segmented control on its own row below the iPhone navigation bar. The row takes about 50pt, and the conversation scrolls under it, so the pill sits on top of message text. Boards [IOSChat](../IOSChat.dc.html) (`viewMenu`), [IOSTerminal](../IOSTerminal.dc.html) and [IOSChanges](../IOSChanges.dc.html).

## Decision

- **The title is the switch.** The title block (title, then subtitle) is one button of at least 44pt. The subtitle starts with the current view in `fg-muted` weight 600, then the existing subtitle and a small chevron, e.g. `Chat · claude · sigo-13 ⌄`.
- **Tapping it opens a menu** under the title: `Terminal`, `Chat`, `Changes`, 44pt rows with an icon, the current view checked in `accent`, and the changed-file count on `Changes`. It is a `surface-float` panel with `elevation-overlay` and no backdrop dim.
- The segmented row is removed. Content starts right under the header: Chat at 112pt, Terminal at 110pt. When another device types, Terminal shows its note in a row under the header and starts at 148pt.
- The Changes file view keeps its plain title: its back button returns to the list, and switching views happens from the list.
- Desktop and Web keep the segmented control in the pane card header.

## Rationale

Switching views is less frequent than reading. A row that is always visible and covers content costs more than an extra tap. The title menu is a native iOS pattern, takes no extra row, fits three views, and still says which view is open.

## Superseded old decisions

- [0034](./0034-chat-ios.md): the segmented control below the navigation bar.
- [0038](./0038-changes-view.md): the phone part of the `Terminal | Chat | Changes` segmented control.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
