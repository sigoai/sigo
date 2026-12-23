---
board: DeskWorktrees
component: apps/desktop/src/workbench/worktree/WorktreePickerOverlay.tsx#WorktreePickerOverlay
ticket: SIGO-1111
---

# WorktreePickerOverlay

Centered 525px native NSH modal `Dialog` for opening existing Git worktree checkouts or creating a new branch worktree (`DP-078`, `DU-012`).

## Structure

- Centered `Dialog` (`w-[525px]`, `p-[19px]`, `bg-surface-card`, `border-line-hair`, `rounded-(--radius-panel)`, `bg-fill-scrim`).
- Header with title (`Open worktree` / `New worktree`), source checkout path, mode toggle pill, and circular `Close` button.
- 40px capsule input (`Filter worktrees` or `Branch name`), optional `role="alert"` error banner, `role="listbox"` checkout list (in `open` mode), `role="status"` hint with computed `.worktrees/<branch>` preview (in `new` mode), and footer with keyboard hints, `Cancel`, and primary confirm button.

## Variants

- `open`: live-filtered checkout list with `Main checkout` and `Space open` badges.
- `new`: branch creation backed by `EnterWorktreeChoice::Branch` (`SIGO-1102`).

## States

- `mode`: new / blank / taken / creating / open / noMatch / none

Also surfaces inline `role="alert"` errors when checkout or branch creation fails.

## Props mapping

| Board prop | Component prop                 | Notes               |
| ---------- | ------------------------------ | ------------------- |
| `mode`     | `layout().worktreePicker.mode` | `"open"` or `"new"` |

## Tokens

- `surface-card`, `fill-scrim`, `fill-regular`, `fill-hover`, `fill-primary`, `fg`, `fg-muted`, `fg-subtle`, `fg-on-primary`, `line`, `line-hair`, `line-focus`, `line-well-focus`, `danger`, `radius-panel`, `radius-capsule`, `radius-row`, `radius-inner`, `text-title-lg`, `text-body-lg`, `text-body`, `text-body-sm`, `text-label`, `text-caption`.

## Accessibility

- `Dialog` sets `accessibilityLabel` (`Open worktree` / `New worktree`), `closeOnEscape`, and `closeOnBackdropPress`.
- Checkout list uses `role="listbox"` and `role="option"` with `ArrowUp`/`ArrowDown` and `Enter` keyboard support.

## Do not

- Do not render inline in the workbench flow or alter underlying terminal PTY sizes.
