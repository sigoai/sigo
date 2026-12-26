---
board: PaneCard
component: apps/desktop/src/workbench/drag/PaneDragHighlightOverlay.tsx#PaneDragHighlightOverlay
---

# PaneDrag (Native macOS NSH)

Moving a pane by its name: what follows the pointer, the wash over the source and the highlight of the target ([PaneCard.dc.html](../../../../../docs/design/PaneCard.dc.html), [MainCards.dc.html](../../../../../docs/design/MainCards.dc.html), decisions 0082 and [0168](../../../../../docs/design/decisions/0168-main-window-one-tree-one-sheet.md), `DU-011`).

## Structure

- **Handle (`PaneTitleRow`)**: the icon and name in the title row. There is no grip icon. A press that moves less than 4px focuses the pane or opens its menu; from 4px it moves the pane without taking focus or control. The empty part of the row moves the window.
- **Source wash (`PaneDragSourceDim`)**: `surface-ground` at 55% over the source card, which stays in place.
- **What follows the pointer (`PaneDragGhost`)**: 28px high and at most 220px wide, on `surface-popover` with `line-overlay` and `radius-row`: the icon and the name.
- **Highlight (`PaneDragHighlightOverlay`)**: one view inside `SplitTree` that moves between targets (`LayoutAnimation` spring, a fade under Reduce Motion). `accent-dim` with a 1.5px `accent` border, 6px inside the target with `radius-row`, square on the outer 24px bands, and an `arrow-left-right` icon for a swap.
- **Targets (`sigo-layout-machine::drag`)**: the outer 24px bands first, then the 25% edges of a pane (a swap when a half would be under 96px), then its center, with 8px of hysteresis.
- **Cancel**: `Escape`, window blur or a layout change from another device ends the drag with a notice. A drop resizes each PTY once and unmounts no `sigo.pane`.

## Variants

- `drag`: `none` / `grip` / `gripHover` / `dragSource` / `ghost` / `dropLeft` / `dropRight` / `dropTop` / `dropBottom` / `dropSwap` / `dropOuter`

## States

- `status`: attention / active / idle / exited
- `focused`: true / false
- `view`: terminal / chat / summary / changes
- `chatAvailable`: true / false
- `requestMode`: options / question / terminal
- `resize`: none / on / tight (Decision 0183; the pane cannot be dragged in this mode)
- `agent`: claude / codex / agy / shell
- `drag`: none / grip / gripHover / dragSource / ghost / dropLeft / dropRight / dropTop / dropBottom / dropSwap / dropOuter

## Props mapping

| Board           | Code                                                                | Notes                                                                           |
| --------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `status`        | Delegated to `PaneChrome` (`PaneChromeSliceVm.agentState`)          | Real Inbox state (`Needs you`, `In progress`, `Done`, `Idle`, `Error`)          |
| `focused`       | Delegated to `PaneChrome` (`PaneChromeSliceVm.focused`)             | Unchanged by dragging (`>= 4px` drag never steals focus or control)             |
| `solo`          | `PaneTitleRowProps.dragPayload`                                     | A lone pane has no payload, so it cannot move                                   |
| `view`          | Delegated to `PaneChrome` (`SigoChat.viewModes()`)                  | Dragging works identically across terminal and chat views without unmounting    |
| `chatAvailable` | Delegated to `PaneTitleRow`                                         | The button for Terminal and Chat does not start a drag                          |
| `requestMode`   | Delegated to `ChatPane`                                             | Handled inside same-pane `ChatPane`                                             |
| `title`         | `PaneDragGhost` (`title`)                                           | Name that follows the pointer                                                   |
| `meta`          | None                                                                | `place` says it                                                                 |
| `agent`         | `PaneDragGhost` (`agentKey`, `isAgent`)                             | `AgentMark` before the name                                                     |
| `lines`         | Delegated to `sigo.pane` Metal surface                              | Preserved with zero unmount/rebuild across drag drop                            |
| `note`          | Delegated to `PaneChrome`                                           | Preserved during drag                                                           |
| `ptySize`       | `SigoLayout` (`apply_solved_presize`)                               | Resized once after drop settles                                                 |
| `notice`        | Delegated to `PaneObservingBar` / `PaneOtherInputBar`               | Observing devices can still rearrange panes without taking control              |
| `fitCols`       | Delegated to `PaneObservingBar`                                     | Preserved during drag                                                           |
| `exit`          | Delegated to `PaneBottomBar`                                        | Preserved during drag                                                           |
| `offline`       | `PaneTitleRowProps.dragPayload`                                     | A pane of an offline computer has no payload                                    |
| `summary`       | Out of scope (SIGO-1101)                                            | Narrow summary view remains `not-started`                                       |
| `diffStat`      | Out of scope (SIGO-1101)                                            | Embedded diff view remains `not-started`                                        |
| `changes`       | Out of scope (SIGO-1101)                                            | Embedded diff view remains `not-started`                                        |
| `changesState`  | Out of scope (SIGO-1101)                                            | Embedded diff view remains `not-started`                                        |
| `menu`          | Delegated to `PaneTitleRow`                                         | Opens on a press that does not move                                             |
| `more`          | Delegated to `PaneTitleRow`                                         | Non-draggable interactive control                                               |
| `resize`        | Delegated to `PaneTitleRow`                                         | Resize mode is not a drag state                                                 |
| `terminalId`    | `PaneDragPayload.terminalId`                                        | Identity of the moved terminal                                                  |
| `renaming`      | `PaneTitleRowProps.renaming`                                        | The rename field does not start a drag                                          |
| `drop`          | Delegated to `sigo.pane` file drop                                  | OS file drop stays separate from in-app pane rearrangement                      |
| `transfer`      | Delegated to `PaneUploadBar`                                        | Preserved during drag                                                           |
| `marks`         | Delegated to `sigo.pane`                                            | Preserved during drag                                                           |
| `interrupted`   | Delegated to `PaneBottomBar`                                        | Preserved during drag                                                           |
| `drag`          | `PaneDragSourceDim`, `PaneDragGhost` and `PaneDragHighlightOverlay` | `grip` and `gripHover` are the name itself, with `fill-hover` under the pointer |
| `dragLabel`     | `PaneDragGhost`                                                     | Icon and name                                                                   |
| `onFocus`       | `PaneTitleRow` (`onPress`)                                          | Only when the pointer moved less than 4px                                       |
| `onView`        | Delegated to `PaneChrome`                                           | Interactive view switch never starts a pane drag                                |
| `place`         | Delegated to `PaneTitleRow`                                         | Not part of what follows the pointer                                            |
| `viewer`        | Delegated to `PaneTitleRow`                                         | Not affected by a drag                                                          |
| `siblings`      | Delegated to `PaneTitleRow`                                         | Not affected by a drag                                                          |
| `tucked`        | Delegated to `PaneTitleRow`                                         | While panes are tucked, the one in front cannot move                            |
| `canZoom`       | Delegated to `PaneTitleRow`                                         | Not affected by a drag                                                          |
| `files`         | Delegated to `PaneTitleRow`                                         | Not affected by a drag                                                          |
| `branch`        | Delegated to `PaneTitleRow`                                         | Not affected by a drag                                                          |
| `lead`          | Delegated to `PaneTitleRow`                                         | Not affected by a drag                                                          |
| `tail`          | None                                                                | Windows only                                                                    |
| `chat`          | Delegated to `ChatPane`                                             | Not affected by a drag                                                          |
| `lend`          | Delegated to `PaneChrome`                                           | Not affected by a drag; pending (decision 0209)                                 |
| `rowFocus`      | None                                                                | Focus outline in the list of changed files                                      |

## Tokens

- `surface-ground`: wash over the source
- `surface-popover`, `line-overlay`, `radius-row`: what follows the pointer
- `accent-dim`, `accent`: highlight of the target
- `fill-hover`: the name under the pointer

## Accessibility

- What follows the pointer is an image named after the pane.
- The highlight is a region that names the target (`Drop to the left of this pane`, `Swap with this pane`).

## Do not

- Do not remount `PaneDragHighlightOverlay` between targets.
- Do not take focus or control when a drag starts.
- Do not let a lone, tucked or offline pane move.
