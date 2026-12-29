---
board: DeskWorkspaceBar
---

# DeskWorkspaceBar

The title row of a Workspace page, `Payments / Tasks`: Workspace switcher, the name of the page, the people in it, and one filled button that follows the page. There are no tabs: the list beside the page has the pages. Shared by the Task list, Projects, Documents, and Designs boards. An open Task, Project, or Design has its own title row with the way back instead. Board [DeskWorkspaceBar](../../design/DeskWorkspaceBar.dc.html), design decisions [0076](../../design/decisions/0076-workspace-top-bar-tasks-documents-designs.md) and [0227](../../design/decisions/0227-a-navigation-with-three-places.md).

## Structure

- Root: a transparent layer that fills the window and ignores the pointer except on the bar and its menus; the host board draws the card.
- Bar: `header`, 44px high, the title row of the card (left 264px, 8px from the top and the right edge), one row with a 6px gap.
- Left: Workspace switcher button (20px color tile, Workspace name, chevron), a slash, then the name of the page. While the list is folded, that name is a 28px button with a chevron and opens a menu of the pages.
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
- `width`: wide / narrow (narrow = the sidebar is folded, so the row starts after its button and the window controls, and the filled button only says `New`; the name of the page says of what and opens the other pages)

The button of an open menu is `fill-selected` with no shadow. `primary=false` hides the filled button: an empty page carries it in the body (rule M9), and the Documents page has its own `New Document` in the tree.

## Props mapping

| Board          | Code                          | Notes                                                                                 |
| -------------- | ----------------------------- | ------------------------------------------------------------------------------------- |
| `platform`     | -                             | Desktop and Web share one component.                                                  |
| `tab`          | `WorkspacePageName` `page`    | From the address. `Designs` is not built and not offered.                             |
| `menu`         | -                             | Each menu keeps its own open state.                                                   |
| `workspace`    | `WorkspaceSwitcher` `current` | Name, key, color tile.                                                                |
| `primary`      | -                             | Left out when the page shows its own empty-state action.                              |
| `offline`      | `WorkspaceOfflineStatus`      | Counts unsent changes.                                                                |
| `pending`      | `WorkspaceOfflineStatus`      | Online with changes that are not sent yet.                                            |
| `sync`         | `state`                       | `WorkspaceSyncStatus`: `upgrade-required` with `RequiredUpdate`, or `service-behind`. |
| `explainerTab` | `WorkspacePageName` `page`    | Explainers, which has no filled button.                                               |
| `guest`        | -                             | No filled button for the Workspace role `Guest`.                                      |
| `width`        | `useListFolded`               | Whether the list beside the page is folded, in the browser and in the native shell.   |

## Tokens

- `surface-pane`: ring around overlapping avatars
- `fill-selected`: button of an open menu
- `fill-regular`: button of a stopped sync
- `fill-strong`: avatar background, `Restore` button
- `fill-primary`: filled button
- `fg-on-primary`: its label
- `fg`: Workspace name, name of the page, avatar letters
- `fg-muted`: menu icons, check
- `fg-subtle`: slash, chevron, sync label, number of people, keys, roles, locks
- `fg-on-popover`: menu text
- `surface-popover`: menus
- `line-overlay`: menu ring
- `line-overlay-divider`: menu separators
- `elevation-overlay`: menu shadow
- `tile-1`, `tile-3`: tile behind the initial of the open Workspace
- `fg-on-tile-1`, `fg-on-tile-2`, `fg-on-tile-3`, `fg-on-tile-4`: its initial, and the small tiles in the menu
- `radius-capsule`: buttons and avatars
- `radius-card`: menus
- `radius-inner`: menu rows
- `radius-tile`: Workspace tiles

## Accessibility

- The name of the page is the `h1`; while the list is folded it is a button named `Tasks, other pages of Payments`. That button, the switcher and the people button have `aria-haspopup="menu"` and `aria-expanded`.
- Menus use `role="menu"` with `menuitem` / `menuitemradio` rows. Focus order: switcher, name of the page while it is a button, people, filled button.
- The people button is labelled with how many people there are.

## Do not

- Do not add tabs, icons or counts beside the name of the page.
- Do not add a second button beside the filled one; what is rare goes in a menu.
- Do not clip the menus inside the card; they render above it.

## Deviations

- `Only you` with a lock follows the name of the page in a Workspace without other people (decision 0076); no state of the board has one open.
