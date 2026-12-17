---
id: 0044
title: Undo after closing a pane
group: Pane card (decided 2026-12-03)
date: 2026-12-03
---

# 0044 Undo closing a pane

> Superseded by [0152](./0152-close-keys-and-repeatable-undo.md) (2026-12-17): undo is repeatable and also covers tabs and Spaces.

## Background

ADR-0021 separated "close pane (keep running)" from "end terminal". After an accidental close, the terminal is still running, but users have to find it again and rebuild the split layout themselves (SIGO-280).

## Decision

- After "Close pane (keep running)" succeeds, a notice appears centered at the bottom of the pane area for about 8 seconds: "Closed pane 'name', the terminal is still running", with an "Undo ⌘⇧T" action.
- Only the most recent close in the current window is recorded. It does not span devices, and there is no multi-level stack. After the notice disappears, `⌘⇧T` remains valid until the next close.
- Undo puts the same terminal back into its original Space, original tab, and original split position. No new process is created.
- If the original position has been changed by another client, open a new tab in the original Space and put the terminal there, and explain why in the notice. If the terminal has exited or its permission has lapsed, the notice explains why it cannot be restored, and the current layout stays unchanged.
- "End terminal" cannot be undone.

## Rationale

Undo is limited to one level and applies only within the current window. The semantics stay simple and do not conflict with cross-device layout sync. When the original position cannot be restored, falling back to a new tab means users can always find the terminal.

## Superseded old decisions

None.

## Corresponding check rules

Pending check: none yet. Board: MainUndoClose.
