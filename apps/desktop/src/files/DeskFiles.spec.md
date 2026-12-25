---
board: DeskFiles
component: apps/desktop/src/files/FilesRail.tsx#FilesRail
---

# DeskFiles (`FilesRail`, Native macOS NSH)

Files of the Space in front, as a card at the right of the panes ([DeskFiles.dc.html](../../../../docs/design/DeskFiles.dc.html), decisions 0081, 0133, 0134, 0156, 0159 and [0168](../../../../docs/design/decisions/0168-main-window-one-tree-one-sheet.md), `DU-013`).

## Structure

- A 264px card on `surface-pane` with `radius-card`, 8px from the panes and the window edges. `DeskRightRailHost` draws the card. It has no resize handle.
- Above the card, at the end of the tabs: `Files` and `Changes` with the number of changed files (`FilesViewButtons`, `aria-pressed`). A press on the open one closes the card.
- Header, 44px: the folder, its branch or computer, in `Changes` the sum of the changed lines ([ChangeCounts](./ChangeCounts.spec.md)), compared with the last commit, then the filter (`/`) and `Keep this folder`.
- `Files`: a virtual list of the lazy `FilesService/ListDir` tree.
- `Changes`: one 44px row for each file with its name, its folder (`Folder root` when it has none) and its counts. A long name is cut in the middle and its folder at the start, so the counts keep their column and are never cut; the tooltip has the whole path ([decision 0195](../../../../docs/design/decisions/0195-files-and-agents-read-at-a-glance.md)). An added name is green; a removed one is red with a line through it. A dot after the name says that an agent works on the file. Without rows it says `No working-tree changes` or `Not a Git repository`, and it shows skeleton rows until the computer has answered.
- Filter: asks Host for up to 2,000 files and shows how many match, with `Showing the first 2,000` when there are more. Without a query there is no number.
- Error notice (`role="alert"`) with the failure, the next step, and `Try again`, which opens the same folder again.
- The row menu is a native macOS menu (`popupMenu`): open, then copy, each row with its icon (M11). The lists reach the edge of the card, where their [scroll bar](../ui/Scrollbar.spec.md) is.

## Variants

- `files`: `ready` / `changed` / `long` / `clean` / `nogit` / `filter` / `truncated` / `loading` / `drag` / `menu` / `offline` / `refused` / `error`
- `titlebar`: `mac` (Windows out of scope for SIGO-1101)
- `mode`: `inline` (>= 1080px with >= 480px stage) / `overlay` (narrow window with scrim + `Escape` close)

## States

- `files`: ready / changed / long / clean / nogit / filter / truncated / loading / drag / menu / offline / refused / error
- `titlebar`: mac / windows
- `width`: wide / narrow

## Props mapping

| Board       | Code                                                                                                                | Notes                                                                                                                                                                                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `files`     | `FilesRailSliceVm` (`activeTab`, `loading`, `filterOpen`, `filterTotalMatches`, `changesState`, `offline`, `error`) | `clean` and `nogit` are `changesState` `ready` without rows and `notGit`; `truncated` is `filterTruncated`; `offlineTitle` and `offlineDetail` word the offline notice, and `refused` is a file, or a folder that was never listed, chosen while offline |
| `titlebar`  | None: the card starts at the top of the window                                                                      | `mac` implemented; `windows` out of scope for SIGO-1101                                                                                                                                                                                                  |
| `width`     | `resolveNarrowWindowLayout`                                                                                         | Over the panes under 1080px; the board starts it below the title row                                                                                                                                                                                     |
| `rail`      | `DesktopShell` `rightRailOpen` / `DeskRightRailHost`                                                                | Beside the panes, or over them in a narrow window                                                                                                                                                                                                        |
| `selected`  | `FilesRailSliceVm.selectedPath`                                                                                     | Highlights selected tree or change row                                                                                                                                                                                                                   |
| `focus`     | `PaneChromeSliceVm.focused`                                                                                         | Underlying workbench focus managed by `SplitTree`                                                                                                                                                                                                        |
| `panes`     | `LayoutShellSnapshot.stagePanes`                                                                                    | Underlying flat pane stage (never unmounts when rail toggles)                                                                                                                                                                                            |
| `grid`      | `LayoutShellSnapshot.stageDividers`                                                                                 | Rust-solved flat pane stage geometry                                                                                                                                                                                                                     |
| `paneProps` | `PaneChromeProps`                                                                                                   | Passed through `SplitTree`                                                                                                                                                                                                                               |

## Tokens

- `surface-popover`, `fill-selected`, `fill-regular`, `fill-faint`: drop surface and row fills
- `fg`, `fg-muted`, `fg-subtle`, `fg-diff-added`, `fg-diff-removed`, `accent`: typography and Git marks
- `line-hair`, `line-well-focus`, `radius-row`, `radius-capsule`, `status-active`: borders, radii, and live agent dot

## Accessibility

- Every row, field and button has a role and a name.
- `Cmd+Shift+E` opens and closes the card. The list is one Tab stop and hears its keys only while it has the keyboard itself, so a button, a field or a menu keeps its own.
- List keys: `ArrowUp`/`ArrowDown`/`Home`/`End` move the selection; `ArrowRight` opens a folder or goes to its first child; `ArrowLeft` closes it or goes to its parent; letters go to the next name that starts with them; `Enter` opens the file as a pane; `Space` opens or closes `FilePeek`; both toggle a folder; `Option+Command+C` copies the path; `Shift+F10` opens the row menu; `/` opens the filter; `Escape` closes the filter or the narrow overlay.
- `FilePeek` takes the keyboard while it is open and gives it back to the list, or to the focused terminal, when it closes. There the same keys move through the list and the peek follows; `Space` and `Escape` close it.

## Do not

- Do not open `Watch` or `WatchChanges` streams while the card is closed.
- Do not render `FilesService` data through the Web surface carrier (native client only).
- Do not use `bg-surface-float` or raw `bg-status-active` directly; use `StatusBadgeDot`.
