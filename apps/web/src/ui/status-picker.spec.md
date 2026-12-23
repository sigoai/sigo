---
board: StatusPicker
component: apps/web/src/ui/status-picker.tsx#StatusPicker
---

# StatusPicker

The one status picker behind the status menu of a Task (`S`, the Status property, the bulk bar), the `Status` filter of the Task list, the role pickers of `Workspace settings` > `Statuses`, and the target of a deleted status. Board [StatusPicker](../../../../docs/design/StatusPicker.dc.html), design decision [0154](../../../../docs/design/decisions/0154-workspace-statuses.md).

## Structure

- Root: `dialog`, 248px wide, `radius-card`, `surface-popover` with `elevation-overlay` and a 1px `line-overlay` ring. The host places it.
- Field: 36px high, 13px text, no search icon. Empty: the placeholder of the use (`Change status…`, `Filter by status`, `New Tasks start in…`, `Move 4 Tasks to…`). With text: a clear button at the end. The shortcut that opened the picker is not shown in it, because it does not work there (rule M12).
- List: 4px padding, statuses in settings order, without headings: the circle says how far a status is. A line parts the statuses of work that is over (Completed and Canceled) from the open ones.
- Row: the one menu row, 28px, which grows with the line height of its text so CJK names are never clipped. From the left: an optional 16px mark, the 14px status circle, the name (one line, ellipsis), and trailing text. What a status is for is the tooltip of its row.
- Note (optional): 12px, at least 48px high, under the list, only where a choice moves Tasks or is limited.
- Footer: `Manage statuses…`, in the status menu only.

## Variants

- The status menu marks the current status with a check at the end of its row and has no marks in front.
- The `Status` filter has square marks and ends each row with its Task count. Its first rows are whole categories, one for each category with several statuses: `Any not started`, `Any started`, `Any canceled`. A picked category gives its statuses faint marks and also holds a status added to it later.
- A role picker lists only the categories that may hold the role and says so in the note: "Only a status for work that has not started."
- The delete picker lists only the statuses the deleted one may go to, without marks or footer. The note says what the press does: "4 Tasks move to In review. You can undo it." When the deleted status holds a role, it adds: "Review requests go there too."

## States

- `state`: menu / search / filter / role / delete / delete-role

`menu` is PAY-41 in `In review`, with `Staging` highlighted after two Down presses. `search` matches names. `filter` holds any started status and `Next up`. `role` is `New Tasks start in`. `delete` is `Staging` with 4 Tasks; `delete-role` is `In review`, which holds `Review requests`.

## Props mapping

| Board    | Code | Notes                                                                                         |
| -------- | ---- | --------------------------------------------------------------------------------------------- |
| `state`  | --   | Pending: follows from where the picker opens, the text in the field, and the highlighted row. |
| `placed` | --   | Board only: drops the stage around the picker when another board imports it.                  |

## Tokens

- `surface-popover`: root
- `fg-on-popover`: names, the result in the note
- `fg-muted`: footer icon, current check, clear button
- `fg-subtle`: placeholder, counts, the reason in the note
- `fill-strong`: highlighted row
- `fill-primary`: filter marks; neutral, so the circles are the only color
- `fg-on-primary`: check in a mark
- `line-control`: marks that are off
- `label-gray`, `label-red`, `label-orange`, `label-yellow`, `label-green`, `label-teal`, `label-blue`, `label-violet`: status circles
- `accent`: caret, matched text (weight 600, decision 0176)
- `fill-regular`: clear button
- `line-overlay`: ring
- `line-overlay-divider`: dividers under the field, between open and over, above the note and the footer
- `elevation-overlay`: root shadow
- `radius-card`: root
- `radius-inner`: rows and marks
- `radius-capsule`: clear button

## Accessibility

- The field is a `combobox` that keeps focus and points at the highlighted option with `aria-activedescendant`; the list is a `listbox`, multiselectable only in the filter.
- In the status menu and role pickers each option has `aria-selected` for the current status. In the filter each option, including a whole category, has `aria-checked`. Where there is a note, the highlighted option is described by it, through `aria-describedby`.
- The glyph shape comes from the category and the name always sits beside it, so color never carries meaning alone.
- Up and Down move the highlight, `Enter` picks, `Esc` closes and returns focus to the trigger. An `Enter` that ends IME composition does nothing else.

## Do not

- Do not show statuses that cannot be picked as disabled rows; leave them out and say why under the list.
- Do not reorder the list while the picker is open.
- Do not tint rows with a status color.
- Do not put a confirmation in front of deleting; the host's notice offers `Undo`.

## Deviations

None.
