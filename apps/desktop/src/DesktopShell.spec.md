---
board: DeskShell
component: apps/desktop/src/DesktopShell.tsx#DesktopShell
---

# DeskShell (Native macOS NSH)

The one main window ([DeskShell.dc.html](../../../docs/design/DeskShell.dc.html), [MainCards.dc.html](../../../docs/design/MainCards.dc.html), decisions [0058](../../../docs/design/decisions/0058-sidebar-flat-rail.md), [0159](../../../docs/design/decisions/0159-desktop-narrow-window-rail-and-sidebar.md), [0168](../../../docs/design/decisions/0168-main-window-one-tree-one-sheet.md) and [0179](../../../docs/design/decisions/0179-tabs-on-top-places-and-agents.md), ADR-0087).

## Structure

- **Window (`apps/desktop/App.tsx`)**: hidden title bar, 1280 by 900 at first, 640 by 420 at least. Every pane and page is a card on `surface-ground`, 4px from the window edges and from each other.
- **Sidebar (`DeskSidebarDrawer` and `sidebar/DeskSidebar.tsx`)**: 264px, flat on `surface-ground`. Search and the sidebar button beside the window controls, then the places (Bots, and the Spaces of each computer) above the agents, and the foot: the name of the person with its menu at the left, Tasks and Settings at the right ([decision 0268](../../../docs/design/decisions/0268-a-device-that-waits-stands-in-the-middle.md)). Each of the two lists scrolls by itself. Collapsing moves the width to 0 and keeps the rows mounted. The sidebar button then stands before the tabs, with a red dot when something needs you.
- **Tabs (`workbench/tabs/TabStrip.tsx`)**: the 44px above the cards, level with the window controls (`resolveBarLine`, decision 0263), as long as a Space is in front, with one tab too. The one in front has light that falls on its card (`TabLight`). `+`, the tabs that do not fit, and the two views of the Files card ([FilesViewButtons](./files/FilesViewButtons.tsx)) are at its end. While a computer is away there are no tabs, and the two stay above the card of its kept files. Pages without a Space have no tabs.
- **Main stage (`DeskMainStage`)**: the panes (`SplitTree`), the Web surface (`sigo.webview`), the empty pages, the core-lost card and recovery. The panes and the Web surface are hidden, never unmounted, and the panes stay below the tabs while a page is in front, so no terminal changes its size. Panes of tabs that were in front lately stay mounted too, so going back to one only shows it ([ADR-0111](../../../docs/adr/0111-switching-shows-what-is-already-there.md)).
- **Files (`DeskRightRailHost`)**: a 264px card at the right of the panes, below the tabs, or over the panes in a narrow window. `Files` and `Changes` above it open it, change its view, and close it when pressed again ([decision 0195](../../../docs/design/decisions/0195-files-and-agents-read-at-a-glance.md)).
- **Narrow window (`narrow-window.ts`, rule M15)**: from 1080px Files is beside the panes while they keep 480px. Under 1080px it lies over them, below the tabs, and a split shows only the pane with focus; the others are names in its title row. Under 820px the sidebar collapses by itself and opens over the page. What lies under a side panel is veiled (`PageVeil`): a press there closes the panel and does nothing else.
- **Notice (`Notice` and `ToastViewport` of `src/ui`)**: one message of the window at the bottom center of the page (rule M8). A new one stands in for the last one. It stays above the message field while a chat is open.
- **Device request (`account/DeviceRequestDialog.tsx`)**: a phone, browser or computer that waits for approval is asked about in the middle of the window.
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
- `bots`: signedOut / empty / populated / localOffline / quotaExhausted / unavailable / needsFix
- `inboxUnavailable`: true / false
- `pinned`: none / mixed / many / offline / all
- `computers`: this / other / all
- `reach`: online / offline / notApproved / noneApproved / allOffline (only `platform=web`)
- `machines`: none / online / opened / offline / empty
- `computerUpdate`: none / computer / app
- `update`: none / downloading / ready / available
- `workspaces`: off / solo / shared
- `tabs`: several / one / many / list
- `accountMenu`: true / false
- `deviceWaiting`: true / false
- `agentSort`: need / space
- `tucked`: true / false
- `width`: wide / medium / narrow
- `sidebarOver`: true / false
- `keys`: none / sidebar / list / command

Full screen has no window controls, so Search and the sidebar button start at the left. `tabCreateOpen` is the menu of the `+` of the tabs: Terminal, the agents of this computer, New terminal…, Scratch and worktrees.

## Props mapping

| Board              | Code                                                                      | Notes                                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform`         | Native macOS NSH target                                                   | Always `desktop` in `apps/desktop`                                                                                                                                                          |
| `fullScreen`       | `DesktopShellProps.fullScreen` / `layout().fullScreen`                    | From `<Window onModeChange>`                                                                                                                                                                |
| `sidebarCollapsed` | `sidebarChrome().sidebarCollapsed` and `resolveNarrowWindowLayout`        | Collapses by itself under 820px, which never changes the stored choice                                                                                                                      |
| `width`            | `resolveNarrowWindowLayout`                                               | Breakpoints 1080px and 820px; one pane under 1080px                                                                                                                                         |
| `sidebarOver`      | `DeskSidebarDrawer` and `PageVeil`                                        | The sidebar opens over the page under 820px                                                                                                                                                 |
| `keys`             | Focus outline of the rows; the keys of the tabs (`command`)               | Only `command` is drawn, by `TabStrip` (decision 0232)                                                                                                                                      |
| `focus`            | `SplitTree` / `PaneChrome`                                                | Focused pane slice                                                                                                                                                                          |
| `claudeView`       | `PaneChrome` / `ChatPane`                                                 | View mode of each pane                                                                                                                                                                      |
| `requestMode`      | `ChatRequestCard`                                                         | Owned by Chat                                                                                                                                                                               |
| `tabCreateOpen`    | `TabStrip` (`tab-strip-menus.ts`)                                         | Native macOS menu of the `+` of the tabs                                                                                                                                                    |
| `scratchRunning`   | `TabStrip` / `ScratchSheet`                                               | From `SigoScratch`                                                                                                                                                                          |
| `bots`             | `SidebarBotsGroup`, `SidebarUnavailable`, `buildBotRows`                  | From `SigoProjection.sidebarBots()`                                                                                                                                                         |
| `inboxUnavailable` | `SidebarUnavailable`                                                      | From `SigoProjection.sidebarInbox().problem`                                                                                                                                                |
| `pinned`           | Not built                                                                 | The group `Pinned` on top of the sidebar (decision 0278, ADR-0135). A row of an offline computer ends with `Offline`, and its tooltip names the computer, also when the name is not cut off |
| `computers`        | `SidebarSpacesHead`, `sidebar-filter.ts`                                  | `shownEnvironmentId` of the Spaces slice, which `SidebarChromeController` keeps                                                                                                             |
| `reach`            | Not used                                                                  | Only the browser draws it (`platform=web`, decision 0272)                                                                                                                                   |
| `machines`         | `DeskSidebar` (`buildPlaceRows`)                                          | One row for each Remote machine, with its Spaces under it while it is open                                                                                                                  |
| `computerUpdate`   | `DeskSidebar` (`resolveComputerUpdate`)                                   | From the status of the Computer: `update_computer` or `update_app`                                                                                                                          |
| `update`           | `FootUpdateButton`                                                        | The next version of Sigo at the foot, from the updater snapshot (decision 0260)                                                                                                             |
| `workspaces`       | `SidebarFooter`                                                           | Tasks beside Settings in the foot (decision 0268)                                                                                                                                           |
| `workspacesActive` | `SidebarFooter`                                                           | Tasks is selected while the Web surface shows a Workspace                                                                                                                                   |
| `botSelected`      | `DeskSidebar`                                                             | Selected while the Web surface shows the Bot                                                                                                                                                |
| `current`          | `DeskSidebar`                                                             | The row of the open agent                                                                                                                                                                   |
| `botAdd`           | Board-only helper                                                         | Demo helper on board only                                                                                                                                                                   |
| `projects`         | Not implemented                                                           | Draft: the pinned Projects of `DeskProjectHome`, shown in the group `Pinned`                                                                                                                |
| `worktree`         | Board-only helper                                                         | Names the worktree of the demo                                                                                                                                                              |
| `panes`            | `SplitTree`                                                               | Geometry from `SigoLayout`                                                                                                                                                                  |
| `viewer`           | `PaneTitleRow`                                                            | Phone icon on the focused pane                                                                                                                                                              |
| `filesToggle`      | `TabStrip` (`StripFiles.view`)                                            | `open` is Files and `changes` is Changes                                                                                                                                                    |
| `changeCount`      | `StripFiles.changedFiles`                                                 | Only while the card is open: a closed one is not kept up                                                                                                                                    |
| `headerEnd`        | None                                                                      | Windows only                                                                                                                                                                                |
| `offlineMachine`   | `DeskSidebar`                                                             | From `SigoProjection.sidebarSpaces()`                                                                                                                                                       |
| `offlineFor`       | `computerMenu`                                                            | Last line of the menu of the computer, from `lastSeenAtMs`                                                                                                                                  |
| `dimMain`          | `DeskMainStage` `dimWorkbench`                                            | Panes at 75% without input while the local core is away                                                                                                                                     |
| `workEmpty`        | `DeskStateEmptyWorkView`                                                  | No core, loading, no Space, or a Space without terminals                                                                                                                                    |
| `workNotice`       | `DeskStateCoreLostView`                                                   | One notice over the dimmed panes                                                                                                                                                            |
| `grid`             | Board-only helper                                                         | Overview grid helper on board only                                                                                                                                                          |
| `dividers`         | `LayoutShellSnapshot.paneResize` -> `PaneResizeOverlay` in the split tree | Resize mode handles (Decision 0183)                                                                                                                                                         |
| `diffStats`        | `StripFiles.changes`                                                      | In the title menu                                                                                                                                                                           |
| `inbox`            | `DeskSidebar`                                                             | What needs you is the first group of the agents                                                                                                                                             |
| `explainerEntry`   | `DeskSidebar`                                                             | No row is selected while the Web surface shows Explainers                                                                                                                                   |
| `paneProps`        | Board-only helper                                                         | Demo helper on board only                                                                                                                                                                   |
| `toast`            | `overlays.toasts`                                                         | `UndoCloseToast` and `ToastViewport`                                                                                                                                                        |
| `accountMenu`      | `SidebarFooter`, `accountMenu()`                                          | A native macOS menu (decision 0156)                                                                                                                                                         |
| `deviceWaiting`    | `SidebarFooter`                                                           | The same red dot, while a device waits for approval                                                                                                                                         |
| `computerNotice`   | `SidebarFooter`                                                           | Red dot, from `computerSnapshot().degradedCount`                                                                                                                                            |
| `tucked`           | `PaneTitleRow` (`tucked`)                                                 | Names of the panes that `Only this one` or a narrow window put away                                                                                                                         |
| `tabs`             | `DesktopShellProps.tabBar` / `TabStrip`                                   | From `SigoProjection.tabBar()`; the list of the others is a native macOS menu                                                                                                               |
| `agentSort`        | `DeskSidebar`                                                             | By need or by Space, from the button of the list                                                                                                                                            |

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
- `radius-row`: sidebar rows and tabs
- `radius-inner`: icon buttons
- `radius-card`: cards of the main stage

## Accessibility

- Every control in the sidebar, the title rows and Files has a role and a name.
- Narrow-window overlay drawers (Sidebar and Right Rail) dismiss on `Escape` and on a press beside them. Settings closes using its native window controls or Command-W.
- Sidebar text uses `select-none` and system arrow cursor (`cursor-default`).

## Do not

- Do not add borders, outer radius, shadows, or native vibrancy to the 264px sidebar rail (Decision 0058).
- Do not unmount `SplitTree` (`sigo.pane`) or `WebSurfaceView` (`sigo.webview`) when switching Main Stage views.
- Do not put what is in front into the data of a list. A click would build every row again (`sidebar/sidebar-front.ts`).
- Do not mutate `<Window closable>` while in native full-screen mode (`longbridge/nsh#6743`).
- Do not rely on `LayoutAnimation` `onEnd` callbacks for shell state transitions.
- Do not hardcode hex colors or raw font sizes outside `apps/desktop/src/ui/`.
