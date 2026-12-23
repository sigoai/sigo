---
board: DeskShell
component: apps/desktop/src/sidebar-bots/SidebarFooter.tsx#SidebarFooter
---

# SidebarFooter & SidebarExplainersEntry (Native macOS NSH)

Auth-aware sidebar Footer and conditional `Explainers` entry inside persistent `DeskShell` ([DeskShell.dc.html](../../../../docs/design/DeskShell.dc.html), Decisions 0054 / 0069 / 0146 / 0149, `DU-005`, `SIGO-1106`).

## Structure

- **Explainers entry** (`SidebarExplainersEntry`): conditional 30px single-row entry at the bottom of the sidebar nav with book icon, `Explainers` label, and 6px `bg-accent` unread dot; hidden when `explainerEntryVisible` is `false` (SPA not ready).
- **Signed-in Footer** (52px): left `Workspaces` button (highlighted when selected; opens Web surface Workspaces) + right `Add phone` and `Settings` icon buttons (with 8px `bg-status-attention` red dot when `footerAttentionDot` is true).
- **Signed-out Footer** (60px): left `Add phone` full-width row + right `Account and devices` icon button (with attention red dot) and `Settings` icon button.

## Variants

- `signedIn` with `workspaces=solo|shared`: 52px footer with `Workspaces`, `Add phone`, and `Settings`.
- `signedIn` with `workspaces=off`: 52px footer without `Workspaces` button.
- `signedOut`: 60px footer with `Add phone` row, `Account and devices` (attention dot), and `Settings`.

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

`SidebarFooter` renders the `workspaces` (`off`, `solo`, `shared`) and signed-in / signed-out footer geometry for `platform=desktop`; `SidebarExplainersEntry` renders the conditional `explainerEntry` row. Other `DeskShell` board states are hosted in their respective Stage 4 slots.

## Props mapping

| Board              | Code                                 | Notes                                                            |
| ------------------ | ------------------------------------ | ---------------------------------------------------------------- |
| `workspaces`       | `SidebarFooterProps.slice`           | Driven by `SigoProjection.sidebarBots()` (`sigo-service-client`) |
| `workspacesActive` | `SidebarFooterProps.activeRoute`     | Highlights `Workspaces` when `/?workspaces...` is active         |
| `current`          | Hosted by the computer tree          | Row of the open agent; not in the footer                         |
| `explainerEntry`   | `SidebarExplainersEntryProps.slice`  | Pushed over `sigo.desktop_bridge.v1` `ReportExplainerSummary`    |
| `computerNotice`   | `SidebarFooterProps.slice`           | `footerAttentionDot` renders red dot on Settings                 |
| `bots`             | Hosted by `SidebarBotsSection`       | Rendered in `sidebar.bots` (`SIGO-1106`)                         |
| `botSelected`      | Hosted by `SidebarBotsSection`       | Rendered in `sidebar.bots` (`SIGO-1106`)                         |
| `botAdd`           | Board-only helper                    | Demo helper on board only                                        |
| `platform`         | Native macOS NSH target              | Always `desktop` in `apps/desktop`                               |
| `fullScreen`       | Hosted by `DeskShell`                | Managed by `DeskTitleBar` (`SIGO-1104`)                          |
| `sidebarCollapsed` | Hosted by `DeskShell`                | Managed by `DeskSidebarDrawer` (`SIGO-1104`)                     |
| `width`            | Hosted by `DeskShell`                | Window width                                                     |
| `sidebarOver`      | Hosted by `DeskShell`                | The same footer, over the page                                   |
| `keys`             | Hosted by `DeskShell`                | Focus ring of a row                                              |
| `focus`            | Hosted by `SplitTree` / `PaneChrome` | Owned by `SIGO-1118`                                             |
| `claudeView`       | Hosted by `ChatThread`               | Owned by `SIGO-1108`                                             |
| `requestMode`      | Hosted by `ChatThread`               | Owned by `SIGO-1108`                                             |
| `tabCreateOpen`    | Hosted by `TabBar`                   | Owned by `SIGO-1107`                                             |
| `scratchRunning`   | Hosted by `TabBar` / `ScratchSheet`  | Owned by `SIGO-1107` / `SIGO-1111`                               |
| `panes`            | Hosted by `SplitTree`                | Owned by `SIGO-1117`                                             |
| `viewer`           | Hosted by `DeskTitleBar`             | Owned by `SIGO-1107`                                             |
| `filesToggle`      | Hosted by `DeskTitleBar`             | Owned by `SIGO-1112`                                             |
| `headerEnd`        | Hosted by the top bar                | None yet (Decision 0168)                                         |
| `offlineMachine`   | Hosted by `sidebar.spaces`           | Owned by `SIGO-1105`                                             |
| `offlineFor`       | Hosted by `sidebar.spaces`           | Owned by `SIGO-1105`                                             |
| `dimMain`          | Hosted by `DeskMainStage`            | Owned by `SIGO-1104`                                             |
| `workEmpty`        | Hosted by `DeskStateEmptyWorkView`   | Owned by `SIGO-1104`                                             |
| `workNotice`       | Hosted by `DeskStateCoreLostView`    | Owned by `SIGO-1104`                                             |
| `grid`             | Board-only helper                    | Overview grid helper on board only                               |
| `dividers`         | Not part of this section             | Owned by the pane stage (Decision 0180)                          |
| `diffStats`        | Hosted by `PaneChrome`               | Owned by `SIGO-1118`                                             |
| `inbox`            | Hosted by `sidebar.inbox`            | Owned by `SIGO-1105`                                             |
| `paneProps`        | Board-only helper                    | Demo helper on board only                                        |
| `toast`            | Hosted by `overlays.toasts`          | Owned by `SIGO-1111`                                             |
| `tucked`           | None yet (Decision 0168)             | `Only this one`: the other panes become names in the title row   |
| `home`             | None yet (Decision 0169)             | Home is in front, so its row is the selected one                 |

## Tokens

- `surface-ground`: sidebar background
- `fill-selected`: active `Workspaces` or `Explainers` background
- `fill-hover`: button hover background
- `fg`: active label text
- `fg-muted`: secondary button text and icons
- `accent`: Explainers unread dot (Decision 0146)
- `status-attention`: Settings health/approval dot and signed-out Account dot
- `radius-row`: row corner radius
- `radius-capsule`: icon button and badge dot radius

## Accessibility

- Footer root exposes `role="region"` and `accessibilityLabel="Sidebar footer"`.
- `Workspaces`, `Add phone`, `Account and devices`, `Settings`, and `Explainers` expose `role="button"`, explicit `accessibilityLabel`, and keyboard `Enter` / `Space` activation.

## Do not

- Do not render `Explainers` before the embedded Web SPA reports ready and available over `sigo.desktop_bridge.v1`.
- Do not open a Web surface for `Settings` or `Add phone`; wire to the native Settings placeholder callback (`SIGO-1104`) swapped by `SIGO-1119`.
