---
board: AssigneePicker
---

# AssigneePicker (Pending Implementation)

Who has a Task, and the question before it is taken away from an agent at work. Board [AssigneePicker](../../design/AssigneePicker.dc.html), design decision [0065](../../design/decisions/0065-task-first-class.md). The hosts are the Task page, a Task row, the bulk bar, New Task, and the Assignee filter.

## Structure

- Panel: 264px wide, `radius-card`, a 36px search field, then rows of 28px with an 18px face.
- Rows: you first as `Assign to me`, then the members by name. A current Assignee who left stands after them. `Unassign` is last, behind a line, with a dashed ring in the place of a face.
- Question: a dialog of 400px (rules D1 to D3) with a title, what ends and what stays, `Cancel`, and the `danger` button.

## Variants

- One Task, several Tasks (`Assign 8 Tasks to…`), or a filter with checkboxes, where `Me` stands for whoever looks and `Unassigned` is the last row.
- With Bots, your own stand under you, each with its computer. They come with step 2 of ADR-0115.

## States

- `state`: unassigned / me / other / former / search / no-match / guest-match / several / filter / bots / confirm-unassign / confirm-assign / confirm-several / confirm-end

`former` shows the name of someone who left, with `Former member`, and it cannot be picked. `guest-match` says why a Guest is not in the list. The `confirm-*` states come only when an agent works on the Task and the choice ends that work.

## Props mapping

| Board    | Code | Notes                                                                                  |
| -------- | ---- | -------------------------------------------------------------------------------------- |
| `state`  | --   | Pending: follows from the Assignee, the search text, and the work on the chosen Tasks. |
| `placed` | --   | Board only: drops the stage around the panel when another board imports it.            |

## Tokens

- `surface-popover`, `fg-on-popover`, `line-overlay`, `line-overlay-divider`, `elevation-overlay`, `radius-card`: panel
- `surface-float`, `elevation-modal`, `line`, `radius-panel`: dialog
- `fill-strong`: highlighted row
- `fill-primary`, `fg-on-primary`, `line-control`: checkboxes of the filter
- `fill-regular`: clear search
- `fg`, `fg-muted`, `fg-subtle`: names and buttons; text, a former member and the check; notes, the placeholder and the ring
- `danger`, `fg-on-danger`: the button that ends the work
- `accent`: caret
- `radius-inner`, `radius-capsule`: rows, buttons

## Accessibility

- The search field is a `combobox` that keeps the focus; rows are options of a `listbox`. Arrow keys move, Enter picks, Esc closes without a change.
- The current Assignee is selected and says `current`. A former member is disabled and says `Former member`.
- The question is an `alertdialog` described by its text. Esc cancels, `⌘Enter` presses the button, and the focus returns to where the picker was opened.

## Do not

- Do not list Guests, or offer `Unassign` when nobody has the Task.
- Do not ask when no work ends: that change can be undone and shows a notice instead.
- Do not say owner, delegate or hand off.
