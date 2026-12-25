---
board: DeskChanges
component: apps/desktop/src/files/ChangesSheet.tsx#ChangesBody
---

# DeskChanges (`FilePeekOverlay` with `changesSheet`, Native macOS NSH)

Every changed file of the rail's folder, one under the other ([DeskChanges.dc.html](../../../../docs/design/DeskChanges.dc.html), [decision 0187](../../../../docs/design/decisions/0187-changes-open-as-one-sheet.md)).

## Structure

- `FilePeekOverlay` with the same file, keys, menu and actions as a peek. `watchChangesSheet` says whether the open file was chosen in the `Changes` list; choosing another tab later changes nothing.
- 56px from the top, 44px from the bottom, 100px from the sides and at most 1240px wide. `DesktopShell` blurs the whole window behind it, and `file-peek-scrim` dims it. With Reduce transparency it is only dimmed.
- `ChangesList`: 272px, the total and the rows of the rail (`FilesChangeRow`). The sheet opens with the row of its file in the middle. After that a row that shows stays where it is, and one that does not is scrolled only into view (`revealRow`, as in the rail). A press on a row leaves the keyboard with the sheet.
- `FilePeekHeader` names the file at the top of the view.
- `ChangesBody`: one virtual list for all files. `splitPatch` cuts the diff of a file into pieces of about 14 rows, and each piece is an item of the list (`DiffPiece`); the first one has the head of the file. A `DiffView` as tall as its lines makes them all, so whole files as items made scrolling and changing files slow. A file is read (`SigoFiles.readChange`) once it comes near the view, and again when its status or counts change. The file at the top follows its file on disk through the peek.
- `linePicks` keeps the lines picked on the line numbers by their numbers in the file, as a drag or a Shift-press can go on in another piece.
- When a scroll rests, the file at the top becomes the open file, also in the rail.
- `File` puts `FileBody` with the whole file in place of the changes.

## Variants

- `width`: `wide` / `narrow` (under 1080px: no list, two arrows and `1 of 5` in the header, `Open as pane` in More, 16px from the sides)

## States

- `changes`: ready / file / selection / live / deleted / noPreview / many / loading / failed / offline / clean
- `width`: wide / narrow

## Props mapping

| Board     | Code                                                      | Notes                                                                                     |
| --------- | --------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `changes` | `FilesRailSliceVm` (`changes`, `changesState`, `offline`) | `failed` is said in the place of each file that could not be read, not of the whole sheet |
| `width`   | `FilePeekOverlayProps.windowWidth`                        | A change of over 2,000 lines waits behind `Show it` (`many`)                              |

## Tokens

- `surface-popover`, `fill-scrim`, `fill-selected`, `fill-segment`, `fill-regular`, `line-hair`, `line-overlay`, `radius-panel`: the sheet, its list and header
- `fg`, `fg-muted`, `fg-subtle`, `fg-diff-added`, `fg-diff-removed`: names, folders and counts

## Accessibility

- `role="dialog"` named `Changes`; the list is a `listbox`, and its rows say the name, the folder and the counts.
- The keys are those of `FilePeek`: Up and Down go to the file before and after.

## Do not

- Do not add staging, discarding or committing: the sheet only shows.
- Do not keep the state of a file in its row: the list reuses rows. It is kept by path in `changeReader`.
- Do not put a whole file into one item of the list, or a `DiffView` that scrolls on its own: that one takes the wheel.
