---
board: DeskShell
component: apps/desktop/src/sidebar-bots/SidebarBotsSection.tsx#SidebarBotsSection
---

# SidebarBotsSection (Native macOS NSH)

Sidebar `Bots` section inside persistent `DeskShell` ([DeskShell.dc.html](../../../../docs/design/DeskShell.dc.html), Decisions 0051 / 0052 / 0080, `DU-005`, `SIGO-1106`).

## Structure

- Renders inside `DeskSidebarDrawer`'s `bots` slot on `bg-surface-ground` with a 24px collapsible section header (`Bots` + right `+` `New Bot` button).
- Uses read-only Bot summaries projected by `sigo-shell-client` from `sigo-environment-client` (`ListBots`, `StreamBots`, `GetBotInbox`) without depending on `sigo.webview`.
- Each Bot row is 30px min-height with an 18x18 tone avatar (`fg-bot-1..5`), Bot name (semibold when unread or `needsYouCount > 0`), optional paused or offline indicator, and right-aligned count or relative activity label.
- Manually paused Bots with no pending work fold into a collapsible 26px `Paused N` / `Collapse paused` row.

## Variants

- `signedOut`: quiet `Sign in to create Bots` row without blocking local terminals.
- `empty`: quiet `New Bot` row when signed in with zero Bots.
- `populated`: active Bots list + collapsible `Paused N` section.
- `localOffline`: local Bots show hollow offline indicator and `<Computer> offline · N queued` copy; cloud Bots remain unaffected.
- `quotaExhausted`: cloud Bots show pause bars and `Paused · cloud time used up today` copy while preserving waiting counts.

## States

- `focus`: claude / zsh / dev
- `claudeView`: terminal / chat / changes
- `requestMode`: options / terminal
- `platform`: desktop / web
- `fullScreen`: true / false
- `sidebarCollapsed`: true / false
- `width`: wide / medium / narrow (the window of the board: 1440px, 1000px, 720px)
- `sidebarOver`: true / false (the folded sidebar, shown over the page)
- `keys`: none / sidebar / list (the row the next key acts on: a 2px `line-focus` ring)
- `tabCreateOpen`: true / false
- `bots`: signedOut / empty / populated / localOffline / quotaExhausted
- `workspaces`: off / solo / shared
- `tucked`: true / false

`SidebarBotsSection` renders the `bots` axis (`signedOut`, `empty`, `populated`, `localOffline`, `quotaExhausted`) for `platform=desktop`. Other `DeskShell` board states are hosted in their respective Stage 4 slots.

## Props mapping

| Board              | Code                                  | Notes                                                          |
| ------------------ | ------------------------------------- | -------------------------------------------------------------- |
| `bots`             | `SidebarBotsSectionProps.slice`       | Driven by `SigoProjection.sidebarBots()`                       |
| `botSelected`      | `SidebarBotsSectionProps.activeRoute` | Highlights the row whose `route` is the active Web route       |
| `botAdd`           | Board-only helper                     | Demo helper on board only                                      |
| `platform`         | Native macOS NSH target               | Always `desktop` in `apps/desktop`                             |
| `fullScreen`       | Hosted by `DeskShell`                 | Managed by `DeskTitleBar` (`SIGO-1104`)                        |
| `sidebarCollapsed` | Hosted by `DeskShell`                 | Managed by `DeskSidebarDrawer` (`SIGO-1104`)                   |
| `width`            | Hosted by `DeskShell`                 | Window width                                                   |
| `sidebarOver`      | Hosted by `DeskShell`                 | The same rows, over the page                                   |
| `keys`             | Hosted by `DeskShell`                 | Focus ring of a row                                            |
| `workspaces`       | Hosted by `SidebarFooter`             | Rendered in `sidebar.footer` (`SIGO-1106`)                     |
| `workspacesActive` | Hosted by `SidebarFooter`             | Rendered in `sidebar.footer` (`SIGO-1106`)                     |
| `current`          | Hosted by the computer tree           | Row of the open agent; not a Bot row                           |
| `explainerEntry`   | Hosted by `SidebarExplainersEntry`    | Rendered in `sidebar.explainers` (`SIGO-1106`)                 |
| `computerNotice`   | Hosted by `SidebarFooter`             | Rendered on Settings button (`SIGO-1106`)                      |
| `focus`            | Hosted by `SplitTree` / `PaneChrome`  | Owned by `SIGO-1118`                                           |
| `claudeView`       | Hosted by `ChatThread`                | Owned by `SIGO-1108`                                           |
| `requestMode`      | Hosted by `ChatThread`                | Owned by `SIGO-1108`                                           |
| `tabCreateOpen`    | Hosted by `TabBar`                    | Owned by `SIGO-1107`                                           |
| `scratchRunning`   | Hosted by `TabBar` / `ScratchSheet`   | Owned by `SIGO-1107` / `SIGO-1111`                             |
| `panes`            | Hosted by `SplitTree`                 | Owned by `SIGO-1117`                                           |
| `viewer`           | Hosted by `DeskTitleBar`              | Owned by `SIGO-1107`                                           |
| `filesToggle`      | Hosted by `DeskTitleBar`              | Owned by `SIGO-1112`                                           |
| `headerEnd`        | Hosted by the top bar                 | None yet (Decision 0168)                                       |
| `offlineMachine`   | Hosted by `sidebar.spaces`            | Owned by `SIGO-1105`                                           |
| `offlineFor`       | Hosted by `sidebar.spaces`            | Owned by `SIGO-1105`                                           |
| `dimMain`          | Hosted by `DeskMainStage`             | Owned by `SIGO-1104`                                           |
| `workEmpty`        | Hosted by `DeskStateEmptyWorkView`    | Owned by `SIGO-1104`                                           |
| `workNotice`       | Hosted by `DeskStateCoreLostView`     | Owned by `SIGO-1104`                                           |
| `grid`             | Board-only helper                     | Overview grid helper on board only                             |
| `dividers`         | Not part of this section              | Owned by the pane stage (Decision 0180)                        |
| `diffStats`        | Hosted by `PaneChrome`                | Owned by `SIGO-1118`                                           |
| `inbox`            | Hosted by `sidebar.inbox`             | Owned by `SIGO-1105`                                           |
| `paneProps`        | Board-only helper                     | Demo helper on board only                                      |
| `toast`            | Hosted by `overlays.toasts`           | Owned by `SIGO-1111`                                           |
| `tucked`           | None yet (Decision 0168)              | `Only this one`: the other panes become names in the title row |
| `home`             | None yet (Decision 0169)              | Home is in front, so its row is the selected one               |

## Tokens

- `surface-ground`: sidebar background
- `fill-selected`: active Bot row background
- `fill-hover`: row hover background
- `fg`: primary Bot name
- `fg-muted`: dimmed Bot name when paused, offline, or quota exhausted
- `fg-subtle`: section header, timestamps, offline/quota copy, paused toggle
- `fg-bot-1` .. `fg-bot-5`: Bot dot-avatar accent tones
- `status-attention`: `Needs you` item count badge
- `radius-row`: Bot row corner radius
- `radius-capsule`: avatar and indicator pill radius

## Accessibility

- Section root exposes `role="region"` and `accessibilityLabel="Bots"`.
- Header toggle, `+` button, Bot rows, and `Paused N` toggle expose `role="button"`, descriptive `accessibilityLabel`, and keyboard `Enter` / `Space` activation.
- Right-clicking the header or a Bot row opens native `NSMenu` (`New Bot`, `Hide from sidebar`) via `popupMenu`.

## Do not

- Do not call any Bot write RPC from native Rust; all Bot creation, edits, and conversations stay in the Web surface.
- Do not hide or unmount the 44px TitleBar or 264px Sidebar when clicking a Bot to open the Web surface.
- Do not block local terminal usage when signed out.
