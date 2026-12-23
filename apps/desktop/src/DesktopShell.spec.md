---
board: DeskShell
component: apps/desktop/src/DesktopShell.tsx#DesktopShell
---

# DeskShell (Native macOS NSH)

The one main window ([DeskShell.dc.html](../../../docs/design/DeskShell.dc.html), [MainCards.dc.html](../../../docs/design/MainCards.dc.html), decisions [0058](../../../docs/design/decisions/0058-sidebar-flat-rail.md), [0159](../../../docs/design/decisions/0159-desktop-narrow-window-rail-and-sidebar.md), [0168](../../../docs/design/decisions/0168-main-window-one-tree-one-sheet.md) and [0169](../../../docs/design/decisions/0169-one-main-line-and-home.md), ADR-0087).

## Structure

- **Window (`apps/desktop/App.tsx`)**: hidden title bar, 1280 by 900 at first, 640 by 420 at least. There is no top bar: every pane and page is a card on `surface-ground`, 8px from the window edges and from each other.
- **Sidebar (`DeskSidebarDrawer` and `sidebar/DeskSidebar.tsx`)**: 264px, flat on `surface-ground`. Search and the sidebar button beside the window controls, Home, Pinned, Bots, Computers with their Spaces, agents and terminals as one tree, and the account row. Collapsing moves the width to 0 and keeps the rows mounted. The sidebar button and Search then sit on the first card.
- **Main stage (`DeskMainStage`)**: the panes (`SplitTree`), Home, the Web surface (`sigo.webview`), the empty-work card, the core-lost card and recovery. The panes and the Web surface are hidden, never unmounted.
- **Files (`DeskRightRailHost`)**: a 264px card at the right of the panes, or over them in a narrow window.
- **Narrow window (`narrow-window.ts`)**: from 1080px Files is beside the panes while they keep 480px; from 820px to 1079px it lies over them; under 820px the sidebar collapses by itself and opens over the panes.
- **Settings (`settings/SettingsWindow.tsx`)**: a window of its own (decision 0167).
- **Slots (`shell/slots.ts`)**: where features plug in, so the frame does not change with them.

## Variants

- `platform=desktop`: this component.
- `platform=web`: `apps/web`, not drawn here.

## States

- `focus`: claude / zsh / dev
- `claudeView`: terminal / chat / changes
- `requestMode`: options / terminal
- `platform`: desktop / web
- `fullScreen`: true / false
- `sidebarCollapsed`: true / false
- `tabCreateOpen`: true / false
- `bots`: signedOut / empty / populated / localOffline / quotaExhausted
- `machines`: none / online / offline / empty
- `computerUpdate`: none / computer / app
- `workspaces`: off / solo / shared
- `tucked`: true / false
- `width`: wide / medium / narrow
- `sidebarOver`: true / false
- `keys`: none / sidebar / list

Full screen has no window controls, so Search and the sidebar button start at the left. `tabCreateOpen` is the `+` menu of a Space: New agent, Terminal, New terminal…, Scratch and worktrees.

## Props mapping

| Board              | Code                                                                      | Notes                                                                  |
| ------------------ | ------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `platform`         | Native macOS NSH target                                                   | Always `desktop` in `apps/desktop`                                     |
| `fullScreen`       | `DesktopShellProps.fullScreen` / `layout().fullScreen`                    | From `<Window onModeChange>`                                           |
| `sidebarCollapsed` | `sidebarChrome().sidebarCollapsed` and `resolveNarrowWindowLayout`        | Collapses by itself under 820px, which never changes the stored choice |
| `width`            | `resolveNarrowWindowLayout`                                               | Breakpoints 1080px and 820px; one pane under 1080px is not in code     |
| `sidebarOver`      | `DesktopShell`                                                            | The sidebar opens under 820px; the veil over the page is not in code   |
| `keys`             | Focus outline of the rows                                                 | Not drawn from the board yet                                           |
| `focus`            | `SplitTree` / `PaneChrome`                                                | Focused pane slice                                                     |
| `claudeView`       | `PaneChrome` / `ChatPane`                                                 | View mode of each pane                                                 |
| `requestMode`      | `ChatRequestCard`                                                         | Owned by Chat                                                          |
| `tabCreateOpen`    | `createInSpaceMenu`                                                       | Native macOS menu of the `+` of a Space                                |
| `scratchRunning`   | `createInSpaceMenu` / `ScratchSheet`                                      | From `SigoScratch`                                                     |
| `bots`             | `DeskSidebar` (`buildBotRows`)                                            | From `SigoProjection.sidebarBots()`                                    |
| `machines`         | `DeskSidebar` (`buildSidebarTree`)                                        | A row of its own only when offline or without a Space                  |
| `computerUpdate`   | `DeskSidebar` (`resolveComputerUpdate`)                                   | From the status of the Computer: `update_computer` or `update_app`     |
| `workspaces`       | `SidebarAccountRow`                                                       | Workspaces button beside the account                                   |
| `workspacesActive` | `SidebarAccountRow`                                                       | Selected while the Web surface shows Workspaces                        |
| `botSelected`      | `DeskSidebar`                                                             | Selected while the Web surface shows the Bot                           |
| `current`          | `DeskSidebar`                                                             | The row of the open agent                                              |
| `botAdd`           | Board-only helper                                                         | Demo helper on board only                                              |
| `panes`            | `SplitTree`                                                               | Geometry from `SigoLayout`                                             |
| `viewer`           | `PaneTitleRow`                                                            | Phone icon on the focused pane                                         |
| `filesToggle`      | `PaneTitleRow` (`PaneFiles`)                                              | Files button on the focused pane                                       |
| `headerEnd`        | None                                                                      | Windows only                                                           |
| `offlineMachine`   | `DeskSidebar`                                                             | From `SigoProjection.sidebarSpaces()`                                  |
| `offlineFor`       | `computerMenu`                                                            | Last line of the menu of the computer, from `lastSeenAtMs`             |
| `dimMain`          | `DeskMainStage` `dimWorkbench`                                            | Panes at 75% without input while the local core is away                |
| `workEmpty`        | `DeskStateEmptyWorkView` / `HomePage`                                     | No core or loading, or Home without terminals                          |
| `workNotice`       | `DeskStateCoreLostView`                                                   | Over the panes                                                         |
| `grid`             | Board-only helper                                                         | Overview grid helper on board only                                     |
| `dividers`         | `LayoutShellSnapshot.paneResize` -> `PaneResizeOverlay` in the split tree | Resize mode handles (Decision 0180)                                    |
| `diffStats`        | `PaneFiles.changes`                                                       | In the title menu                                                      |
| `inbox`            | `HomePage` and marks in `DeskSidebar`                                     | There is no Inbox list (decision 0169)                                 |
| `explainerEntry`   | `accountMenu`                                                             | Explainers in the account menu                                         |
| `paneProps`        | Board-only helper                                                         | Demo helper on board only                                              |
| `toast`            | `overlays.toasts`                                                         | `UndoCloseToast` and `ToastViewport`                                   |
| `computerNotice`   | `SidebarAccountRow`                                                       | Red dot, from `computerSnapshot().degradedCount`                       |
| `tucked`           | `PaneTitleRow` (`tucked`)                                                 | Names of the panes that `Only this one` put away                       |
| `home`             | `homeInFront`                                                             | The Home row is selected                                               |

## Tokens

- `surface-ground`: window and sidebar
- `surface-pane`: every card of the main stage, and Files
- `surface-card`: recovery and dialog card surface
- `fg`: primary text and active labels
- `fg-muted`: secondary labels and metadata
- `fg-subtle`: section headers and shortcut hints
- `fill-strong`: account letter
- `fill-hover`: interactive row hover fill
- `fill-selected`: selected row
- `line-hair`: subtle hairline divider inside dialogs and recovery cards
- `radius-row`: sidebar rows
- `radius-inner`: icon buttons
- `radius-card`: cards of the main stage

## Accessibility

- Every control in the sidebar, the title rows and Files has a role and a name.
- Narrow-window overlay drawers (Sidebar and Right Rail) dismiss on `Escape` and outside scrim press. Settings closes using its native window controls or Command-W.
- Sidebar text uses `select-none` and system arrow cursor (`cursor-default`).

## Do not

- Do not add borders, outer radius, shadows, or native vibrancy to the 264px sidebar rail (Decision 0058).
- Do not unmount `SplitTree` (`sigo.pane`) or `WebSurfaceView` (`sigo.webview`) when switching Main Stage views.
- Do not mutate `<Window closable>` while in native full-screen mode (`longbridge/nsh#6743`).
- Do not rely on `LayoutAnimation` `onEnd` callbacks for shell state transitions.
- Do not hardcode hex colors or raw font sizes outside `apps/desktop/src/ui/`.
