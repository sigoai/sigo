---
component: apps/web/src/ui/sidebar.tsx#Sidebar
---

# Sidebar

Navigation sidebar primitive suite: `SidebarProvider` manages open/collapsed state, `Sidebar` renders the panel, and sub-components compose groups, menu rows, and submenus. Extended with floating translucent panel and two-line rows per design decision [0055](../../../../docs/design/decisions/0055-desktop-macos-native-style.md), shown in [DeskShell](../../../../docs/design/DeskShell.dc.html).

## Structure

- `Sidebar`: panel container. `variant="floating"` renders a rounded floating panel (`radius-panel` 16, `elevation-sidebar` 0.5px border + soft shadow), using `surface-vibrancy` with backdrop blur/saturation when supported and falling back to opaque `surface-sidebar`. `collapsible="none"` respects `variant`.
- `SidebarHeader` / `SidebarContent` / `SidebarFooter`: header, scrollable body, footer.
- `SidebarGroup` + `SidebarGroupLabel`: section group and heading.
- `SidebarMenuButton`: menu row with `radius-row` (10), `fill-hover` on hover, and neutral `fill-selected` when `isActive` (no accent fill).
- `SidebarMenuLines`: two-line text block inside `size="two-line"` rows—line 1 has name (`body`, semibold, truncated) + right time (`caption`, `fg-subtle`); line 2 has preview (`label`, `fg-muted`, truncated) + right badge.
- Other primitives (`SidebarMenuBadge`, `SidebarMenuSub*`, `SidebarRail`, `SidebarTrigger`) follow standard sidebar composition.

## Variants

- `variant`: `sidebar` (flush) / `floating` (decision 0055) / `inset`.
- `SidebarMenuButton size`: `default` (32) / `sm` (28) / `lg` (48) / `two-line` (50, 32px avatar + two text lines).

## States

- `isActive`: true / false
- `collapsible`: `offcanvas` / `icon` / `none`

Active rows use `fill-selected` and `font-medium`; `icon` collapse shrinks rows to 32px squares.

## Props mapping

| Board                      | Code                                   | Notes                                              |
| -------------------------- | -------------------------------------- | -------------------------------------------------- |
| `b.current`                | `isActive`                             | Board uses `aria-current`; code uses `data-active` |
| Two-line bot row           | `size="two-line"` + `SidebarMenuLines` | Name, preview line, timestamp, `Needs you` count   |
| Floating translucent panel | `variant="floating"`                   | Material and shadow documented in `## Structure`   |

## Tokens

- `surface-sidebar`: flush sidebar fill and opaque fallback for floating panels
- `surface-vibrancy`: translucent floating sidebar material
- `elevation-sidebar`: floating panel hairline border and soft shadow
- `radius-panel`: floating panel corner radius
- `radius-row`: menu row corner radius
- `fill-selected`: active row fill
- `fill-hover`: hovered row fill
- `line-focus`: keyboard focus ring
- `fg`: row title
- `fg-muted`: preview text
- `fg-subtle`: timestamps

## Accessibility

Menu rows are `button` elements (or `asChild` links); two-line rows read name, time, preview, and badge in visual order, with callers providing screen-reader context for numeric badges (e.g. `needs you`). Global shortcuts belong in `@sigo/keymap`, not inside this component.

## Do not

- Do not fill selected rows with `accent` (decision 0055).
- Do not apply `surface-vibrancy` to the main area or pane cards; they stay opaque (decision 0021).
- Do not simulate liquid-glass refraction; native macOS vibrancy is handled by the `apps/desktop` window shell.

## Deviations

The board uses a local variable for the selected sidebar row fill; code reuses `fill-selected` directly (per decision 0055).
