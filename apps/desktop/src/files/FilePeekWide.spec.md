---
board: FilePeekWide
component: apps/desktop/src/files/FilePeekOverlay.tsx#FilePeekOverlay
---

# FilePeekWide (`FilePeekOverlay` wide layout, Native macOS NSH)

Native macOS wide-window `FilePeek` layout ([FilePeekWide.dc.html](../../../../docs/design/FilePeekWide.dc.html), Decisions 0081 and 0187, `DU-013`, `SIGO-1112`).

## Structure

- `FilePeekOverlay` as in a smaller window: 832px wide in the middle of the panes, with one column of lines.

## Variants

- `peek`: `diff` / `selection`

## States

- `peek`: diff / selection

## Props mapping

| Board  | Code                                                              | Notes                                                         |
| ------ | ----------------------------------------------------------------- | ------------------------------------------------------------- |
| `peek` | `FilePeekSliceVm` (`viewMode === "diff"`, `initialSelectedRange`) | Covers `diff` (`FileDiff`) and `selection` (floating toolbar) |

## Tokens

- `surface-popover`, `fill-segment`, `fill-segment-on`, `fill-selected`, `fill-regular`, `fill-primary`: floating peek sheet and segmented controls
- `fg`, `fg-muted`, `fg-subtle`, `fg-on-primary`, `fg-diff-added`, `fg-diff-removed`: diff and selection toolbar
- `line-hair`, `line-overlay`, `radius-panel`, `radius-capsule`: borders and radii

## Accessibility

- Same `role="dialog"`, `role="tablist"`, `role="toolbar"`, and `Escape` / `Cmd+Enter` keyboard contract as `FilePeek`.

## Do not

- Do not resize or unmount underlying terminal panes when `FilePeek` opens.
