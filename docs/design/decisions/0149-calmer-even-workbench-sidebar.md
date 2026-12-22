---
id: 0149
title: "Workbench sidebar: two type sizes, one row rhythm, one left edge, and red only for what needs you"
group: Workbench sidebar (decided 2026-12-16)
date: 2026-12-16
---

# 0149 Workbench sidebar: two type sizes, one row rhythm, one left edge, and red only for what needs you

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): the section heads with counts and arrows, the filled search field and the Inbox status groups are gone. Two type sizes and red only for what needs you stay.

> 2026-12-16. Revises the Space tile colors of [Decision 0055](./0055-desktop-macos-native-style.md), the sidebar spinner color of [Decision 0008](./0008-agent-status-colors.md) (reverted to `status-active` on 2026-12-17), and the helper row guide of [Decision 0083](./0083-terminal-peek.md) (Inbox tree). Keeps the sidebar structure of [Decision 0010](./0010-sidebar-inbox-spaces.md) (Bots, Spaces, Inbox grouped by status) and the trailing status dot of [Decision 0062](./0062-inbox-agent-icon-and-trailing-status.md). Web and Desktop.

## Background

The owner found the sidebar cluttered and its text a size smaller than the rest of the app. An audit of the code and the DeskShell board found:

- Five text sizes: 11/16, 12/16, 12/18, 13/18 and 14/20.
- More than ten row heights.
- Text starting at seven different left edges.
- Three levels of headers.
- Red for anything worth noticing, including a Space that is behind its remote.

Herdr App, which the owner finds harmonious, uses:

- A 240px sidebar.
- 13px titles in 30px rows.
- 11px times in one dim gray.
- Group headers as tall as the rows.

It looks calm because it has two sizes, one rhythm and one secondary color, not because its text is small.

The owner reviewed renders of the options listed under Rejected alternatives and kept the structure. Long Inbox titles truncate and show in full on hover.

## Decision

- **Type.**
  - Rows are 13px: Search, Bot, Space, worktree, Inbox, helper and Add phone.
  - The three section headers (Bots, Spaces, Inbox) are 12px semibold.
  - Computer headers, Inbox group labels and all metadata are 11px. Metadata covers the branch, times, counts, the Space or Bot before an Inbox title, the behind-remote count, `⌘K`, `⌘J` and the computer filter.
- **Rhythm.**
  - Rows are 30px. Nested rows (worktrees, helpers) are 26px. Headers are 24px.
  - Sections sit 20px apart.
- **One left edge.**
  - Header text starts 18px from the sidebar edge.
  - Row marks sit in an 18px slot at the same 18px, so every row's text starts at 44px.
  - Nested marks start at 44px, under their parent's text, and their text starts at 66px.
  - Search and Add phone use the same slot.
- **Search field.** It uses `radius-row` (10px), the shape of the selected row below it, instead of a capsule.
- **Color.**
  - Red marks only what needs you.
  - In the sidebar, the behind-remote count uses `fg-subtle`. The In progress braille spinner returns to `status-active` (amber-yellow) as in 0008, revised 2026-12-17 at the owner's request; tabs and pane headers keep the status colors of 0008.
  - Metadata is `fg-subtle`. On a selected row it steps up to `fg-muted`. In light mode on the selected fill, `fg-subtle` measures 4.56:1 and `fg-muted` 7.43:1. Every other pairing is at least 5.2:1.
- **Space rows.**
  - The letter tile is neutral: 18px, `fill-regular` with an `fg-muted` letter, instead of a color per Space. An offline computer's tiles use `fill-faint`.
  - A Space row does not show its default branch, only a different one.
  - A computer header has no online dot. An offline computer says so on the same line ("Offline 12 min").
- **Nesting.**
  - Helpers and worktrees hang off their parent on a rounded-elbow guide in `--line`.
  - The line runs under the parent's mark, each child branches in, and the last one ends in the elbow.
  - This replaces the left border with a radius on each row, which read as a bracket.

## Rejected alternatives

- **A 288px sidebar.** It shows two or three more characters and costs the main area 24px.
- **A status badge on the agent mark.** The dot gets small and is hard to read on colored marks.
- **Two-line Inbox rows.** They take about 45% more height per row.
- **No status dot where the group header already names the status.** The owner wants the dot.
- **Needs you on top with the ask as a second line, and agents grouped under their Space, indented or flat.** The owner keeps the status-grouped Inbox.
- **Other guides for nesting.** A dashed line, a solid line, a grouped fill and bullet dots were all rejected.
- **13/11 for everything.** The section headers lost their step over the group labels.
- **Text sizes 14/12 or 13/12.** With 14px rows, titles truncate earlier and the Idle group falls off the first screen.

## Consequences

- DeskShell is the shared shell of many Desk boards, so they all show this sidebar.
- The code still follows the previous board. These parts move to this decision:
  - `workbench-chrome.tsx` (Search, footer)
  - `bots-sidebar.tsx`
  - `split-sidebar.tsx` (headers, spacing)
  - `computer-filter.tsx`
  - `sidebar-computer-header.tsx`, `sidebar-spaces.tsx` and `sidebar-space-row.tsx`
  - `inbox-sidebar-rows.tsx`, including its bordered helper row
  - the sidebar rules in `styles.css`

  Their Gallery baselines change with them.

- "Default branch" needs the Space's default branch from the computer. Until it reports one, the code hides `main` and `master`.
