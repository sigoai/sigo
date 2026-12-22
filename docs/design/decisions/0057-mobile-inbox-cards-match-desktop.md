---
id: 0057
title: Reply keys appear only where the options are visible
group: AI workbench experience (decided 2026-12-03)
date: 2026-12
---

# 0057 Reply keys appear only where the options are visible

> Amended by [0174](./0174-options-are-equal-and-answered-where-they-are-read.md) (2026-12-23): the first card of the phone's Inbox shows its options and takes the answer.

> 2026-12-03, decided by the owner: Inbox cards on iPad and phone match the desktop, and key sequences such as `1 2 3` are handled by one rule across all platforms.

> Amended by [0060](./0060-mobile-inbox-density-and-terminal-input.md) (2026-12-04): on phones only Needs you rows keep the full summary card; other groups use compact two-line rows. The iPad sidebar is unchanged.

## Background

[0036](./0036-mobile-inbox-summary-cards.md) let "Needs you" summary cards carry `1`–`3`, `⏎`, and `esc` directly. The chat page and the request cards in queue mode (the key state of `RequestCard`) show the same row of keys. Keys alone are just keys. These places show only the question sentence, not which option 1, 2, or 3 corresponds to. To decide how to answer, users have to check the context in the terminal, and a wrong press sends input straight to the terminal. As a result, the "Needs you" summary cards are about 60% taller, and a phone screen fits only two of them.

## Decision

Divided into three categories, by whether the option text can be seen next to the key:

- **List**: the iOS, Android, and iPad sidebar Inbox cards match the desktop summary card ([0035](./0035-summary-card.md)): status, title, question text or last sentence, elapsed time, and worktree, with no reply keys. "Needs you" is still marked by the question text with a `?` prefix and a status-colored outline. On iPad, tapping a sidebar card opens the corresponding terminal in the right column.
- **Request card** (chat page, queue mode, and the desktop ChatThread / PaneCard chat view): `RequestCard` has only two states.
  - Option state (default): one button per option, showing the number and the option text. Pressing sends the corresponding key.
  - Terminal state: when the option text cannot be read, only state that the options are in the terminal, and provide a "Handle in terminal" entry. Do not show bare keys.
  - Both states keep "Handle in terminal".
- **Keys stay where the terminal is visible**: the key bar at the bottom of the terminal page (`esc ctrl tab ↑ ↓ ⏎`) and the long-press quick reply (which shows the end of the terminal) are unchanged. Lock-screen notifications carry the end of the terminal, but their actions follow the system convention and write out the option text.

## Rationale

Options need context to know how to answer. Placing keys where the options are visible reduces the risk of accidental sends. With one card structure shared across the three platforms, there are fewer states to draw and implement, which also matches the direction of "powerful features, simple UI". The option state depends on parsing option text out of the terminal. Until that parsing is done, implementation starts with the terminal state.

## Superseded old decisions

- In [0036](./0036-mobile-inbox-summary-cards.md), "summary cards for Needs you items carry reply keys directly". The rest of 0036 (summary card fields, long press, the detail segmented control) is unchanged.
- The key state of `RequestCard` (a row of `1`–`3`, `⏎`, `esc`) is replaced by the terminal state.

## Corresponding check rules

Pending check: no automated check yet; relies on design review.
