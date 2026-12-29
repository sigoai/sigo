---
board: DeskShell
component: apps/desktop/src/DesktopShell.tsx#DesktopShell
---

# DeskShell (Native macOS NSH)

The one main window ([DeskShell.dc.html](../../../docs/design/DeskShell.dc.html), [MainCards.dc.html](../../../docs/design/MainCards.dc.html), decisions [0058](../../../docs/design/decisions/0058-sidebar-flat-rail.md), [0159](../../../docs/design/decisions/0159-desktop-narrow-window-rail-and-sidebar.md), [0168](../../../docs/design/decisions/0168-main-window-one-tree-one-sheet.md) and [0179](../../../docs/design/decisions/0179-tabs-on-top-places-and-agents.md), ADR-0087).

## Structure

- **Window (`apps/desktop/App.tsx`)**: hidden title bar, 1280 by 900 at first, 640 by 420 at least. Every pane and page is a card on `surface-ground`, 8px from the window edges and from each other.
- **Navigation (`navigation/Navigation.tsx`, [decision 0227](../../../docs/design/decisions/0227-a-navigation-with-three-places.md))**: 72px at the left edge of every window, under the window controls. An icon for Bots, Terminals and Workspaces, each with the number of what waits there, and the account at the foot. The Place follows from the page in front (`navigation/places.ts`); an icon goes back to the page its Place was left on (`navigation/open-place.ts`).
- **List (`DeskSidebarDrawer` and `sidebar/DeskSidebar.tsx`)**: 232px beside it, flat on `surface-ground`, with Search and the sidebar button above the list of the Place in front (`BotsList`, `TerminalsList`, `WorkspacesList`). All three stay mounted. Collapsing moves the width to 0 and keeps the rows mounted. The sidebar button then stands before the tabs.
- **Tabs (`workbench/tabs/TabStrip.tsx`)**: 44px above the cards, level with the window controls, as long as a Space is in front, with one tab too. The one in front has light that falls on its card (`TabLight`). `+`, the tabs that do not fit, and the two views of the Files card ([FilesViewButtons](./files/FilesViewButtons.tsx)) are at its end. While a computer is away there are no tabs, and the two stay above the card of its kept files. Pages without a Space have no tabs.
- **Main stage (`DeskMainStage`)**: the panes (`SplitTree`), the Web surface (`sigo.webview`), the empty pages, the core-lost card and recovery. The panes and the Web surface are hidden, never unmounted, and the panes stay below the tabs while a page is in front, so no terminal changes its size. Panes of tabs that were in front lately stay mounted too, so going back to one only shows it ([ADR-0111](../../../docs/adr/0111-switching-shows-what-is-already-there.md)).
- **Files (`DeskRightRailHost`)**: a 264px card at the right of the panes, below the tabs, or over the panes in a narrow window. `Files` and `Changes` above it open it, change its view, and close it when pressed again ([decision 0195](../../../docs/design/decisions/0195-files-and-agents-read-at-a-glance.md)).
- **Narrow window (`narrow-window.ts`, rule M15)**: from 1080px Files is beside the panes while they keep 480px. Under 1080px it lies over them, below the tabs, and a split shows only the pane with focus; the others are names in its title row. Under 820px the sidebar collapses by itself and opens over the page. What lies under a side panel is veiled (`PageVeil`): a press there closes the panel and does nothing else.
- **Notice (`Notice` and `ToastViewport` of `src/ui`)**: one message of the window at the bottom center of the page (rule M8). A new one stands in for the last one. It stays above the message field while a chat is open.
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
- `computers`: this / other / all
- `machines`: none / online / opened / offline / empty
- `computerUpdate`: none / computer / app
- `workspaces`: off / solo / shared
- `tabs`: several / one / many / list
- `agentSort`: need / space
- `tucked`: true / false
- `width`: wide / medium / narrow
- `sidebarOver`: true / false
- `keys`: none / sidebar / list / command

Full screen has no window controls, and nothing else moves. `tabCreateOpen` is the menu of the `+` of the tabs: Terminal, the agents of this computer, New terminal…, Scratch and worktrees.

## Props mapping

| Board              | Code                                                                      | Notes                                                                           |
| ------------------ | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `platform`         | Native macOS NSH target                                                   | Always `desktop` in `apps/desktop`                                              |
| `fullScreen`       | `DesktopShellProps.fullScreen` / `layout().fullScreen`                    | From `<Window onModeChange>`                                                    |
| `sidebarCollapsed` | `sidebarChrome().sidebarCollapsed` and `resolveNarrowWindowLayout`        | Collapses by itself under 820px, which never changes the stored choice          |
| `width`            | `resolveNarrowWindowLayout`                                               | Breakpoints 1080px and 820px; one pane under 1080px                             |
| `sidebarOver`      | `DeskSidebarDrawer` and `PageVeil`                                        | The sidebar opens over the page under 820px                                     |
| `keys`             | Focus outline of the rows; the keys of the tabs (`command`)               | Only `command` is drawn, by `TabStrip` (decision 0232)                          |
| `focus`            | `SplitTree` / `PaneChrome`                                                | Focused pane slice                                                              |
| `claudeView`       | `PaneChrome` / `ChatPane`                                                 | View mode of each pane                                                          |
| `requestMode`      | `ChatRequestCard`                                                         | Owned by Chat                                                                   |
| `tabCreateOpen`    | `TabStrip` (`tab-strip-menus.ts`)                                         | Native macOS menu of the `+` of the tabs                                        |
| `scratchRunning`   | `TabStrip` / `ScratchSheet`                                               | From `SigoScratch`                                                              |
| `bots`             | `BotsList`, `SidebarUnavailable`, `buildBotRows`                          | From `SigoProjection.sidebarBots()`                                             |
| `inboxUnavailable` | `SidebarUnavailable`                                                      | From `SigoProjection.sidebarInbox().problem`                                    |
| `computers`        | `SidebarSpacesHead`, `sidebar-filter.ts`                                  | `shownEnvironmentId` of the Spaces slice, which `SidebarChromeController` keeps |
| `machines`         | `DeskSidebar` (`buildPlaceRows`)                                          | One row for each Remote machine, with its Spaces under it while it is open      |
| `computerUpdate`   | `DeskSidebar` (`resolveComputerUpdate`)                                   | From the status of the Computer: `update_computer` or `update_app`              |
| `workspaces`       | `WorkspacesList`, `buildWorkspaceRows`                                    | From `SigoProjection.sidebarBots().workspaces`                                  |
| `workspacesActive` | `Navigation`                                                              | Selected while the Web surface shows Workspaces                                 |
| `nav`              | `placeInFront`                                                            | Follows from the page in front, kept nowhere                                    |
| `workspaceOpen`    | `WorkspacesList`                                                          | The Workspace in front, or the last one                                         |
| `workspacePage`    | `selectionOf`                                                             | From the route of the page                                                      |
| `navHover`         | Tooltip of `NavigationItem`                                               | A native tooltip at the right of the icon                                       |
| `botSelected`      | `BotsList`                                                                | Selected while the Web surface shows the Bot                                    |
| `current`          | `DeskSidebar`                                                             | The row of the open agent                                                       |
| `botAdd`           | Board-only helper                                                         | Demo helper on board only                                                       |
| `panes`            | `SplitTree`                                                               | Geometry from `SigoLayout`                                                      |
| `viewer`           | `PaneTitleRow`                                                            | Phone icon on the focused pane                                                  |
| `filesToggle`      | `TabStrip` (`StripFiles.view`)                                            | `open` is Files and `changes` is Changes                                        |
| `changeCount`      | `StripFiles.changedFiles`                                                 | Only while the card is open: a closed one is not kept up                        |
| `headerEnd`        | None                                                                      | Windows only                                                                    |
| `offlineMachine`   | `DeskSidebar`                                                             | From `SigoProjection.sidebarSpaces()`                                           |
| `offlineFor`       | `computerMenu`                                                            | Last line of the menu of the computer, from `lastSeenAtMs`                      |
| `dimMain`          | `DeskMainStage` `dimWorkbench`                                            | Panes at 75% without input while the local core is away                         |
| `workEmpty`        | `DeskStateEmptyWorkView`                                                  | No core, loading, no Space, or a Space without terminals                        |
| `workNotice`       | `DeskStateCoreLostView`                                                   | One notice over the dimmed panes                                                |
| `grid`             | Board-only helper                                                         | Overview grid helper on board only                                              |
| `dividers`         | `LayoutShellSnapshot.paneResize` -> `PaneResizeOverlay` in the split tree | Resize mode handles (Decision 0183)                                             |
| `diffStats`        | `StripFiles.changes`                                                      | In the title menu                                                               |
| `inbox`            | `DeskSidebar`                                                             | What needs you is the first group of the agents                                 |
| `explainerEntry`   | `WorkspacesList`                                                          | `My Explainers`, the last row                                                   |
| `paneProps`        | Board-only helper                                                         | Demo helper on board only                                                       |
| `toast`            | `overlays.toasts`                                                         | `UndoCloseToast` and `ToastViewport`                                            |
| `computerNotice`   | `AccountItems`                                                            | Red dot, from `computerSnapshot().degradedCount`                                |
| `tucked`           | `PaneTitleRow` (`tucked`)                                                 | Names of the panes that `Only this one` or a narrow window put away             |
| `tabs`             | `DesktopShellProps.tabBar` / `TabStrip`                                   | From `SigoProjection.tabBar()`; the list of the others is a native macOS menu   |
| `agentSort`        | `DeskSidebar`                                                             | By need or by Space, from the button of the list                                |

## Tokens

- `surface-ground`: window, navigation and list, and the ring of a number
- `status-attention`: number of what waits in a Place, and the dot of the account
- `fg-on-danger`: that number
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
- `radius-card`: cards of the main stage, and the icons of the navigation

## Accessibility

- The icons of the navigation say what waits: `Bots, 1 needs you`. Tab reaches them and the rows of the lists; Enter and Space open.
- Every control in the sidebar, the title rows and Files has a role and a name.
- Narrow-window overlay drawers (Sidebar and Right Rail) dismiss on `Escape` and on a press beside them. Settings closes using its native window controls or Command-W.
- Sidebar text uses `select-none` and system arrow cursor (`cursor-default`).

## Do not

- Do not add borders, outer radius, shadows, or native vibrancy to the 232px list (Decision 0058).
- Do not unmount `SplitTree` (`sigo.pane`) or `WebSurfaceView` (`sigo.webview`) when switching Main Stage views.
- Do not put what is in front into the data of a list. A click would build every row again (`sidebar/sidebar-front.ts`).
- Do not mutate `<Window closable>` while in native full-screen mode (`longbridge/nsh#6743`).
- Do not rely on `LayoutAnimation` `onEnd` callbacks for shell state transitions.
- Do not hardcode hex colors or raw font sizes outside `apps/desktop/src/ui/`.
