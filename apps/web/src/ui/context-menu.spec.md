---
board: DeskSidebarMenus
component: apps/web/src/ui/context-menu.tsx#ContextMenuContent
---

# ContextMenu

The menu that opens at the pointer on right-click (or Shift+F10 and the context-menu key). Board [DeskSidebarMenus](../../../../docs/design/DeskSidebarMenus.dc.html) draws the sidebar's menus; design decision [0160](../../../../docs/design/decisions/0160-sidebar-context-menus-and-one-menu-row.md). `DropdownMenu` and `Select` share the same row through `lib/overlay-shell.ts`, so a menu opened from a button looks the same as one opened by right-click.

## Structure

- Panel (`ContextMenuContent`): popover surface, 1px `line-overlay` border, `elevation-overlay`, `radius-card`, 4px inside, 200–280px wide.
- Row (`ContextMenuItem`): 28px, 8px either side, 8px gaps, `radius-inner`; 13/18 regular text in the popover text colour; a 14px icon in a 16px slot in `fg-muted`; an optional note on the right (`ContextMenuShortcut`) in 12px `fg-subtle`.
- Group label (`ContextMenuLabel`): 11/16, weight 500, `fg-subtle`.
- Footer: a fact under a separator in 12/16 `fg-subtle` that wraps and can't be focused (the Space row's branch and behind count).
- Separator (`ContextMenuSeparator`): 1px `line-overlay-divider`, edge to edge.

## Variants

- `variant="destructive"` rows use `danger` for text and icon; only for actions that can't be undone, last, after a separator.
- Sidebar menus per level (computer, Space, worktree, Inbox row, section header) are listed in decision 0160.

## States

The board has no state axes besides `theme`. It draws: a row under the keyboard cursor (`fill-strong`), a row that can't be used (`fg-disabled` with a note giving the reason), a footer, and the row a menu belongs to keeping its hover fill.

## Props mapping

| Board | Code | Note                                        |
| ----- | ---- | ------------------------------------------- |
| —     | —    | The board has no attributes besides `theme` |

## Tokens

- `surface-popover`, `fg-on-popover`: panel and text
- `line-overlay`, `line-overlay-divider`: border and separator
- `elevation-overlay`: shadow
- `fill-strong`: keyboard cursor and hover
- `fg-muted`: icons
- `fg-subtle`: notes, group labels, footer
- `fg-disabled`: rows that can't be used
- `danger`: destructive rows

## Accessibility

Radix gives the panel `role="menu"` and rows `role="menuitem"`; the panel is labelled with the object's name (the computer, Space or Inbox title). A row that can't be used is `aria-disabled` and keeps its reason in its accessible name through the note. The footer is plain text, outside the item list.

## Do not

- Do not use weight 500 or more, or `fg-muted`, for row text.
- Do not mix rows with and without icons in one menu.
- Do not hide a row only because it can't be used right now; disable it and say why.
- Do not use the danger style for actions that can be undone (Mute, Hide, Collapse).

## Deviations

- Code still draws the pre-0160 row until the 0160 code change lands: 14px weight 500 in `fg-muted`, selected rows weight 700 in the primary colour, 16px context-menu icons and 20px dropdown icons.
- The computer row, Inbox rows and worktree rows have no menu of their own yet; worktree rows reuse the Space menu ("Rename Space").
