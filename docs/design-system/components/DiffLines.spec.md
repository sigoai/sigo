---
board: DiffLines
component: apps/desktop/src/files/FileDiff.tsx#FileDiff
---

# DiffLines

The lines of a file and what changed in them, the same in the Changes sheet, a peek and a file pane ([DiffLines.dc.html](../../design/DiffLines.dc.html), [decision 0187](../../design/decisions/0187-changes-open-as-one-sheet.md)). The desktop app draws changes with `FileDiff`, over the NSH `DiffView`, and a whole file with `FileCode`. The 3px bar is not drawn yet: `DiffView` draws a bar or a sign, not both, and the sign stays.

## Structure

- Rows of 22px: a line number, a sign and the text in the colors of the code.
- A changed row has a light tint and a 3px bar at its left. The words that changed have the strong tint.
- Between two changes, the number of unchanged lines. Before the next file, its name, counts and folder.

## Variants

None. The caller gives the lines; there is no other size or layout.

## States

The board has no state axis besides `theme`.

## Props mapping

| Board    | Code    | Notes                                                             |
| -------- | ------- | ----------------------------------------------------------------- |
| `lines`  | `patch` | The lines, the gaps between changes, and the heads of later files |
| `marked` | None    | Numbers of the lines that are marked                              |
| `tone`   | None    | The fill of the marked lines                                      |
| `quiet`  | None    | A deleted file: all text in one gray                              |

## Tokens

- `status-done`, `danger`: the tints of added and removed lines
- `fg-diff-added`, `fg-diff-removed`: the bar, the number and the sign
- `fg-subtle`: numbers of unchanged lines, and the count between two changes
- `fill-selected`: marked lines

## Accessibility

- Added and removed lines keep their `+` and `−`, so nothing rests on color alone.

## Do not

- Do not show a hunk header such as `@@ -18,5 +19,10 @@`.
- Do not give a whole changed row the strong tint.
