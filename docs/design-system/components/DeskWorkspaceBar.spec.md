---
board: DeskWorkspaceBar
---

# DeskWorkspaceBar (Pending Implementation)

The Workspace top bar on the window ground above the Workspace card: Workspace switcher, `Tasks` / `Projects` / `Documents` / `Designs` tabs, member avatar stack, `Invite`, and one primary button that follows the selected tab. Shared by the Task list, Task detail, Projects, Project, and Documents boards. Board [DeskWorkspaceBar](../../design/DeskWorkspaceBar.dc.html), design decision [0076](../../design/decisions/0076-workspace-top-bar-tasks-documents-designs.md).

## Structure

- Root: a transparent layer that fills the window and ignores the pointer except on the bar and its menus; the host board draws the window ground and the card.
- Bar: `header`, 52px high, from the sidebar edge (left 276px) to 8px from the right edge, in one row with a 6px gap.
- Left: Workspace switcher button (20px color tile, Workspace name, chevron; `Only you` with a lock beside it on a private Workspace), then the tab track (capsule, 34px high, 28px tabs).
- Right: member avatar stack (22px avatars overlapping by 6px), `Invite`, and the primary button (`New Task`, `New Document`, or `New Design`).
- Menus: the Workspace switcher menu (every Workspace, `All Workspaces`, the Owner-only `Recently deleted` group, `New Workspace...`, `Workspace settings`) and the members menu render below the bar, above the card.

## Variants

- `workspace`: a shared Workspace (`Payments`, key `PAY`) or a private one-member Workspace (`Personal`, key `ZIO`, with `Only you`).

## States

- `platform`: desktop / web
- `tab`: tasks / projects / documents / designs (Projects added by decision 0123; its primary button reads `New Project`)
- `menu`: closed / workspaces / recentlyDeleted / members (`recentlyDeleted` is the switcher menu with the `Recently deleted` group: Workspaces you own and deleted in the last 7 days, each with time left and `Restore`)
- `workspace`: payments / personal
- `primary`: true / false
- `offline`: true / false (decision 0124: a quiet `Offline · 3 changes pending` label before the members stack; no banner)
- `pending`: true / false (online, but local changes have not synced yet: the same quiet label reads `3 changes pending` with an upload cloud and no `Offline` prefix; `offline=true` wins)
- `guest`: true / false (decision 0124: the viewer is a Guest, so `Invite` and the primary button are left out, never shown disabled)

The selected tab is a flat `fill-segment-on` thumb with no shadow. An open menu shows its trigger with `fill-selected`. `primary=false` hides the primary button (an empty Task list carries its actions in the body instead).

## Props mapping

| Board          | Code    | Notes                                                                                                 |
| -------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `platform`     | —       | Pending: Desktop and Web share one component.                                                         |
| `tab`          | —       | Pending: the selected feature tab, remembered per person per Workspace.                               |
| `menu`         | —       | Pending: which bar menu is open.                                                                      |
| `workspace`    | —       | Pending: comes from the current Workspace (name, key, color tile, membership).                        |
| `primary`      | —       | Pending: hidden when the selected tab shows its own empty-state action.                               |
| `offline`      | —       | Pending: the Workspace replica is offline; the label counts unsynced changes.                         |
| `pending`      | —       | Pending: online with unsynced changes (for example a Document sync failure).                          |
| `explainerTab` | Pending | Selects Explainers after Designs and hides the primary button in `DeskExplainerList` (decision 0146). |
| `guest`        | —       | Pending: the viewer's Workspace role is `Guest`.                                                      |

## Tokens

- `surface-ground`: ring around overlapping avatars
- `fill-regular`: tab track, `Invite`
- `fill-segment-on`: selected tab thumb
- `fill-selected`: open trigger and selected menu row
- `fill-strong`: avatar background, `Restore` button
- `status-attention`: time left on a deleted Workspace in its last day
- `accent`: primary button background, selected Workspace check
- `fg-on-accent`: primary button label
- `fg`: Workspace name and avatar letters
- `fg-muted`: unselected tabs, deleted Workspace name
- `fg-subtle`: chevron, `Only you`, menu keys
- `surface-popover`: menus
- `line-overlay`: menu ring and separators
- `elevation-overlay`: menu shadow
- `radius-capsule`: buttons and tab track
- `radius-card`: menus
- `radius-inner`: menu rows
- `radius-tile`: Workspace color tiles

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
