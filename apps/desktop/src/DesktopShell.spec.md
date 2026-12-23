---
board: DeskShell
component: apps/desktop/src/DesktopShell.tsx#DesktopShell
---

# DeskShell (Native macOS NSH)

Single persistent native macOS window shell for the Sigo Desktop workbench (`ADR-0087`, `SIGO-1104`).
Implements [DeskShell.dc.html](../../../docs/design/DeskShell.dc.html), [Decision 0058](../../../docs/design/decisions/0058-sidebar-flat-rail.md) (flat full-height solid sidebar), [Decision 0158](../../../docs/design/decisions/0158-desktop-native-settings-sections.md) (fully native Settings dialog), and [Decision 0159](../../../docs/design/decisions/0159-desktop-narrow-window-rail-and-sidebar.md) (narrow-window degradation order and breakpoints).

## Structure

- **Window (`apps/desktop/App.tsx`)**: `<Window id="main" titleBar={{ style: "hidden", height: 44, controlsOffset: { x: 18, y: 15 } }} defaultSize={{ width: 1280, height: 900 }} defaultPosition="center" minSize={{ width: 640, height: 420 }} restoreBounds>` with `Application.setQuitMode("platform")` and `Application.on("reopen", ...)`. Never mutates `closable` during native full-screen (`longbridge/nsh#6743`).
- **44px fused TitleBar (`apps/desktop/src/shell/DeskTitleBar.tsx`)**: centers macOS traffic lights (`x=18, y=15`) in the 44px `bg-surface-ground` top bar, marks blank regions `windowDrag: true` and interactive controls `windowDrag: false`, uses separate NSH title bar regions so native window-control insets leave the tabs aligned with the workbench, and aligns the sidebar toggle with Search in full-screen (`DP-050`), and exposes the collapsed Space letter tile + name slot when the sidebar is collapsed.
- **264px flat drawer Sidebar (`apps/desktop/src/shell/DeskSidebarDrawer.tsx`)**: flat solid `bg-surface-ground` rail (no border, radius, shadow, or vibrancy per Decision 0058), `LayoutAnimation` width transition (`264px <-> 0px`, instant under `reduceMotion()`), right-anchored `264px` inner track preventing text reflow, and mounted child sections while collapsed so shortcuts and live streams stay active.
- **Persistent Main Stage (`apps/desktop/src/shell/DeskMainStage.tsx`)**: switches between Workbench (`SplitTree`), `DeskStateEmptyWorkView`, `DeskStateCoreLostView`, and resident `WebSurfaceView` (`sigo.webview`) by toggling visibility and pointer-events without unmounting (zero `sigo.pane` rebuilds).
- **Narrow-window rules (`apps/desktop/src/shell/narrow-window.ts`, Decision 0159)**: `>= 1080px` docks both rails while stage width `>= 480px`; `820..1079px` degrades Files rail to overlay first; `< 820px` auto-collapses sidebar with manual overlay reveal and auto-restore on widening.
- **Native Settings window (`apps/desktop/src/settings/SettingsWindow.tsx`)**: independent macOS window with `General`, `Appearance`, `Keyboard`, `Models` and `Account`. Plan and Personal access tokens are pages inside Account (Decision 0167).
- **Slot contracts & ownership (`apps/desktop/src/shell/slots.ts`, `apps/desktop/types/sigo-native/*.d.ts`)**: `SIGO-1105` owns `sidebar.spaces` + `sidebar.inbox`; `SIGO-1106` owns `sidebar.bots` + `sidebar.explainers` + `sidebar.footer`; `SIGO-1107` owns `titleBar.leading` + `titleBar.tabs` + `titleBar.trailing`; `SIGO-1118` owns `PaneChrome`; `SIGO-1108` owns Chat view; `SIGO-1109` owns `sidebar.search` + `overlays.commandPalette`; `SIGO-1111` owns Peek/NewTerminal/WorktreePicker/ScratchSheet/Toasts; `SIGO-1112` owns `rightRail.content` (Files); `SIGO-1119`/`SIGO-1120` own `overlays.settingsDialog`.

## Variants

- `platform=desktop`: native macOS fused title bar with traffic lights (`x=18, y=15`), flat solid 264px drawer sidebar, and native Settings dialog.
- `platform=web`: browser workbench shell (`apps/web`), not rendered by this native macOS component.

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

`fullScreen` tracks native macOS window mode (`onModeChange`) and aligns the sidebar toggle with Search (`DP-050`). `sidebarCollapsed` collapses outer drawer width to `0px`, keeps children mounted, and reveals the Space letter tile + name in `DeskTitleBar`. Section-level states (`bots`, `workspaces`, `tabCreateOpen`, `focus`, `claudeView`, `requestMode`) are hosted in their respective Stage 4 slots.

The title bar has one Create button, after the tabs. The menu's `Terminal` action creates a shell tab immediately. `New terminal...` opens the dialog for choosing the destination, program, and placement.

## Props mapping

| Board              | Code                                                                      | Notes                                                                        |
| ------------------ | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `platform`         | Native macOS NSH target                                                   | Always `desktop` in `apps/desktop`                                           |
| `fullScreen`       | `DesktopShellProps.fullScreen` / `layout().fullScreen`                    | Synced from `<Window onModeChange>`                                          |
| `sidebarCollapsed` | `DesktopShell` `sidebarUserCollapsed` + `resolveNarrowWindowLayout`       | Auto-collapses below `820px` and auto-restores at `>= 820px`                 |
| `width`            | `resolveNarrowWindowLayout`                                               | Breakpoints `1080px` and `820px`; one pane below `1080px` is not in code yet |
| `sidebarOver`      | `DesktopShell`                                                            | Toggle below `820px`; veil over the page is not in code yet                  |
| `keys`             | Focus ring of the sidebar and list rows                                   | Not drawn from the board yet                                                 |
| `focus`            | `SplitTree` / `PaneChrome` (`SIGO-1118`)                                  | Owned by focused pane slice                                                  |
| `claudeView`       | `PaneChrome` / `ChatThread` (`SIGO-1108`)                                 | Owned by per-pane chat view mode                                             |
| `requestMode`      | `ChatThread` (`SIGO-1108`)                                                | Owned by Chat request card                                                   |
| `tabCreateOpen`    | `titleBar.tabs` (`SIGO-1107`)                                             | Native `Menu.popup` in TabBar                                                |
| `scratchRunning`   | `titleBar.tabs` (`SIGO-1107`) / `overlays.scratchSheet` (`SIGO-1111`)     | Driven by `SigoScratch`                                                      |
| `bots`             | `sidebar.bots` (`SIGO-1106`)                                              | Slot provided by `DeskShell`                                                 |
| `workspaces`       | `sidebar.footer` (`SIGO-1106`)                                            | Slot provided by `DeskShell`                                                 |
| `workspacesActive` | `sidebar.footer` (`SIGO-1106`)                                            | Active highlight when Web surface shows Workspaces                           |
| `current`          | `sidebar.spaces`                                                          | Row of the open agent when its computer is closed or offline                 |
| `botSelected`      | `sidebar.bots` (`SIGO-1106`)                                              | Active highlight when Web surface shows a Bot                                |
| `botAdd`           | Board-only helper                                                         | Demo helper on board only                                                    |
| `panes`            | `SplitTree` (`SIGO-1117`)                                                 | Driven by `SigoLayout` stage geometry                                        |
| `viewer`           | `titleBar.trailing` (`SIGO-1107`)                                         | Driven by `SigoProjection.windowChrome().viewerPresence`                     |
| `filesToggle`      | `DeskTitleBar` `desk-titlebar-files-toggle`                               | Toggles `rightRail` inline/overlay slot (`SIGO-1112`)                        |
| `headerEnd`        | None yet (Decision 0168)                                                  | Space kept at the right for Windows controls                                 |
| `offlineMachine`   | `sidebar.spaces` (`SIGO-1105`)                                            | Driven by `SigoProjection.sidebarSpaces()`                                   |
| `offlineFor`       | `sidebar.spaces` (`SIGO-1105`)                                            | Computed from `lastSeenAtMs`                                                 |
| `dimMain`          | `DeskMainStage` `dimWorkbench`                                            | Dims workbench to 45% when local core is disconnected                        |
| `workEmpty`        | `DeskStateEmptyWorkView`                                                  | Rendered in `DeskMainStage` when no terminals or no core                     |
| `workNotice`       | `DeskStateCoreLostView`                                                   | Floats over `DeskMainStage` on disconnect                                    |
| `grid`             | Board-only helper                                                         | Overview grid helper on board only                                           |
| `dividers`         | `LayoutShellSnapshot.paneResize` -> `PaneResizeOverlay` in the split tree | Resize mode handles (Decision 0180)                                          |
| `diffStats`        | `PaneChrome` (`SIGO-1118`)                                                | Deferred to PaneChrome / Changes                                             |
| `inbox`            | `sidebar.inbox` (`SIGO-1105`)                                             | Driven by `SigoProjection.sidebarInbox()`                                    |
| `explainerEntry`   | `sidebar.explainers` (`SIGO-1106`)                                        | Slot provided by `DeskShell`                                                 |
| `paneProps`        | Board-only helper                                                         | Demo helper on board only                                                    |
| `toast`            | `overlays.toasts` (`SIGO-1111`)                                           | `UndoCloseToast` and `ToastViewport`                                         |
| `computerNotice`   | `sidebar.footer` (`SIGO-1106`)                                            | Driven by `computerSnapshot().degradedCount`                                 |
| `tucked`           | None yet (Decision 0168)                                                  | `Only this one`: the other panes become names in the title row               |
| `home`             | None yet (Decision 0169)                                                  | Home is in front, so its row is the selected one                             |

## Tokens

- `surface-ground`: window, titlebar, and flat 264px sidebar background
- `surface-pane`: main stage empty/workbench pane surface
- `surface-card`: recovery and dialog card surface
- `fg`: primary text and active labels
- `fg-muted`: secondary labels and metadata
- `fg-subtle`: section headers and shortcut hints
- `fill-regular`: search trigger and Space tile background
- `fill-hover`: interactive row hover fill
- `fill-selected`: active Space row selection fill
- `line-hair`: subtle hairline divider inside dialogs and recovery cards
- `radius-row`: sidebar row and search button corner radius
- `radius-inner`: compact Space tile and icon button radius
- `radius-card`: main stage card corner radius

## Accessibility

- Every interactive control in `DeskTitleBar`, `DeskSidebarDrawer`, and the Right Rail carries `role` and `accessibilityLabel`.
- Narrow-window overlay drawers (Sidebar and Right Rail) dismiss on `Escape` and outside scrim press. Settings closes using its native window controls or Command-W.
- Sidebar text uses `select-none` and system arrow cursor (`cursor-default`).

## Do not

- Do not add borders, outer radius, shadows, or native vibrancy to the 264px sidebar rail (Decision 0058).
- Do not unmount `SplitTree` (`sigo.pane`) or `WebSurfaceView` (`sigo.webview`) when switching Main Stage views.
- Do not mutate `<Window closable>` while in native full-screen mode (`longbridge/nsh#6743`).
- Do not rely on `LayoutAnimation` `onEnd` callbacks for shell state transitions.
- Do not hardcode hex colors or raw font sizes outside `apps/desktop/src/ui/`.
