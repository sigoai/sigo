---
board: PaneCard
component: apps/desktop/src/workbench/chrome/PaneChrome.tsx#PaneChrome
---

# PaneChrome (Native macOS NSH)

One pane as a card ([PaneCard.dc.html](../../../../../docs/design/PaneCard.dc.html), [DeskPaneName.dc.html](../../../../../docs/design/DeskPaneName.dc.html), decisions 0138, 0156, 0162, [0168](../../../../../docs/design/decisions/0168-main-window-one-tree-one-sheet.md) and [0179](../../../../../docs/design/decisions/0179-tabs-on-top-places-and-agents.md), `DU-008`).

## Structure

- **Card**: `radius-card` with `corner-squircle`, no border and no shadow. Full opacity without focus (`sigo/no-dim-unfocused-pane`). Focus shows in the surface only: `surface-pane` with focus, `surface-pane-dim` without. A lone pane uses `surface-pane`.
- **Title row (`PaneTitleRow`, 44px)**: the name is one button with the agent icon, the name, and on the focused pane the Space (and the computer when it is not this one) and a chevron. A press focuses the pane; on the focused pane it opens the menu. The icon and name also move the pane, and the empty part of the row moves the window.
- **Tools at the right, focused pane only**: names of the tucked panes, a phone icon while a phone observes, `Only this one`, and one button for Terminal and Chat. A pane without focus has none; a red dot after its name says that it needs you.
- **Rename**: from the menu. The field opens over the name, which keeps its place. `Enter` and blur save, `Escape` cancels.
- **Menu (`buildPaneTitleMenu` and `popupMenu`)**: the panes out of view first, then Rename and the splits, the branch, Changes and Insert file, terminal ID, `More`, and last Close and End. The other tabs of the Space are in the strip above the cards.
- **Messages in the pane (`PaneInPaneBars`)**: one quiet block at the bottom of the pane (rule M7): a sentence, what it means, then the buttons. Another device types here (`Continue here`; after 300ms, so a pane that opens and takes control at once does not flash it), the computer is offline (`Try again`), the program ended (`Run again`, `Close`), and a file on its way. In the Terminal view the agent may also ask approval for an operation (`PaneApprovalBar`: `Approve`, `Decline`; SIGO-1216); Chat asks in its own card.
- **Body**: the `sigo.pane` Metal view with `TerminalSearchBar` (`Cmd+F`), `ViewportScrollPill` and `TerminalHistoryBoundary`, and `ChatPane` in the same place. The terminal takes the surface of the card as its default background.

## Variants

- `view`: `terminal` / `chat`. `summary` and `changes` are not implemented.
- `agent`: `claude` / `codex` / `agy` / `shell`. A program without a mark of its own shows the terminal icon.

## States

- `status`: attention / active / idle / exited
- `focused`: true / false
- `view`: terminal / chat / summary / changes
- `chatAvailable`: true / false
- `requestMode`: options / question / terminal
- `resize`: none / on / tight (Decision 0183; tight below 260px, where only the keys fit)
- `agent`: claude / codex / agy / shell
- `drag`: none / grip / gripHover / dragSource / ghost / dropLeft / dropRight / dropTop / dropBottom / dropSwap / dropOuter

An exited or offline pane has a quiet name (`fg-muted`), also with focus.

## Props mapping

| Board           | Code                                                        | Notes                                                                                                                                                                                                     |
| --------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`        | `PaneChromeSliceVm.agentState` and `exited`                 | State from the Host's Inbox                                                                                                                                                                               |
| `focused`       | `PaneChromeSliceVm.focused`                                 | Surface, tools and what a press on the name does                                                                                                                                                          |
| `solo`          | `PaneChromeSliceVm.solo`                                    | A lone pane cannot move                                                                                                                                                                                   |
| `place`         | `PaneSurroundings.space`                                    | Space, and the computer when it is not this one                                                                                                                                                           |
| `viewer`        | `PaneChromeSliceVm.viewerPresence`                          | Phone icon with a tooltip                                                                                                                                                                                 |
| `siblings`      | None                                                        | The tabs are in `TabStrip`                                                                                                                                                                                |
| `tucked`        | `PaneSurroundings.tucked`                                   | Names of the panes that are away, two and then `+N`; all are in the menu                                                                                                                                  |
| `canZoom`       | `PaneSurroundings.split`                                    | Shows `Only this one`                                                                                                                                                                                     |
| `files`         | None                                                        | The Files button is in `TabStrip`                                                                                                                                                                         |
| `branch`        | `PaneSpace.branch`, `PaneSurroundings.files`                | Rows in the menu                                                                                                                                                                                          |
| `lead`          | None                                                        | `TabStrip` makes room for the window controls                                                                                                                                                             |
| `tail`          | None                                                        | Windows only                                                                                                                                                                                              |
| `view`          | `SigoChat.viewModes()`                                      | Switches visibility; `sigo.pane` stays mounted                                                                                                                                                            |
| `chatAvailable` | `PaneChromeSliceVm.chatAvailable`                           | Shows the button for Terminal and Chat                                                                                                                                                                    |
| `requestMode`   | `ChatPane`                                                  | See `ChatRequestCard.spec.md`                                                                                                                                                                             |
| `chat`          | `ChatPane`                                                  | See `ChatPane.spec.md`                                                                                                                                                                                    |
| `title`         | `PaneChromeSliceVm.title`                                   | One line, cut at the end                                                                                                                                                                                  |
| `meta`          | None                                                        | `place` says it                                                                                                                                                                                           |
| `agent`         | `PaneChromeSliceVm.programKey`, `programName` and `isAgent` | Through `AgentMark`                                                                                                                                                                                       |
| `lines`         | `sigo.pane`                                                 | Drawn by Rust                                                                                                                                                                                             |
| `note`          | `paneNote(slice)`                                           | For example, who typed last                                                                                                                                                                               |
| `ptySize`       | `PaneChromeSliceVm.cols` and `rows`                         | Not shown                                                                                                                                                                                                 |
| `notice`        | `PaneObservingBar`                                          | `<device> is typing here` with `Continue here`                                                                                                                                                            |
| `fitCols`       | None                                                        | The message says that the terminal keeps the size it has there                                                                                                                                            |
| `exit`          | `PaneBottomBar`                                             | `Ended`, or `Ended with an error` and the exit code                                                                                                                                                       |
| `offline`       | `PaneChromeProps.offline`                                   | `<computer> is offline` with `Try again`                                                                                                                                                                  |
| `summary`       | None                                                        | Not implemented                                                                                                                                                                                           |
| `diffStat`      | None                                                        | Not implemented                                                                                                                                                                                           |
| `changes`       | None                                                        | Not implemented                                                                                                                                                                                           |
| `changesState`  | None                                                        | Not implemented                                                                                                                                                                                           |
| `menu`          | `buildPaneTitleMenu` and `popupMenu`                        | Native macOS menu, from the name or a secondary click                                                                                                                                                     |
| `more`          | `buildPaneTitleMenu` -> `More` submenu                      | Chat view, Resize pane, Font size in one level. Native `NSMenu`: headings are disabled rows, a reason follows its label                                                                                   |
| `resize`        | `LayoutShellSnapshot.paneResize` via `usePaneResize`        | `Resizing`, `Cancel esc` and `Save ↵` in the title row. `sigo-native` (`appkit/resize_keys.rs`) reads the keys, so none reach the terminal. |
| `terminalId`    | `formatCopyTerminalId(...)`                                 | In the menu, with the machine before it when it is remote                                                                                                                                                 |
| `renaming`      | `PaneTitleRowProps.renaming`                                | Field over the name                                                                                                                                                                                       |
| `drop`          | `sigo.pane`                                                 | File drop is handled in AppKit                                                                                                                                                                            |
| `transfer`      | `PaneChromeProps.transfer`                                  | `PaneUploadBar`                                                                                                                                                                                           |
| `marks`         | `sigo.pane`                                                 | Command marks                                                                                                                                                                                             |
| `interrupted`   | `PaneBottomBar`                                             | Exit and offline messages                                                                                                                                                                                 |
| `drag`          | `PaneTitleRowProps.dragPayload`                             | See `PaneDrag.spec.md`                                                                                                                                                                                    |
| `dragLabel`     | `PaneDragGhost`                                             | Icon and name                                                                                                                                                                                             |
| `onFocus`       | `SigoLayout.dispatch({ type: "focusPane" })`                | Also gives `sigo.pane` the keyboard                                                                                                                                                                       |
| `onView`        | `SigoChat.setViewMode(...)`                                 | One button for both ways                                                                                                                                                                                  |
| `rowFocus`      | None                                                        | Focus outline in the list of changed files                                                                                                                                                                |

## Tokens

- `surface-pane`, `surface-pane-dim`: card surface with and without focus
- `fill-faint`: messages
- `fill-regular`, `fill-hover`, `fill-selected`: tucked names, pressed and hovered tools
- `status-attention`: dot of a pane that needs you
- `fg`, `fg-muted`, `fg-subtle`: name, quiet name, place and tools
- `line-focus`, `line-well-focus`: keyboard focus and the rename field
- `radius-card`, `radius-row`, `radius-inner`, `radius-capsule`: card, buttons, field, tucked names

## Accessibility

- The name is a button named `<title>, menu` with focus, and `<title>` or `<title>, needs you` without.
- Every tool has a name and a tooltip with its keys. The phone icon is an image named after the device.
- The card is a region named after the pane.

## Do not

- Do not add a border, a shadow or lower opacity to a pane.
- Do not unmount `sigo.pane` when switching between Terminal and Chat.
- Do not draw menus in the window; use `popupMenu`.
- Do not subscribe `PaneChrome` to global layout snapshots while `SigoProjection.paneChrome(paneId)` is active.
- Do not add tools to a pane without focus.
