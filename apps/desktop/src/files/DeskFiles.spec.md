---
board: DeskFiles
component: apps/desktop/src/files/FilesRail.tsx#FilesRail
---

# DeskFiles (`FilesRail`, Native macOS NSH)

Files of the Space in front, as a card at the right of the panes ([DeskFiles.dc.html](../../../../docs/design/DeskFiles.dc.html), decisions 0081, 0133, 0134, 0156, 0159 and [0168](../../../../docs/design/decisions/0168-main-window-one-tree-one-sheet.md), `DU-013`).

## Structure

- A 264px card on `surface-pane` with `radius-card`, 8px from the panes and the window edges. `DeskRightRailHost` draws the card. It has no resize handle.
- Header (`role="tablist"`): `Files` and `Changes` with the number of changed files. The selected word is `fg` and semibold, without a fill.
- Root bar: the folder, its branch or computer, the filter (`/`) and `Keep this folder`.
- `Files`: a virtual list of the lazy `FilesService/ListDir` tree.
- `Changes`: the total against `HEAD`, then one 44px row for each file with its name, its folder (`Folder root` when it has none) and `+N −M`. An added name is green; a removed one is red with a line through it. A dot after the name says that an agent works on the file.
- Error notice (`role="alert"`) with the failure, the next step, and `Try again`, which opens the same folder again.
- The row menu is a native macOS menu (`popupMenu`).

## Variants

- `files`: `ready` / `changed` / `filter` / `loading` / `drag` / `menu` / `offline` / `error`
- `titlebar`: `mac` (Windows out of scope for SIGO-1101)
- `mode`: `inline` (>= 1080px with >= 480px stage) / `overlay` (narrow window with scrim + `Escape` close)

## States

- `files`: ready / changed / clean / filter / loading / drag / menu / offline / error
- `titlebar`: mac / windows
- `width`: wide / narrow

## Props mapping

| Board       | Code                                                                          | Notes                                                                            |
| ----------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `files`     | `FilesRailSliceVm` (`activeTab`, `loading`, `filterOpen`, `offline`, `error`) | Maps `ready`, `changed`, `filter`, `loading`, `drag`, `menu`, `offline`, `error` |
| `titlebar`  | None: the card starts at the top of the window                                | `mac` implemented; `windows` out of scope for SIGO-1101                          |
| `width`     | `resolveNarrowWindowLayout`                                                   | Over the panes under 1080px; the board starts it below the title row             |
| `rail`      | `DesktopShell` `rightRailOpen` / `DeskRightRailHost`                          | Beside the panes, or over them in a narrow window                                |
| `selected`  | `FilesRailSliceVm.selectedPath`                                               | Highlights selected tree or change row                                           |
| `focus`     | `PaneChromeSliceVm.focused`                                                   | Underlying workbench focus managed by `SplitTree`                                |
| `panes`     | `LayoutShellSnapshot.stagePanes`                                              | Underlying flat pane stage (never unmounts when rail toggles)                    |
| `grid`      | `LayoutShellSnapshot.stageDividers`                                           | Rust-solved flat pane stage geometry                                             |
| `paneProps` | `PaneChromeProps`                                                             | Passed through `SplitTree`                                                       |

## Tokens

- `surface-popover`, `fill-selected`, `fill-regular`, `fill-faint`: drop surface and row fills
- `fg`, `fg-muted`, `fg-subtle`, `fg-diff-added`, `fg-diff-removed`, `accent`: typography and Git marks
- `line-hair`, `line-well-focus`, `radius-row`, `radius-capsule`, `status-active`: borders, radii, and live agent dot

## Accessibility

- Every row, field and button has a role and a name.
- Full keyboard traversal: `Cmd+Shift+E` opens and closes the card, `ArrowUp`/`ArrowDown` moves selection, `Enter`/`Space` toggles folders or opens `FilePeek`, `/` opens filter, `Escape` closes filter or narrow overlay.

## Do not

- Do not open `Watch` or `WatchChanges` streams while the card is closed.
- Do not render `FilesService` data through the Web surface carrier (native client only).
- Do not use `bg-surface-float` or raw `bg-status-active` directly; use `StatusBadgeDot`.
