---
board: DeskShell
component: apps/desktop/src/workbench/tabs/TabBar.tsx#TabBar
---

# TabBar, CollapsedSpaceChip & TitleBarHints (Native macOS NSH)

Fused 44px titlebar chrome for the Sigo Desktop workbench (`ADR-0087`, `SIGO-1107`, `DU-006`).
Implements the titlebar regions of [DeskShell.dc.html](../../../../../docs/design/DeskShell.dc.html), [Decision 0084](../../../../../docs/design/decisions/0084-title-bar-tabs-without-track.md), and [Decision 0156](../../../../../docs/design/decisions/0156-desktop-native-nsmenu-and-anchored-popovers.md).

## Structure

- **`CollapsedSpaceChip` (`slots.titleBar.leading`)**: shown when the sidebar is collapsed; displays the current Space's 20x20 letter tile (`bg-fill-regular`, `radius-inner`) and Space name (`text-body-lg`, `font-semibold`). Right-click opens a native macOS `NSMenu` with `Rename space` to rename inline (cancelling with a warning toast on remote layout version conflict).
- **`TabBar` + `TabCapsule` (`slots.titleBar.tabs`)**:
  - 32px-high independent capsule tabs (`radius-capsule`) with uniform font weight 500 (`font-medium`) so active switching never reflows the strip.
  - Leading 16px brand/shell icon (`AgentMark`) with a 7px knockout circular status badge (`StatusBadgeDot`: `bg-status-attention` for `Needs you` / `Error`, `bg-status-active` for `In progress`; none for `Done` / `Idle`). The knockout ring matches `surface-float` on the selected tab and `surface-ground` on unselected tabs.
  - Selected capsule follows the native spring indicator of `nsh/base` `Tabs` (`surface-float` + `0.5px` `line-hair` border) and is the only tab displaying the `x` close button.
  - Canonical tab titles come from `SigoProjection.tabBar()` (`herdr-client` `tab_label`), never raw internal IDs.
  - Overflow: tabs size to content up to `220px`, compress evenly down to `120px`, then enter a horizontal `<Scroll fadingEdgeLength={24} smoothWheel>` that auto-reveals the selected tab.
  - Interactions: middle-click closes (`disposition: "keep"`, keeping the terminal running); double-click enters inline rename (cancelling with a warning toast on remote version conflict); drag-and-drop reorders within the active Space; right-click opens a native `NSMenu` (`Rename tab`, `Move tab` submenu, `Close tab`).
  - `+` Create button to the right of the last tab opens a native macOS `NSMenu` (`Terminal` with `Cmd+T`, `New terminal...`, `New Scratch Terminal` with `Cmd+J` or `Hide Scratch` while the sheet is open, coding agents greying out missing presets as `Not installed`, `New space`, `New worktree...`, `Open worktree...`) floating above Metal panes without altering pane dimensions or PTY rows/cols. Coding-agent discovery starts when a core connects and refreshes in the background when the menu opens. The menu uses the latest result for that connection and opens even while discovery is pending. The Scratch row reads `Hide Scratch` while open and `New Scratch Terminal` while hidden; when hidden with an active foreground process it shows the 7px `status-active` dot on the terminal icon (rendered natively as the `terminal-active` template icon; the probe records `statusDot: true`), and when offline, core-lost, or without a usable root it is disabled with `Computer offline`, `Reconnect to continue`, or `Choose a Space to open Scratch` hints instead of a shortcut. The stale `Scratch (Running)` label/checkmark is gone.
- **`TitleBarHints` (`slots.titleBar.trailing`)**: conditionally displays directory sync freshness (`Syncing` / `Directory stale`) and observer presence (`<Device> is observing`) beside the `Files` right-rail toggle (`Cmd+Shift+E`).

## Variants

- `platform=desktop`: native macOS fused titlebar capsule tabs, native `NSMenu` Create/context menus (Decision 0156), collapsed Space chip, and trailing observer/sync hints.
- `platform=web`: browser workbench tab bar (`apps/web`), not rendered by this native macOS component.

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

`tabCreateOpen` opens the native macOS `NSMenu` via `popupMenu(..., { menuId: "tab-create" })` (Decision 0156, probed via `SigoMenuProbe`). `sidebarCollapsed` reveals `CollapsedSpaceChip` in `slots.titleBar.leading`. Overflow transitions automatically across `fit` (`<= 220px`), `compress` (`120px..220px`), and `scroll` (`120px` + 24px edge fade). Other `DeskShell` states are owned by `DesktopShell` and sibling slots.

## Props mapping

| Board              | Code                                                                                                | Notes                                                                                             |
| ------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `platform`         | Native macOS NSH target                                                                             | Always `desktop` in `apps/desktop`                                                                |
| `fullScreen`       | `DeskTitleBar` leading inset (`DesktopShell`)                                                       | Handled by `DeskShell`                                                                            |
| `sidebarCollapsed` | `CollapsedSpaceChip` (`slots.titleBar.leading`)                                                     | Reveals 20x20 Space letter tile + name + native rename menu                                       |
| `width`            | Hosted by `DeskShell`                                                                               | Window width                                                                                      |
| `sidebarOver`      | Hosted by `DeskShell`                                                                               | Owned by sidebar                                                                                  |
| `keys`             | Hosted by `DeskShell`                                                                               | Owned by sidebar                                                                                  |
| `tabCreateOpen`    | `TabBar` `popupMenu(..., { menuId: "tab-create" })`                                                 | Native macOS `NSMenu` (Decision 0156), probed via `SigoMenuProbe`                                 |
| `scratchRunning`   | `TabBarProps.scratch` (`SigoScratch.snapshot()` `open`/`canOpen`/`disabledReason`/`foregroundBusy`) | Create menu label, status dot, disabled state, and hint (`Hide Scratch` / `New Scratch Terminal`) |
| `viewer`           | `TitleBarHints` (`SigoProjection.tabBar().viewerPresence`)                                          | Conditional `<Device> is observing` hint                                                          |
| `filesToggle`      | `DeskTitleBar` `desk-titlebar-files-toggle`                                                         | Toggles `rightRail` (`Cmd+Shift+E`)                                                               |
| `focus`            | `SplitTree` / `PaneChrome` (`SIGO-1118`)                                                            | Owned by main stage                                                                               |
| `claudeView`       | `PaneChrome` / `ChatThread` (`SIGO-1108`)                                                           | Owned by main stage                                                                               |
| `requestMode`      | `ChatThread` (`SIGO-1108`)                                                                          | Owned by main stage                                                                               |
| `bots`             | `sidebar.bots` (`SIGO-1106`)                                                                        | Owned by sidebar                                                                                  |
| `workspaces`       | `sidebar.footer` (`SIGO-1106`)                                                                      | Owned by sidebar                                                                                  |
| `workspacesActive` | `sidebar.footer` (`SIGO-1106`)                                                                      | Owned by sidebar                                                                                  |
| `current`          | Hosted by the computer tree                                                                         | Owned by sidebar                                                                                  |
| `botSelected`      | `sidebar.bots` (`SIGO-1106`)                                                                        | Owned by sidebar                                                                                  |
| `botAdd`           | Board-only helper                                                                                   | Demo helper on board only                                                                         |
| `panes`            | `SplitTree` (`SIGO-1117`)                                                                           | Owned by main stage                                                                               |
| `offlineMachine`   | `sidebar.spaces` (`SIGO-1105`)                                                                      | Owned by sidebar                                                                                  |
| `offlineFor`       | `sidebar.spaces` (`SIGO-1105`)                                                                      | Owned by sidebar                                                                                  |
| `dimMain`          | `DeskMainStage` (`DesktopShell`)                                                                    | Owned by main stage                                                                               |
| `workEmpty`        | `DeskStateEmptyWorkView` (`DesktopShell`)                                                           | Owned by main stage                                                                               |
| `workNotice`       | `DeskStateCoreLostView` (`DesktopShell`)                                                            | Owned by main stage                                                                               |
| `grid`             | Board-only helper                                                                                   | Demo helper on board only                                                                         |
| `dividers`         | Split tree (`PaneResizeOverlay`)                                                                    | Owned by the pane stage (Decision 0180)                                                           |
| `diffStats`        | `PaneChrome` (`SIGO-1118`)                                                                          | Owned by main stage                                                                               |
| `inbox`            | `sidebar.inbox` (`SIGO-1105`)                                                                       | Owned by sidebar                                                                                  |
| `explainerEntry`   | `sidebar.explainers` (`SIGO-1106`)                                                                  | Owned by sidebar                                                                                  |
| `paneProps`        | Board-only helper                                                                                   | Demo helper on board only                                                                         |
| `toast`            | `overlays.toasts` (`SIGO-1111`)                                                                     | Rename conflict warning toasts route through `toast(...)`                                         |
| `computerNotice`   | `sidebar.footer` (`SIGO-1106`)                                                                      | Owned by sidebar                                                                                  |
| `headerEnd`        | None yet (Decision 0168)                                                                            | Space kept at the right for Windows controls                                                      |
| `tucked`           | None yet (Decision 0168)                                                                            | `Only this one`: the other panes become names in the title row                                    |
| `home`             | None yet (Decision 0169)                                                                            | Home is in front, so its row is the selected one                                                  |

## Tokens

- `surface-ground`: titlebar background and unselected knockout ring
- `surface-float`: selected tab capsule fill and selected knockout ring
- `line-hair`: 0.5px selected capsule border
- `fg`: active tab title and collapsed Space name
- `fg-muted`: inactive tab title and Space tile initial
- `fg-subtle`: close glyph, observer hint, and directory sync hint
- `status-attention`: 7px knockout badge for `Needs you` / `Error`
- `status-active`: 7px knockout badge for `In progress` (mapped exclusively in `src/ui/StatusBadge.tsx`)
- `radius-capsule`: 32px tab capsules, `+` Create button, close button, and 7px status badge
- `radius-inner`: 20x20 Space letter tile and inline rename input

## Accessibility

- Tab list uses `nsh/base` `Tabs` (`role="tablist"`, arrow-key and Home/End navigation) and `Tab` (`role="tab"`, `accessibilityLabel` including attention/in-progress status).
- Close button (`Close <tab title>`), `+` Create button (`Create`), Collapsed Space chip (`Current space <name>`), and right-side hints (`role="status"`) all provide accessible roles and labels.

## Do not

- Do not render the Create menu or context menus inline in document flow (Decision 0156).
- Do not change font weight between selected and unselected tabs (always 500).
- Do not show status badges on `Done` or `Idle` tabs, or close buttons on unselected tabs.
