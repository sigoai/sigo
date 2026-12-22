---
board: MainUndoClose
component: apps/desktop/src/workbench/chrome/UndoCloseToast.tsx#UndoCloseToast
ticket: SIGO-1111
---

# UndoCloseToast

Bottom-centered floating toast for single-step Reopen Closed (`MainUndoClose.dc.html`, `DP-060..062`, `DU-012`).

## Structure

- Bottom-centered floating container (`absolute inset-x-0 bottom-4 items-center`, `pointerEvents: "box-none"`).
- Toast card styled with `src/ui` toast tokens (`bg-surface-popover`, `border-line`, `rounded-(--radius-card) corner-squircle`), message + optional detail, `Undo` button with `Shift+Cmd+T` shortcut capsule, and `Dismiss notification` icon button.

## Variants

- Actionable close offer (`offer`, `several`), post-reopen status (`fallback`, `partial`), and failure alert (`failed`).

## States

- `undo`: offer / several / fallback / partial / failed

## Timing

- Hides itself after 5 seconds for `offer` / `several` and 8 seconds for `fallback` / `partial` / `failed` (decision 0153), by dispatching `dismissUndoToast` with the notice's `seq` so an older timer never hides a newer notice.
- The timer restarts when `seq` changes, stops while the pointer is on the notice, and starts again when it leaves.

## Props mapping

| Board prop | Component prop                                            | Notes                                               |
| ---------- | --------------------------------------------------------- | --------------------------------------------------- |
| `undo`     | `layout().undoToast.variant`, `text`, `detail`, `canUndo` | Drives copy, alert tone, and Undo button visibility |
| -          | `layout().undoToast.seq`                                  | Notice identity that keys the auto-dismiss timer    |

## Tokens

- `surface-popover`, `fill-selected`, `fill-regular`, `fill-hover`, `fg`, `fg-on-popover`, `fg-muted`, `danger`, `line`, `radius-card`, `radius-capsule`, `text-body-sm`, `text-label`, `text-caption`.

## Accessibility

- Uses `role="alert"` for `failed` and `role="status"` for non-error states, with explicit `accessibilityLabel` on the toast, `Undo close` button, and `Dismiss notification` button.

## Do not

- Do not render inline in the pane layout or use `bg-surface-float`.
