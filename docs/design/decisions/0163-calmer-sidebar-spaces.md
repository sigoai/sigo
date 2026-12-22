---
id: 0163
title: "Sidebar: one weight per row state, headers that read as levels, quiet extras, and Spaces drawn as folders under computer parent rows"
group: Workbench sidebar (decided 2026-12-20)
date: 2026-12-20
---

# 0163 Sidebar: one weight per row state, headers that read as levels, quiet extras, and Spaces drawn as folders under computer parent rows

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): worktree rows and the Inbox section are gone, and only the branch in use is open. Computers stay parent rows and Spaces stay folders.

> 2026-12-20, decided by the owner after comparing the current sidebar with P1 (fixes within 0149) and P2 (P1 plus a calmer Spaces section) on MainCards and DeskShell `bots=localOffline`, in light palette [0162](./0162-lighter-neutral-light-palette.md) and dark. The owner picked P2. The same day the owner found the computer-to-folder level still unclear; of Q1 (indent only), Q2 (computer parent row) and Q3 (Q2 plus tree lines), checked against long names in the fixed 264px sidebar, the owner took Q2 with a 12px indent. Revises parts of [Decision 0149](./0149-calmer-even-workbench-sidebar.md), [Decision 0055](./0055-desktop-macos-native-style.md) (Space tiles) and [Decision 0009](./0009-unread-bold-no-dot.md) (unread weight). Keeps the Bots / Spaces / Inbox structure of [Decision 0010](./0010-sidebar-inbox-spaces.md), the trailing status dot of [Decision 0062](./0062-inbox-agent-icon-and-trailing-status.md), 0149's type sizes, row rhythm and elbow guide. Web and Desktop.

## Background

The owner still found the sidebar messy, most of all inside Spaces, with type that looked uneven. Measured on the DeskShell board:

- **Three weights for rows of one level.** Bot names 500 (600 with a count), Space names 400, Inbox titles 600 unread and 400 read.
- **Headers that do not read as levels.** Section headers (Bots, Spaces, Inbox) were 12/600 `fg-subtle`; computer headers (MacBook Pro) and Inbox group labels (Needs you 3) were both 11/500 `fg-subtle`, identical to each other and one pixel under the section headers.
- **Extras on the right.** A `+` on every computer header, an "All computers ▾" text menu, `↓4` behind-remote counts in the only monospace text of the sidebar, a filled Next chip, and a filled red count badge at weight 700, the heaviest element in the column.
- **Many kinds of marks.** Spaces alone mixed filled letter tiles and outline branch glyphs.
- **Board data drifted from the code.** The board hard-coded the tile letters H for sigo and B for acme-app; the code derives the letter from the name.

## Decision

### Whole sidebar

- **Headers read as levels.** Section headers (Bots, Spaces, Inbox) step up to `fg-muted`, 12/600. Inbox group labels stay 11/500 `fg-subtle` with their count. Computer labels are described under Spaces.
- **One weight per row state.** Rows are 400. A row that needs you or is unread is 500 (was 600; Bot names with a count were 600, without 500). Unread still reads heavier than read, as 0009 asks.
- **Bot count.** A red number (`status-attention`, 11/600, right-aligned), not a filled badge.
- **Inbox Next.** A quiet text button in `fg-subtle`, no fill.
- **Computer filter.** An icon button on the Spaces header, named "Filter by computer" with the tooltip "All computers", instead of the "All computers ▾" text menu. It opens the same menu.
- **New Space.** The `+` on a computer label appears on hover and keyboard focus only.

### Spaces

- **Computer parent row.** Each computer is a 30px row like a Space row: an outline computer glyph (15px, `fg-muted`) in the 18px mark slot, the name at 13/500 `fg`, and a 10px disclosure chevron at the end that collapses that computer's Spaces. An offline computer says so before the chevron (11px `fg-subtle`, "Offline 12 min").
- **Spaces sit one level in.** Space rows indent 12px (mark slot starts 20px into the row), worktree rows follow (text from 46px, guide under the Space mark). Tree lines from the computer (Q3) were left out: they need their own column and add lines to a calm area.
- **Names truncate.** Space and computer names end in an ellipsis; the branch label gives way first; an empty branch label takes no gap; the tooltip carries the full name, branch and behind count. The indent costs 12px of name width, about two letters.
- **Space mark.** An outline folder in `fg-subtle`, drawn at the same stroke as the worktree branch glyph, replaces the letter tile. The title bar of a collapsed sidebar shows the same folder before the Space name, instead of a colored letter tile.
- **Behind-remote count.** Leaves the row. It is in the row tooltip ("edgex-web · 4 commits behind remote") and the Space menu.
- **Branch.** Unchanged from 0149: shown only when it is not the default branch.

## Not changed

- The Bots / Spaces / Inbox structure, Inbox trailing status dots, the rounded-elbow guide for worktrees and helpers, the `radius-row` search field, 0149's 13 / 12 / 11 type sizes and 30 / 26 / 24 rhythm (computer rows now take the 30px Space rhythm).
- Inbox rows keep the 11px project name before the 13px title (0134 / 0149).

## Superseded old decisions

- [0149](./0149-calmer-even-workbench-sidebar.md): the neutral letter tile, the inline behind-remote count, section headers in `fg-subtle`, "header text starts 18px from the sidebar edge" for computer headers and the 24px computer header row, the resting "All computers" menu and per-computer `+`.
- [0055](./0055-desktop-macos-native-style.md): the Space letter tile, in the sidebar and in the collapsed title bar.
- [0009](./0009-unread-bold-no-dot.md): unread weight 600 becomes 500; unread is still the heavier weight.

## Corresponding check rules

- DeskShell board renders (`pnpm design:render DeskShell`, MainCards) show the rules above; Gallery baselines for the sidebar move when the code follows.
- Pending check: collapsing one computer, hover-only `+`, the filter icon's accessible name and the row tooltip need design review in the running app; static boards cannot show hover.
