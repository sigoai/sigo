---
board: DeskWorktrees
component: apps/desktop/src/workbench/worktree/WorktreePickerOverlay.tsx#WorktreePickerOverlay
ticket: SIGO-1111
---

# WorktreePickerOverlay

Makes a worktree of the Space in front, or opens one that is there ([DeskWorktrees.dc.html](../../../../../docs/design/DeskWorktrees.dc.html), decision [0178](../../../../../docs/design/decisions/0178-one-dialog-and-plain-words.md), `DP-078`, `DU-012`).

## Structure

- **New worktree (`NewWorktree`)**: `Dialog` of 480px with `DialogBody`: one field for the branch, then `Cancel` and `Create worktree`.
- **Open a worktree (`OpenWorktree`)**: a close button instead of `Cancel`, a search field, and one row for each worktree with its branch, its folder and `Open now` when a Space shows it.

## Variants

- With no worktrees yet, the list has one sentence and `New worktree`.

## States

- `mode`: new / blank / taken / creating / open / noMatch / none

A branch that has a worktree already is said under the field, and the button becomes `Open worktree`.

## Props mapping

| Board  | Code                                      | Notes                                       |
| ------ | ----------------------------------------- | ------------------------------------------- |
| `mode` | `layout().worktreePicker`, the text typed | The list comes from the Host with the event |

## Tokens

- `surface-float`, `fill-scrim`, `line`, `radius-panel`: the dialog
- `fill-faint`, `line-well`, `line-focus`: text field
- `fill-hover`, `fill-selected`, `radius-row`: rows
- `fill-primary`, `fg-on-primary`, `fg-disabled`: the filled button
- `fg`, `fg-muted`, `fg-subtle`, `danger`: text

## Accessibility

- The list is a `listbox`. The arrow keys move through it from the search field, and `⏎` opens the row.
- `⌘⏎` presses the filled button. `Escape` closes the dialog, also from a field.

## Do not

- Do not draw it in the page: panes keep their size while it is open.
