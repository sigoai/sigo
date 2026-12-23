---
board: PaneCard
component: apps/desktop/src/workbench/drag/PaneDragHighlightOverlay.tsx#PaneDragHighlightOverlay
---

# PaneDrag (Native macOS NSH)

Native macOS cross-pane and cross-TabBar drag-to-rearrange overlay, ghost capsule, source wash, and header drag grip ([PaneCard.dc.html](../../../../../docs/design/PaneCard.dc.html), Decision 0082, `DU-011`, `SIGO-1110`).

## Structure

- **Header grip (`PaneChromeHeader`)**: Horizontally centered 24x18 `rounded-(--radius-inner)` area holding the 16px `grip-horizontal` icon (six dots, `fg-muted`), painted with the pane's focus surface so it hides title text without a visible capsule. Shown while the pointer is over the header (not the pane body) or while the pane is the active drag source — keeping the drag source mounted after the pointer leaves the header — when not solo, zoomed, or offline. Under the pointer it takes `bg-fill-hover` with `fg` dots and the `grab` cursor, `bg-fill-selected` while pressed, and starts a drag like the rest of the title bar.
- **Drag initiation (`PaneChromeHeader`)**: Non-interactive header area binds NSH in-app `dragValue` (4px native movement threshold) and `dragPreview` (`PaneDragGhost`). Pressing and releasing within `< 4px` focuses the pane via `onPress`; dragging `>= 4px` starts the drag without stealing focus or control, and never invokes `windowDrag`.
- **Source wash (`PaneDragSourceDim`)**: Full-card `bg-surface-ground` overlay at 55% opacity over the dragged source pane while leaving the pane mounted in place.
- **Ghost preview (`PaneDragGhost`)**: 28px high, `max-w-[220px]` capsule using `bg-surface-popover`, `border-line-overlay`, `shadow-overlay`, 16px `AgentMark`, and single-line truncated title.
- **Single highlight layer (`PaneDragHighlightOverlay`)**: Mounted once inside `SplitTree` and morphed in place via `LayoutAnimation` (`spring` when motion is enabled, `easeOut` opacity fade under Reduce Motion). Uses `bg-accent-dim`, `1.5px` `border-accent`, `rounded-(--radius-row)` inset `6px` for pane targets, flush square edges for outer `24px` layout bands, and a centered 28x28 `arrow-left-right` icon for `dropSwap`.
- **Rust hit-testing & 8px hysteresis (`sigo-layout-machine::drag`)**: Priority order is outer `24px` layout edges -> target pane `25%` edges (degrading to `Center` swap when either split half would be `< 96px`) -> target pane center swap, with `8px` hysteresis across zone boundaries.
- **Cross-TabBar drop (`TabBar` & `TabCapsule`)**: One-shot `measure()` caches TabBar and TabCapsule rectangles at drag start. Dropping on another tab moves the pane via `movePaneToTab`; dropping on blank TabBar space detaches the pane via `detachPaneToNewTab`.
- **Cancel & conflict**: `Escape`, window blur, or a remote layout version change during drag cancels the session cleanly and surfaces a toast notice; committed drops trigger PTY presize once without unmounting `sigo.pane`.

## Variants

- `drag`: `none` / `grip` / `gripHover` / `dragSource` / `ghost` / `dropLeft` / `dropRight` / `dropTop` / `dropBottom` / `dropSwap` / `dropOuter`

## States

- `status`: attention / active / idle / exited
- `focused`: true / false
- `view`: terminal / chat / summary / changes
- `chatAvailable`: true / false
- `requestMode`: options / question / terminal
- `resize`: none / on / tight (Decision 0180; the pane cannot be dragged in this mode)
- `agent`: claude / codex / agy / shell
- `drag`: none / grip / gripHover / dragSource / ghost / dropLeft / dropRight / dropTop / dropBottom / dropSwap / dropOuter

## Props mapping

| Board           | Code                                                                       | Notes                                                                                        |
| --------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `status`        | Delegated to `PaneChrome` (`PaneChromeSliceVm.agentState`)                 | Real Inbox state (`Needs you`, `In progress`, `Done`, `Idle`, `Error`)                       |
| `focused`       | Delegated to `PaneChrome` (`PaneChromeSliceVm.focused`)                    | Unchanged by dragging (`>= 4px` drag never steals focus or control)                          |
| `solo`          | `PaneChromeHeader` (`!solo`)                                               | Single-pane tabs hide the drag grip and disable `dragValue`                                  |
| `view`          | Delegated to `PaneChrome` (`SigoChat.viewModes()`)                         | Dragging works identically across terminal and chat views without unmounting                 |
| `chatAvailable` | Delegated to `PaneChrome` (`PaneChromeSliceVm.chatAvailable`)              | `Terminal \| Chat` switch stays non-draggable                                                |
| `requestMode`   | Delegated to `ChatPane`                                                    | Handled inside same-pane `ChatPane`                                                          |
| `title`         | `PaneDragGhost` (`title`) & `PaneChromeHeader`                             | Shown in 28px follow-the-pointer ghost capsule (`max-w-[220px]`)                             |
| `meta`          | Delegated to `PaneChrome` (`formatPaneSubtitle`)                           | Header subtitle stays non-interactive and participates in header drag                        |
| `agent`         | `PaneDragGhost` (`agentKey`, `isAgent`)                                    | Routed through 16px `AgentMark` inside the ghost capsule                                     |
| `lines`         | Delegated to `sigo.pane` Metal surface                                     | Preserved with zero unmount/rebuild across drag drop                                         |
| `note`          | Delegated to `PaneChrome`                                                  | Preserved during drag                                                                        |
| `ptySize`       | `SigoLayout` (`apply_solved_presize`)                                      | Resized once after drop settles                                                              |
| `notice`        | Delegated to `PaneObservingBar` / `PaneOtherInputBar`                      | Observing devices can still rearrange panes without taking control                           |
| `fitCols`       | Delegated to `PaneObservingBar`                                            | Preserved during drag                                                                        |
| `exit`          | Delegated to `PaneBottomBar`                                               | Preserved during drag                                                                        |
| `offline`       | `PaneChromeHeader` (`!offline`)                                            | Offline computers hide the drag grip and disable `dragValue`                                 |
| `summary`       | Out of scope (SIGO-1101)                                                   | Narrow summary view remains `not-started`                                                    |
| `diffStat`      | Out of scope (SIGO-1101)                                                   | Embedded diff view remains `not-started`                                                     |
| `changes`       | Out of scope (SIGO-1101)                                                   | Embedded diff view remains `not-started`                                                     |
| `changesState`  | Out of scope (SIGO-1101)                                                   | Embedded diff view remains `not-started`                                                     |
| `rowFocus`      | Out of scope (SIGO-1101)                                                   | Focus ring in the list of changed files                                                      |
| `menu`          | Delegated to `PaneChromeHeader` (`...` button)                             | Non-draggable interactive control                                                            |
| `more`          | Delegated to `PaneChromeHeader`                                            | Non-draggable interactive control                                                            |
| `resize`        | Delegated to `PaneChromeHeader`                                            | Resize mode is not a drag state                                                              |
| `terminalId`    | `PaneDragPayload.terminalId`                                               | Carried across `movePaneToTab` and `detachPaneToNewTab`                                      |
| `renaming`      | `PaneChromeHeader` (`!renaming`)                                           | Inline rename input disables header drag initiation while active                             |
| `drop`          | Delegated to `sigo.pane` file drop                                         | OS file drop stays separate from in-app pane rearrangement                                   |
| `transfer`      | Delegated to `PaneUploadBar`                                               | Preserved during drag                                                                        |
| `marks`         | Delegated to `sigo.pane`                                                   | Preserved during drag                                                                        |
| `interrupted`   | Delegated to `PaneBottomBar`                                               | Preserved during drag                                                                        |
| `drag`          | `PaneChromeHeader` grip + `PaneDragSourceDim` + `PaneDragHighlightOverlay` | All 11 states of Decision 0082 (`none`, `grip`, `gripHover`, `dragSource`, `ghost`, `drop*`) |
| `dragLabel`     | `PaneDragGhost` (`title`, `agentKey`, `isAgent`)                           | 28px capsule with 16px `AgentMark` and `max-w-[220px]` single-line truncated text            |
| `onFocus`       | `PaneChromeHeader` (`onPress`)                                             | Deferred to release within `< 4px`; drags `>= 4px` never fire `onFocus`                      |
| `onView`        | Delegated to `PaneChrome`                                                  | Interactive view switch never starts a pane drag                                             |
| `place`         | None yet (Decision 0168)                                                   | Space, and the computer when it is not this one, after the name                              |
| `viewer`        | None yet (Decision 0168)                                                   | A phone observes: phone icon at the right of the title row                                   |
| `siblings`      | None yet (Decision 0168)                                                   | Agents and terminals of the Space, first in the title menu                                   |
| `tucked`        | None yet (Decision 0168)                                                   | Names of the panes hidden by `Only this one`                                                 |
| `canZoom`       | None yet (Decision 0168)                                                   | Shows `Only this one` in a split                                                             |
| `files`         | None yet (Decision 0168)                                                   | Files button of the focused pane                                                             |
| `branch`        | None yet (Decision 0168)                                                   | Branch and `+N −M` in the title menu                                                         |
| `lead`          | None yet (Decision 0168)                                                   | Room for the window controls when the sidebar is hidden                                      |
| `tail`          | None yet (Decision 0168)                                                   | Room for the Windows controls                                                                |
| `chat`          | None yet (Decision 0169)                                                   | State of the chat inside: plan and what comes next                                           |

Not in code yet ([Decision 0168](../../../../../docs/design/decisions/0168-main-window-one-tree-one-sheet.md)): the 44px title row whose name is the grip and opens the menu, one button for Terminal and Chat, `Only this one`, and no bottom bar (`Waiting for reply`, `+N more`, `Next`).

## Tokens

- `surface-ground` (55% source dim wash)
- `surface-popover`, `line-overlay`, `shadow-overlay` (follow-the-pointer ghost capsule)
- `surface-pane` / `surface-pane-dim` / `surface-pane-solo`, `fill-hover`, `fill-selected`, `fg-muted`, `fg`, `radius-inner` (24x18 centered six-dot grip)
- `accent-dim`, `accent`, `radius-row`, `radius-capsule` (single reusable drop highlight overlay)

## Accessibility

- Header grip exposes `role="img"` and `accessibilityLabel="Drag to move pane"`.
- Ghost capsule exposes `role="img"` and `accessibilityLabel={title}`.
- Drop highlight overlay exposes `role="region"` and zone-specific `accessibilityLabel` (`Drop to the left of this pane`, `Swap with this pane`, `Drop as a full-width row above the layout`, etc.).
- TabBar blank drop region exposes `role="region"` and `accessibilityLabel="Drop pane here to open in a new tab"`.

## Do not

- Do not unmount or recreate `PaneDragHighlightOverlay` when switching drop zones; mutate its single mounted instance in place.
- Do not use `bg-surface-float` on the ghost capsule; use `bg-surface-popover`.
- Do not steal pane focus or control when initiating a drag `>= 4px`.
- Do not allow drag initiation on single-pane tabs, zoomed panes, or offline computers.
