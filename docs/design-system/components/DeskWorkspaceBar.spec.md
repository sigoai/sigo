---
board: DeskWorkspaceBar
---

# DeskWorkspaceBar (Pending Implementation)

The title row of a Workspace page: Workspace switcher, `Tasks` / `Projects` / `Documents` / `Designs` tabs, the people in it, and one filled button that follows the selected tab. Shared by the Task list, Projects, Documents, and Designs boards. An open Task, Project, or Design has its own title row with the way back instead. Board [DeskWorkspaceBar](../../design/DeskWorkspaceBar.dc.html), design decision [0076](../../design/decisions/0076-workspace-top-bar-tasks-documents-designs.md).

## Structure

- Root: a transparent layer that fills the window and ignores the pointer except on the bar and its menus; the host board draws the card.
- Bar: `header`, 44px high, the title row of the card (left 264px, 8px from the top and the right edge), one row with a 6px gap.
- Left: Workspace switcher button (20px color tile, Workspace name, chevron), then the tabs (30px high, no track behind them).
- Right: a quiet sync label when there is something to say, the people button (three 22px avatars overlapping by 6px, then how many people there are), and one filled 28px button: `New Task`, `New Project`, `New Document`, or `New Design`.
- Switcher menu: every Workspace with its tile, name, and key, a lock when only you are in it, a check on the open one; `All Workspaces`; the Owner-only `Recently deleted` group; `New Workspace…` and `Workspace settings`.
- People menu: everyone with their role, then `Invite people…` and `Workspace settings`. Inviting has no button of its own in the bar.
- Both menus use the one menu row (28px, 14px icon or none) and render below the bar, above the card.

## Variants

- `workspace`: `Payments` (key `PAY`, six people) or `Design Crit` (key `CRIT`, three people), which boards use for an empty Workspace.

## States

- `platform`: desktop / web
- `tab`: tasks / projects / documents / designs (Projects added by decision 0123; its primary button reads `New Project`)
- `menu`: closed / workspaces / recentlyDeleted / members (`recentlyDeleted` is the switcher menu with the `Recently deleted` group: Workspaces you own and deleted in the last 7 days, each with time left and `Restore`)
- `workspace`: payments / design-crit
- `primary`: true / false
- `offline`: true / false (decision 0124: a quiet label before the people, `Offline. 3 changes will be sent later`; no banner)
- `pending`: true / false (online, but local changes are still on their way: the same quiet label reads `Sending 3 changes…` with an upload cloud; `offline=true` wins)
- `sync`: fine / update-required / update-downloading / update-ready / server-behind (decision 0228: sync stopped until one side is updated. The quiet label says so with what is pending, and a small gray button beside it is the way out: `Reload` on the web, the next step of the updater on Desktop. `server-behind` has no button and keeps the filled one, because changes are still taken)
- `guest`: true / false (decision 0124: the viewer is a Guest, so the filled button is left out, never shown disabled)
- `width`: wide / narrow (narrow = the sidebar is folded, so the row starts after its button and the window controls, and the filled button only says `New`; the selected tab says of what)

The selected tab and the button of an open menu are `fill-selected` with no shadow. `primary=false` hides the filled button: an empty page carries it in the body (rule M9), and the Documents page has its own `New Document` in the tree.

## Props mapping

| Board          | Code    | Notes                                                                                                 |
| -------------- | ------- | ----------------------------------------------------------------------------------------------------- |
| `platform`     | —       | Pending: Desktop and Web share one component.                                                         |
| `tab`          | —       | Pending: the selected feature tab, remembered per person per Workspace.                               |
| `menu`         | —       | Pending: which bar menu is open.                                                                      |
| `workspace`    | —       | Pending: comes from the current Workspace (name, key, color tile, people).                            |
| `primary`      | —       | Pending: hidden when the selected tab shows its own empty-state action.                               |
| `offline`      | —       | Pending: the Workspace replica is offline; the label counts unsent changes.                           |
| `pending`      | —       | Pending: online with changes that are not sent yet.                                                   |
| `sync`         | `state` | `WorkspaceSyncStatus`: `upgrade-required` with `RequiredUpdate`, or `service-behind`.                 |
| `explainerTab` | Pending | Selects Explainers after Designs and hides the primary button in `DeskExplainerList` (decision 0146). |
| `guest`        | —       | Pending: the viewer's Workspace role is `Guest`.                                                      |
| `width`        | —       | Pending: the row leaves room for the window controls below 820px.                                     |

## Tokens

- `surface-pane`: ring around overlapping avatars
- `fill-selected`: selected tab, button of an open menu
- `fill-regular`: button of a stopped sync
- `fill-strong`: avatar background, `Restore` button
- `fill-primary`: filled button
- `fg-on-primary`: its label
- `fg`: Workspace name, selected tab, avatar letters
- `fg-muted`: other tabs, menu icons, check
- `fg-subtle`: chevron, sync label, number of people, keys, roles, locks
- `fg-on-popover`: menu text
- `surface-popover`: menus
- `line-overlay`: menu ring
- `line-overlay-divider`: menu separators
- `elevation-overlay`: menu shadow
- `tile-1`, `tile-3`: tile behind the initial of the open Workspace
- `fg-on-tile-1`, `fg-on-tile-2`, `fg-on-tile-3`, `fg-on-tile-4`: its initial, and the small tiles in the menu
- `radius-capsule`: buttons and avatars
- `radius-row`: tabs
- `radius-card`: menus
- `radius-inner`: menu rows
- `radius-tile`: Workspace tiles

## Accessibility

- Tabs are `role="tablist"` with `role="tab"` and `aria-selected`; the switcher and the people button have `aria-haspopup="menu"` and `aria-expanded`.
- Menus use `role="menu"` with `menuitem` / `menuitemradio` rows. Focus order: switcher, tabs, people, filled button.
- The people button is labelled with how many people there are.

## Do not

- Do not add icons or counts to the tabs.
- Do not add a shadow to the selected tab (decision 0059).
- Do not add a second button beside the filled one; what is rare goes in a menu.
- Do not clip the menus inside the card; they render above it.

## Deviations

None.
