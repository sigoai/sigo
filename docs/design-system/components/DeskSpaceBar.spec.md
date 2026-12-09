---
board: DeskSpaceBar
---

# DeskSpaceBar (Pending Implementation)

The Space top bar on the window ground above the Space card: Space switcher, `Tasks` / `Pages` / `Designs` tabs, member avatar stack, `Invite`, and one primary button that follows the selected tab. Shared by the Task list, Task detail, and Pages boards. Board [DeskSpaceBar](../../design/DeskSpaceBar.dc.html), design decision [0076](../../design/decisions/0076-space-top-bar-tasks-pages-designs.md).

## Structure

- Root: a transparent layer that fills the window and ignores the pointer except on the bar and its menus; the host board draws the window ground and the card.
- Bar: `header`, 52px high, from the sidebar edge (left 276px) to 8px from the right edge, in one row with a 6px gap.
- Left: Space switcher button (20px color tile, Space name, chevron; `Only you` with a lock beside it on a private Space), then the tab track (capsule, 34px high, 28px tabs).
- Right: member avatar stack (22px avatars overlapping by 6px), `Invite`, and the primary button (`New Task`, `New Page`, or `New Design`).
- Menus: the Space switcher menu (every Space, `All Spaces`, the Owner-only `Recently deleted` group, `New Space...`, `Space settings`) and the members menu render below the bar, above the card.

## Variants

- `space`: a shared Space (`Payments`, key `PAY`) or a private one-member Space (`Personal`, key `ZIO`, with `Only you`).

## States

- `platform`: desktop / web
- `tab`: tasks / pages / designs
- `menu`: closed / spaces / recentlyDeleted / members (`recentlyDeleted` is the switcher menu with the `Recently deleted` group: Spaces you own and deleted in the last 7 days, each with time left and `Restore`)
- `space`: payments / personal
- `primary`: true / false

The selected tab is a flat `fill-segment-on` thumb with no shadow. An open menu shows its trigger with `fill-selected`. `primary=false` hides the primary button (an empty Task list carries its actions in the body instead).

## Props mapping

| Board      | Code | Notes                                                                      |
| ---------- | ---- | -------------------------------------------------------------------------- |
| `platform` | —    | Pending: Desktop and Web share one component.                              |
| `tab`      | —    | Pending: the selected feature tab, remembered per person per Space.        |
| `menu`     | —    | Pending: which bar menu is open.                                           |
| `space`    | —    | Pending: comes from the current Space (name, key, color tile, membership). |
| `primary`  | —    | Pending: hidden when the selected tab shows its own empty-state action.    |

## Tokens

- `surface-ground`: ring around overlapping avatars
- `fill-regular`: tab track, `Invite`
- `fill-segment-on`: selected tab thumb
- `fill-selected`: open trigger and selected menu row
- `fill-strong`: avatar background, `Restore` button
- `status-attention`: time left on a deleted Space in its last day
- `accent`: primary button background, selected Space check
- `fg-on-accent`: primary button label
- `fg`: Space name and avatar letters
- `fg-muted`: unselected tabs, deleted Space name
- `fg-subtle`: chevron, `Only you`, menu keys
- `surface-popover`: menus
- `line-overlay`: menu ring and separators
- `elevation-overlay`: menu shadow
- `radius-capsule`: buttons and tab track
- `radius-card`: menus
- `radius-inner`: menu rows
- `radius-tile`: Space color tiles

## Accessibility

- Tabs are `role="tablist"` with `role="tab"` and `aria-selected`; the switcher and avatar stack are buttons with `aria-haspopup="menu"` and `aria-expanded`.
- Menus use `role="menu"` with `menuitem` / `menuitemradio` rows. Focus order: switcher, tabs, members, `Invite`, primary button.
- The members button is labelled with the member count.

## Do not

- Do not add icons or counts to the tabs.
- Do not add a shadow to the selected tab thumb (decision 0059).
- Do not clip the menus inside the card; they render above it.

## Deviations

None.
