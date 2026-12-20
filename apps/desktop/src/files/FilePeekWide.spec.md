---
board: FilePeekWide
component: apps/desktop/src/files/FilePeekOverlay.tsx#FilePeekOverlay
---

# FilePeekWide (`FilePeekOverlay` wide layout, Native macOS NSH)

Native macOS wide-window `FilePeek` layout ([FilePeekWide.dc.html](../../../../docs/design/FilePeekWide.dc.html), Decision 0081, `DU-013`, `SIGO-1112`).

## Structure

- Reuses `FilePeekOverlay` at `1160px` width (`maxWidth: 92%`) when `windowWidth >= 1600` or `wide={true}`.
- Switches NSH `DiffView` from `unified` to `split` side-by-side layout while keeping `+N -M` header counts, selection toolbar, and read-only footer.

## Variants

- `peek`: `diff` / `selection`

## States

- `peek`: diff / selection

## Props mapping

| Board  | Code                                                                               | Notes                                                               |
| ------ | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `peek` | `FilePeekSliceVm` (`viewMode === "diff"`, `initialSelectedRange`) with `wide=true` | Covers `diff` (split `DiffView`) and `selection` (floating toolbar) |

## Tokens

- `surface-popover`, `fill-segment`, `fill-segment-on`, `fill-selected`, `fill-regular`, `fill-primary`: wide floating peek sheet and segmented controls
- `fg`, `fg-muted`, `fg-subtle`, `fg-on-primary`, `fg-diff-added`, `fg-diff-removed`: split diff and selection toolbar
- `line-hair`, `line-overlay`, `radius-panel`, `radius-capsule`: borders and radii

## Accessibility

- Same `role="dialog"`, `role="tablist"`, `role="toolbar"`, and `Escape` / `Cmd+Enter` keyboard contract as `FilePeek`.

## Do not

- Do not resize or unmount underlying terminal panes when expanding to wide `FilePeek`.
