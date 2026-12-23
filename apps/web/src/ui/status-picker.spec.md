---
board: StatusPicker
component: apps/web/src/ui/status-picker.tsx#StatusPicker
---

# StatusPicker

The one status picker behind the status menu of a Task (`S`, the Status property, the bulk bar), the `Status` filter of the Task list, the role pickers of `Workspace settings` > `Statuses`, and the target of a deleted status. Board [StatusPicker](../../../../docs/design/StatusPicker.dc.html), design decision [0154](../../../../docs/design/decisions/0154-workspace-statuses.md).

## Structure

- Root: `dialog`, 300px wide, `radius-card`, `surface-popover` with `elevation-overlay` and a 0.5px `line-overlay` ring. The host places it.
- Field: 44px high, 14px text, no search icon. Empty: the placeholder of the use (`Change status…`, `Filter by status`, `New Tasks start in…`, `Move 4 Tasks to…`), plus an `S` keycap in the status menu. With text: a clear button in the same place.
- List: 4px padding. Statuses are grouped by category in category order (Backlog, Unstarted, Started, Completed, Canceled) and, inside a category, in settings order. Each group has a quiet 12px semibold heading.
- Row: at least 32px high and it grows with the line height of its text, so CJK names are never clipped. From the left: an optional 16px mark, the 14px status glyph, the name (one line, ellipsis), an optional matched description, and trailing text.
- Why line (optional): 12px, under the list, only when a role or a category limits the choice.
- Description: 48px, two lines, always reserved.
- Footer: `Manage statuses…`, in the status menu only.

## Variants

- The status menu marks the current status with a check at the end of its row and has no marks in front.
- The `Status` filter has square marks. Category headings become options with a mark and a count; a picked category gives its statuses faint marks. Each row ends with its Task count.
- A role picker lists only the categories that may hold the role and says so in the why line: "New Tasks can only start in a Backlog or Unstarted status."
- The delete picker lists only the statuses the deleted one may go to, without marks or footer. When a role limits the choice the why line says so: "It holds Review requests, so it can only go to a Started status." The description line starts with the result: "4 Tasks in Staging will show In review."

## States

- `state`: menu / search / filter / role / delete / delete-role

`menu` is PAY-41 in `In review`, with `Staging` highlighted after two Down presses. `search` matches names and descriptions and keeps the headings of categories that still have a match. `filter` holds any Started status and `Next up`. `role` is `New Tasks start in`. `delete` is `Staging` with 4 Tasks; `delete-role` is `In review`, which holds `Review requests`.

## Props mapping

| Board    | Code | Notes                                                                                         |
| -------- | ---- | --------------------------------------------------------------------------------------------- |
| `state`  | --   | Pending: follows from where the picker opens, the text in the field, and the highlighted row. |
| `placed` | --   | Board only: drops the stage around the picker when another board imports it.                  |

## Tokens

- `surface-popover`: root
- `fg-on-popover`: names, the result in the description line
- `fg-muted`: description, why line, footer, current check
- `fg-subtle`: headings, placeholder, matched description, counts
- `fill-selected`: highlighted row
- `fill-primary`: filter marks; neutral, so the glyphs are the only status color
- `fg-on-primary`: check in a mark
- `line-control`: marks that are off
- `label-gray`, `label-red`, `label-orange`, `label-yellow`, `label-green`, `label-teal`, `label-blue`, `label-violet`: status glyphs
- `accent`: caret, matched text (weight 600, decision 0176)
- `fill-regular`: keycap and clear button
- `line-overlay`: ring
- `line-overlay-divider`: field, description, and footer dividers
- `elevation-overlay`: root shadow
- `radius-card`: root
- `radius-row`: rows
- `radius-inner`: marks and keycap
- `radius-capsule`: clear button

## Accessibility

- The field is a `combobox` that keeps focus and points at the highlighted option with `aria-activedescendant`; the list is a `listbox`, multiselectable only in the filter.
- In the status menu and role pickers each option has `aria-selected` for the current status. In the filter each option, including a category heading, has `aria-checked`. The highlighted option is described by the line under the list, through `aria-describedby`.
- The glyph shape comes from the category and the name always sits beside it, so color never carries meaning alone.
- Up and Down move the highlight, `Enter` picks, `Esc` closes and returns focus to the trigger. An `Enter` that ends IME composition does nothing else.

## Do not

- Do not show statuses that cannot be picked as disabled rows; leave them out and say why under the list.
- Do not reorder the list while the picker is open.
- Do not tint rows with a status color.
- Do not put a confirmation in front of deleting; the host's notice offers `Undo`.

## Deviations

None.
