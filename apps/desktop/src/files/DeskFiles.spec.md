---
board: DeskFiles
component: apps/desktop/src/files/FilesRail.tsx#FilesRail
---

# DeskFiles (`FilesRail`, Native macOS NSH)

Native macOS `Files` right sidebar ([DeskFiles.dc.html](../../../../docs/design/DeskFiles.dc.html), Decisions 0058 / 0081 / 0133 / 0134 / 0156 / 0159, `DU-013`, `SIGO-1112`).

## Structure

- Full-height flat rail on `bg-surface-ground` mirroring the left sidebar (Decision 0058).
- Left-edge drag resize handle (`files-rail-resize-handle`, clamped to `280px..480px`, default `340px`).
- Header `role="tablist"` (`Files` | `Changes` with changed-file count badge).
- Root bar showing `rootName`, `rootDetail` (branch / computer), inline filter toggle (`/`), and `Keep this folder` pin toggle.
- Virtualized `List` for lazy-loaded `FilesService/ListDir` tree rows and flat `Changes` list (`+N` / `-M` counts, live agent dot via `StatusBadgeDot`, Git marks `A`/`M`/`D`).
- Error notice (`role="alert"`) with the failure, the next step, and `Try again`, which opens the same folder again.
- Row context menu uses native macOS `NSMenu` (`popupMenu`).

## Variants

- `files`: `ready` / `changed` / `filter` / `loading` / `drag` / `menu` / `offline` / `error`
- `titlebar`: `mac` (Windows out of scope for SIGO-1101)
- `mode`: `inline` (>= 1080px with >= 480px stage) / `overlay` (narrow window with scrim + `Escape` close)

## States

- `files`: ready / changed / clean / filter / loading / drag / menu / offline / error
- `titlebar`: mac / windows
- `width`: wide / narrow (narrow = a 720px window: the rail lies over the pane, below its title row)

## Props mapping

| Board       | Code                                                                          | Notes                                                                                                 |
| ----------- | ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `files`     | `FilesRailSliceVm` (`activeTab`, `loading`, `filterOpen`, `offline`, `error`) | Maps `ready`, `changed`, `filter`, `loading`, `drag`, `menu`, `offline`, `error`                      |
| `titlebar`  | macOS fused 44px `DeskTitleBar`                                               | `mac` implemented; `windows` out of scope for SIGO-1101                                               |
| `width`     | `resolveNarrowWindowLayout`                                                   | Overlay below `1080px`; the board starts it below the title row and veils the pane instead of a scrim |
| `rail`      | `DesktopShell` `rightRailOpen` / `DeskRightRailHost`                          | Controls inline vs. narrow overlay rail visibility                                                    |
| `selected`  | `FilesRailSliceVm.selectedPath`                                               | Highlights selected tree or change row                                                                |
| `focus`     | `PaneChromeSliceVm.focused`                                                   | Underlying workbench focus managed by `SplitTree`                                                     |
| `panes`     | `LayoutShellSnapshot.stagePanes`                                              | Underlying flat pane stage (never unmounts when rail toggles)                                         |
| `grid`      | `LayoutShellSnapshot.stageDividers`                                           | Rust-solved flat pane stage geometry                                                                  |
| `paneProps` | `PaneChromeProps`                                                             | Passed through `SplitTree`                                                                            |

## Tokens

- `surface-ground`, `surface-popover`, `fill-selected`, `fill-regular`, `fill-faint`: flat right rail and row fills
- `fg`, `fg-muted`, `fg-subtle`, `fg-diff-added`, `fg-diff-removed`, `accent`: typography and Git marks
- `line-hair`, `line-well-focus`, `radius-row`, `radius-capsule`, `status-active`: borders, radii, and live agent dot

## Accessibility

- Every tab, row, filter input, pin toggle, close button, and resize handle declares explicit `role` and `accessibilityLabel`.
- Full keyboard traversal: `Cmd+Shift+E` toggles the rail, `ArrowUp`/`ArrowDown` moves selection, `Enter`/`Space` toggles folders or opens `FilePeek`, `/` opens filter, `Escape` closes filter or narrow overlay.

## Do not

- Do not open `Watch` or `WatchChanges` streams while the right rail is closed.
- Do not render `FilesService` data through the Web surface carrier (native client only).
- Do not use `bg-surface-float` or raw `bg-status-active` directly; use `StatusBadgeDot`.
