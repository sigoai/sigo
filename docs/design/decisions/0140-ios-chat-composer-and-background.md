---
id: 0140
title: "iOS Chat: native photo and paste actions, compact drafts, and a separate background strip"
group: Chat view (decided 2026-12-15)
date: 2026-12-15
---

# 0140 iOS Chat composer and background work

## Decision

- The attach button opens a native action sheet with **Photo Library** and **Paste Image**. The native text field handles text paste and IME composition. Selected images appear as removable 64pt thumbnails inside the capsule. Pending uploads and failed attachments must be resolved before Send. Removing a pending image cancels its upload. A failed send keeps the attachments in the draft.
- A focused short draft stays in the 44pt control row. A draft that measures wider than its slot lifts above the controls, shows up to four lines and then scrolls. A waiting request folds to a single 44pt row while the keyboard is visible. Tapping that row dismisses the keyboard and reveals the request.
- A matching file name highlights the matching spans in the suggestion list. The editor keeps its native text behavior. Sent terminal image references can be read from the Computer using the current terminal's Files access; a bridge history that carries only an image reference uses a placeholder.
- The bottom stack carries background work separately from conversation messages. Three or more running items collapse into a summary. The strip hides while the keyboard is visible to leave space for the draft and current messages. The stream retains where background work started and keeps historical results accessible.

## Related decisions

Updates the image entry point and running strip in [0094](./0094-ios-chat-states.md) for iOS. Extends [0136](./0136-chat-background-strip.md) to the phone layout.
