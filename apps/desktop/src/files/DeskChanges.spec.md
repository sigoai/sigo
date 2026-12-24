---
board: DeskChanges
component: apps/desktop/src/files/ChangesSheet.tsx#ChangesBody
---

# DeskChanges (`FilePeekOverlay` with `changesSheet`, Native macOS NSH)

Every changed file of the rail's folder, one under the other ([DeskChanges.dc.html](../../../../docs/design/DeskChanges.dc.html), [decision 0187](../../../../docs/design/decisions/0187-changes-open-as-one-sheet.md)).

## Structure

- `FilePeekOverlay` with the same file, keys, menu and actions as a peek. `watchChangesSheet` says whether the open file was chosen in the `Changes` list; choosing another tab later changes nothing.
- 56px from the top, 44px from the bottom, 100px from the sides and at most 1240px wide. `DesktopShell` blurs the whole window behind it, and `file-peek-scrim` dims it. With Reduce transparency it is only dimmed.
- `ChangesList`: 272px, the total and the rows of the rail (`FilesChangeRow`).
- `FilePeekHeader` names the file at the top of the view.
- `ChangesBody`: a virtual list with a head and a `FileDiff` for each file. A file is read (`SigoFiles.readChange`) once it comes near the view, and again when its status or counts change. The file at the top follows its file on disk through the peek.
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
