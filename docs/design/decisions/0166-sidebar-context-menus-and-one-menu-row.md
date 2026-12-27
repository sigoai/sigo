---
id: 0166
title: "Every sidebar level has its own right-click menu, and every menu uses one row: 28px, 13px regular text, a 14px muted icon, a quiet note on the right"
group: Visual (decided 2026-12-20)
date: 2026-12-20
---

# 0166 Every sidebar level has its own right-click menu, and every menu uses one row: 28px, 13px regular text, a 14px muted icon, a quiet note on the right

> Partly superseded by [0168](./0168-main-window-one-tree-one-sheet.md) (2026-12-22, desktop): worktrees are not rows any more, so their menu is behind the branch in the title menu, and a computer menu starts with New Space. The menu row itself stays.

> 2026-12-20. After [Decision 0163](./0163-calmer-sidebar-spaces.md) made computers parent rows over their Spaces, the owner asked for right-click on both levels, with a different menu for each, and said the menus that already exist (the Space menu, the Inbox ⋯ menu) should share one font size and weight. Drawn on the `DeskSidebarMenus` board; DeskShell's Inbox row menu and tab "+" menu follow it. The owner accepted it the same day and chose to apply the row to every menu in the app (context menus, dropdowns, selects), not only the sidebar's; icons and the menu contents stay as proposed.

## Background

- The computer row, Inbox rows and Bot rows have no right-click menu. A worktree row reuses the Space menu, which says "Rename Space".
- The actions a computer row could offer exist, but in other places: New Space and worktrees are hover buttons, filtering is in the Spaces header menu, collapsing is the chevron.
- Menu rows in code are 14px, weight 500, in `fg-muted`; a selected item turns weight 700 in the primary colour. Context menu icons are 16px and dropdown icons 20px, and the two kinds style their group labels differently. Sidebar rows are 13px regular since 0163, so a menu opened from the sidebar looks larger and heavier than the rows it belongs to.
- The Inbox ⋯ menu draws "Mute this terminal" in the danger colour, though Unmute undoes it.

## Decision

### One menu row (every menu in the app)

- **Panel**: popover surface, 1px `line-overlay` border, `elevation-overlay`, `radius-card`, 4px inside, 200–280px wide.
- **Row**: 28px tall, 8px either side, 8px gaps, `radius-inner`. Text 13/18, weight 400, in the popover text colour (`fg-on-popover`), never muted.
- **Icon**: 14px in a 16px slot, `fg-muted`. Within one menu either every row has an icon or none does. Agent and provider logos fill the 16px slot.
- **Two-line choice**: a choice that needs a description under its name (a permission mode, a workspace with its plan) keeps two lines: the name in the row's 13/18 text, the description 12/16 `fg-subtle`, 5px above and below. Everything else is one 28px line.
- **Note** on the right: 12px `fg-subtle`. It holds a shortcut (⌘T), a scope ("Push only") or the reason a row can't be used ("Offline", "Not installed").
- **Hover and keyboard cursor**: `fill-strong` behind the row; the text keeps its weight and colour.
- **Selected**: a check (after the label in selects, in the leading slot for checkbox and radio menu items); the text keeps its weight and colour.
- **Can't be used**: the row stays, in `fg-disabled`, and its note says why. Rows are not hidden for a passing state, so the menu keeps its shape.
- **Group label**: 12/16 (was 11/16 before [0215](./0215-one-text-scale-at-its-true-size.md)), weight 500, `fg-subtle`, 6px above and 2px below.
- **Footer**: a fact about the object, not an action, under a separator: 12/16 `fg-subtle`, wraps, can't be clicked or focused.
- **Separator**: 1px `line-overlay-divider`, running edge to edge (`margin: 4px -4px`).
- **Danger**: `danger` text and icon, last, after a separator, only for actions that can't be undone; a label that asks for confirmation ends in "…". Mute, hide, collapse, and a delete that can be restored (Tasks, Explainers, Documents, Labels, Statuses) are not danger rows; removing a person from a Workspace and ending a terminal are.
- **Labels**: sentence case, verb first; "…" when the action opens a dialog that asks for more (New worktree…, Computer settings…).

### Sidebar menus

The menu opens at the pointer. The row it belongs to keeps the hover fill while the menu is open. Each level offers only its own actions:

| Right-click on                 | Rows                                                                                                                     | Footer                                                                                                                          |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Computer row, this computer    | New Space · Show only this computer · Collapse ｜ Computer settings…                                                     | —                                                                                                                               |
| Computer row, another computer | New Space · Show only this computer · Collapse ｜ Show in My computers. Offline: New Space can't be used, note "Offline" | —                                                                                                                               |
| Space row                      | Rename · Open in Finder · Copy path ｜ New worktree… · Open worktree…                                                    | The branch (the row leaves the default one out), then "N commits behind remote" when behind; no footer outside a Git repository |
| Worktree row                   | Rename · Open in Finder · Copy path                                                                                      | "Worktree of {Space} on {full branch}"                                                                                          |
| Inbox row                      | Pin · Mark as read (or Mark as unread) · Remind in 1 hour ｜ Mute, note "Push only"                                      | —                                                                                                                               |
| Section header (Bots)          | New Bot · Hide from sidebar                                                                                              | —                                                                                                                               |

- Show only this computer sets the Spaces filter; when the filter already shows only this computer, the row reads "Show all computers".
- Collapse reads "Expand" on a collapsed computer.
- Computer settings… opens Settings › General (This computer). Show in My computers opens that computer on the My computers page.
- Open in Finder follows the platform name ("Open in File Explorer", "Open in File Manager") and appears only on Desktop for a computer whose folders it can open; Copy path is on every computer.
- New worktree… and Open worktree… act on the Space that was right-clicked, not the focused one. Outside a Git repository both stay, with the note "Not a Git repository".
- Mark as read and Mark as unread say the opposite of the row's state. Right-click and the row's ⋯ button open the same Inbox menu.

## Exceptions to earlier decisions

- [Decision 0163](./0163-calmer-sidebar-spaces.md): the behind-remote count leaves the context menu's label row for the footer, which also carries the branch.
- SIGO-278 (DeskShell Inbox menu): "Mute" with the note "Push only" replaces "Mute · Turn off push only"; the read item toggles instead of being disabled for unread rows.
- The overlay contract in `apps/web/src/ui/lib/overlay-shell.ts` (bold selected rows in the primary colour, `text-body-lg` medium rows) is replaced by the row above.

## Not covered

- Actions that don't exist yet are left out of every menu: removing or hiding a Space, removing a worktree, pulling from the remote, renaming a computer, starting or stopping a cloud computer.
- Bot rows still have no menu.
- Mobile action sheets.

## Checks

- Every sidebar row that is a link or button opens its own menu on right-click (and on Shift+F10 / the context-menu key).
- A menu row never uses weight 500 or more, and never `fg-muted` for its text.
- No menu mixes rows with and without icons.
- A row that can't be used has a note that says why.
