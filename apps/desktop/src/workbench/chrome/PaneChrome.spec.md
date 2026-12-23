---
board: PaneCard
component: apps/desktop/src/workbench/chrome/PaneChrome.tsx#PaneChrome
---

# PaneChrome (Native macOS NSH)

Native macOS workbench pane card ([PaneCard.dc.html](../../../../../docs/design/PaneCard.dc.html), [DeskPaneName.dc.html](../../../../../docs/design/DeskPaneName.dc.html), Decisions 0115 / 0138 / 0156 / 0157, `DU-008`, `SIGO-1118`).

## Structure

- **Card shell**: 16px continuous-curve corners (`--radius-panel` + `corner-squircle`), zero outer border and zero drop shadow, full opacity on unfocused panes (`sigo/no-dim-unfocused-pane`). Focus relies exclusively on three-state background surfaces (`surface-pane` / `surface-pane-dim` / `surface-pane-solo`), with a `1.5px` `--status-attention-ring` stroke ONLY when unfocused and `agentState === "Needs you"`.
- **32px persistent header (`PaneChromeHeader`)**: Always rendered even on single-pane tabs (Decision 0115), separated from the body by a 1px `line-hair` bottom border. Contains `AgentMark` (brand or shell icon), title with double-click inline rename (`Input` on `Enter` commit / `Escape` cancel), priority-truncated subtitle (`agent · cwd · machine` or `<Device> just typed`), `PaneStatusBadge` (real Inbox state: red dot for `Needs you`, shared-clock 3 FPS Braille spinner for `In progress` with Reduce Motion static dot fallback, red `circle-x` for `Error` / `exited`, hollow circle for offline), conditional `Terminal | Chat` segmented toggle (`PaneViewToggle`, rendered only when `chatAvailable` is `true`), header-hover drag grip (multi-pane unzoomed; six-dot `grip-horizontal`, `fill-hover` highlight and `grab` cursor under the pointer; stays mounted and visible while its pane is the active drag source), and `...` native menu trigger.
- **Native `NSMenu` (`buildPaneMenuItems` + `popupMenu`)**: Triggered by `...` or header right-click (`onContextMenu`), floating above `sigo.pane` without changing terminal height.
- **Body & in-pane bars**: `PaneUploadBar`, `PaneObservingBar`, `PaneOtherInputBar`, persistent `sigo.pane` Metal view with floating `TerminalSearchBar` (`Cmd+F`) and `ViewportScrollPill`, same-pane `ChatPane` slot, and priority-ordered `PaneBottomBar` (offline retry / exit rerun-close / `Waiting for reply` + `Next`).
- **Shared pane background**: The title bar and Chat inherit the card surface. The Metal terminal uses the same token for its default background and renders explicit program colors over it. Focus, zoom, and appearance changes update the surface without remounting the terminal (decisions 0138 and 0162).

## Variants

- `status`: `attention` / `active` / `idle` / `exited`
- `focused`: `true` / `false` (plus `solo=true` -> `surface-pane-solo`)
- `view`: `terminal` / `chat` (`summary` and `changes` out of scope for SIGO-1101)
- `chatAvailable`: `true` / `false`
- `agent`: `claude` / `codex` / `agy` / `shell`

## States

- `status`: attention / active / idle / exited
- `focused`: true / false
- `view`: terminal / chat / summary / changes
- `chatAvailable`: true / false
- `requestMode`: options / question / terminal
- `resize`: none / on / tight (Decision 0180; tight below 260px, where only the keys fit)
- `agent`: claude / codex / agy / shell
- `drag`: none / grip / gripHover / dragSource / ghost / dropLeft / dropRight / dropTop / dropBottom / dropSwap / dropOuter

## Props mapping

| Board           | Code                                                                       | Notes                                                                                                                                      |
| --------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `status`        | `PaneChromeSliceVm.agentState` + `exited`                                  | Real Inbox state (`Needs you`, `In progress`, `Done`, `Idle`, `Error`)                                                                     |
| `focused`       | `PaneChromeSliceVm.focused`                                                | Drives `surface-pane` vs. `surface-pane-dim` and suppresses attention ring                                                                 |
| `solo`          | `PaneChromeSliceVm.solo`                                                   | Switches card surface to `surface-pane-solo` and hides drag grip                                                                           |
| `view`          | `SigoChat.viewModes()`                                                     | Toggles visibility between `sigo.pane` and `ChatPane` without unmounting                                                                   |
| `chatAvailable` | `PaneChromeSliceVm.chatAvailable`                                          | Gates `Terminal \| Chat` segmented toggle and View / Chat view menu items                                                                  |
| `requestMode`   | `ChatPane` internals (SIGO-1108)                                           | Handled inside same-pane `ChatPane`                                                                                                        |
| `title`         | `PaneChromeSliceVm.title`                                                  | Displayed in 32px header; double-click enters inline rename                                                                                |
| `meta`          | `formatPaneSubtitle(slice)`                                                | Priority-truncated `agent · cwd · machine` or `<Device> just typed`                                                                        |
| `agent`         | `PaneChromeSliceVm.programKey` / `programName` / `isAgent`                 | Routed through `AgentMark`                                                                                                                 |
| `lines`         | Native `sigo.pane` Metal surface                                           | Rendered directly by Rust `sigo-terminal-renderer`                                                                                         |
| `note`          | `PaneChromeSliceVm.viewerPresence`                                         | Viewer presence metadata                                                                                                                   |
| `ptySize`       | `PaneChromeSliceVm.cols` / `rows`                                          | Kept accessible without cluttering visual header (Decision 0115 / SIGO-529)                                                                |
| `notice`        | `PaneObservingBar` / `PaneOtherInputBar`                                   | Shown for `Observing` takeover or `<Device> just typed`                                                                                    |
| `fitCols`       | `PaneChromeSliceVm.fitLocked`                                              | Surfaced in `Observing` takeover banner                                                                                                    |
| `exit`          | `PaneBottomBar` (`exited` / `exitCode`)                                    | Renders `Rerun` and `Close pane` actions                                                                                                   |
| `offline`       | `PaneChromeProps.offline`                                                  | Renders hollow status circle and offline `Retry` bar                                                                                       |
| `summary`       | Out of scope (SIGO-1101)                                                   | Narrow summary view remains `not-started`                                                                                                  |
| `diffStat`      | Out of scope (SIGO-1101)                                                   | Inline diff summary belongs to `view=changes`                                                                                              |
| `changes`       | Out of scope (SIGO-1101)                                                   | Embedded diff view remains `not-started`                                                                                                   |
| `changesState`  | Out of scope (SIGO-1101)                                                   | Embedded diff view remains `not-started`                                                                                                   |
| `rowFocus`      | Out of scope (SIGO-1101)                                                   | Focus ring in the list of changed files                                                                                                    |
| `menu`          | `buildPaneMenuItems` + `popupMenu`                                         | Native macOS `NSMenu` via `...` button or header right-click (Decision 0156)                                                               |
| `more`          | `buildPaneMenuItems` -> `More` submenu                                     | Chat view, Resize pane, Font size in one level. Native `NSMenu`: headings are disabled rows, a reason follows its label                    |
| `resize`        | `LayoutShellSnapshot.paneResize` via `usePaneResize`                       | `Resizing`, `Cancel esc` and `Save ↵` in the title row. `sigo-native` (`appkit/resize_keys.rs`) reads the keys, so none reach the terminal |
| `terminalId`    | `formatCopyTerminalId(...)`                                                | Prefixes `<machine>/` for remote machines (`DeskPaneName`)                                                                                 |
| `renaming`      | `PaneChromeHeader` inline `Input`                                          | Triggered by double-click on title or `Rename pane` menu item                                                                              |
| `drop`          | Native `sigo.pane` `NSDraggingDestination`                                 | File drop handled in Rust AppKit view                                                                                                      |
| `transfer`      | `PaneChromeProps.transfer` -> `PaneUploadBar`                              | Shows file upload progress, retry, cancel, and dismiss actions                                                                             |
| `marks`         | Native `sigo.pane`                                                         | Command position marks rendered on terminal surface                                                                                        |
| `interrupted`   | `PaneBottomBar`                                                            | Handled via exit/offline recovery strips                                                                                                   |
| `drag`          | `PaneChromeHeader` grip + `PaneDragSourceDim` + `PaneDragHighlightOverlay` | All 11 drag-to-rearrange states (Decision 0082, `SIGO-1110`)                                                                               |
| `dragLabel`     | `PaneDragGhost` (`title`, `agentKey`, `isAgent`)                           | 28px follow-the-pointer capsule (`bg-surface-popover`, `SIGO-1110`)                                                                        |
| `onFocus`       | `SigoLayout.dispatch({ type: "focusPane" })`                               | Focuses pane and `sigo.pane` first responder                                                                                               |
| `onView`        | `SigoChat.setViewMode(...)`                                                | Switches between `terminal` and `chat` without unmounting `sigo.pane`                                                                      |
| `place`         | None yet (Decision 0168)                                                   | Space, and the computer when it is not this one, after the name                                                                            |
| `viewer`        | None yet (Decision 0168)                                                   | A phone observes: phone icon at the right of the title row                                                                                 |
| `siblings`      | None yet (Decision 0168)                                                   | Agents and terminals of the Space, first in the title menu                                                                                 |
| `tucked`        | None yet (Decision 0168)                                                   | Names of the panes hidden by `Only this one`                                                                                               |
| `canZoom`       | None yet (Decision 0168)                                                   | Shows `Only this one` in a split                                                                                                           |
| `files`         | None yet (Decision 0168)                                                   | Files button of the focused pane                                                                                                           |
| `branch`        | None yet (Decision 0168)                                                   | Branch and `+N −M` in the title menu                                                                                                       |
| `lead`          | None yet (Decision 0168)                                                   | Room for the window controls when the sidebar is hidden                                                                                    |
| `tail`          | None yet (Decision 0168)                                                   | Room for the Windows controls                                                                                                              |
| `chat`          | None yet (Decision 0169)                                                   | State of the chat inside: plan and what comes next                                                                                         |

Not in code yet ([Decision 0168](../../../../../docs/design/decisions/0168-main-window-one-tree-one-sheet.md)): the 44px title row whose name is the grip and opens the menu, one button for Terminal and Chat, `Only this one`, and no bottom bar (`Waiting for reply`, `+N more`, `Next`).

## Tokens

- `surface-pane`, `surface-pane-dim`, `surface-pane-solo`: three-state focus card backgrounds
- `surface-card`, `surface-float`: in-pane bars, search bar, and scroll pill
- `status-attention`, `status-attention-ring`, `status-active`, `status-done`, `danger`: status badges and attention ring
- `fg`, `fg-muted`, `fg-subtle`, `line-hair`, `line-focus`: header typography, dividers, and rename input focus
- `radius-panel` (16px squircle), `radius-card`, `radius-inner`, `radius-capsule`

## Accessibility

- Card root carries `role="region"` and `accessibilityLabel="Pane <title>"`.
- Title button, rename input, status badges (`role="status"`), `...` menu trigger (`accessibilityLabel="Pane menu"`), search controls, scroll pill, takeover button, and bottom bar actions all carry explicit `role` and `accessibilityLabel` attributes and support keyboard operation.

## Do not

- Do not add outer card borders or drop shadows, or lower opacity on unfocused panes.
- Do not unmount `sigo.pane` when toggling between `Terminal` and `Chat`.
- Do not render inline DOM menus that shift terminal height; always use native `popupMenu`.
- Do not subscribe `PaneChrome` to global layout snapshots when per-pane `SigoProjection.paneChrome(paneId)` is active.
