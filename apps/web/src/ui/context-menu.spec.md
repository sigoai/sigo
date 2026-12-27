---
board: DeskSidebarMenus
component: apps/web/src/ui/context-menu.tsx#ContextMenuContent
---

# ContextMenu

The menu that opens at the pointer on right-click (or Shift+F10 and the context-menu key). Board [DeskSidebarMenus](../../../../docs/design/DeskSidebarMenus.dc.html) draws the sidebar's menus; design decision [0166](../../../../docs/design/decisions/0166-sidebar-context-menus-and-one-menu-row.md). `DropdownMenu`, `Menubar` and `Select` share the same panel and row through `lib/overlay-shell.ts`, so a menu opened from a button looks the same as one opened by right-click; the hand-rolled Documents and Files menus reuse the same classes or values.

## Structure

- Panel (`ContextMenuContent`): popover surface, 1px `line-overlay` border, `elevation-overlay`, `radius-card`, 4px inside, 200–280px wide.
- Row (`ContextMenuItem`): 28px, 8px either side, 8px gaps, `radius-inner`; 13/18 regular text in the popover text colour; a 14px icon in a 16px slot in `fg-muted`; an optional note on the right (`ContextMenuShortcut`) in 12px `fg-subtle`, at least 24px after the label. A row whose content has a second line (a choice's description) grows past 28px.
- Checkbox and radio items (`ContextMenuCheckboxItem`, `ContextMenuRadioItem`) put their indicator in the leading 16px slot; a sub-menu trigger ends in a 12px `fg-subtle` chevron and keeps its fill while the sub-menu is open.
- Group label (`ContextMenuLabel`): 12/16, weight 500, `fg-subtle` (decision 0215).
- Footer (`ContextMenuFooter`, `DropdownMenuFooter`): a fact under a separator in 12/16 `fg-subtle` that wraps and can't be focused (the Space row's branch and behind count).
- Separator (`ContextMenuSeparator`): 1px `line-overlay-divider`, edge to edge.

## Variants

- `variant="destructive"` rows use `danger` for text and icon; only for actions that can't be undone, last, after a separator.
- Sidebar menus per level (computer, Space, worktree, Inbox row, section header) are listed in decision 0166.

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

- The panel has no maximum width in code; a few menus are wider than 280px because their rows carry descriptions (the Chat settings menus at 320px, the tab `+` menu at 288px).
- `DropdownMenuRadioItem` keeps its check after the label (like `Select`), not in the leading slot; context-menu and menubar radio items show a dot in the leading slot instead of a check.
- The computer row, Inbox rows and worktree rows have no menu of their own yet; worktree rows reuse the Space menu ("Rename Space").
