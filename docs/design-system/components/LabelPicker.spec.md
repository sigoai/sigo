---
board: LabelPicker
---

# LabelPicker (Pending Implementation)

The one label picker behind a Task row, the Task page, New Task, a selection of Tasks, and the `Labels` filter: search, toggle, create, and restore labels without leaving the keyboard. Board [LabelPicker](../../design/LabelPicker.dc.html), design decision [0147](../../design/decisions/0147-task-labels.md).

## Structure

- Root: `dialog`, 288px wide, `radius-card`, `surface-popover` with `elevation-overlay` and a 1px `line-overlay` ring. The host places it.
- Field: 36px high, 13px text, no search icon. Empty: placeholder `Search or create a label`. With text: a clear button at the end. The shortcut that opened the picker is not shown in it, because it does not work there (rule M12).
- List: 4px padding, 314px high at most, cut through a row so it reads as scrollable. What the Task has comes first, then `Suggested`, then `All labels` by name. A group has no heading of its own.
- Row: the one menu row, 28px, which grows with the line height of its text so CJK names are never clipped. From the left: a 16px mark, an 8px color dot, the name (one line, ellipsis), an optional matched description, and trailing text. What a label is for is the tooltip of its row.
- Last row of a search: a hairline, then `Create “...”` or `Restore “...”` with an icon in the mark column.
- Footer: `Manage labels…`.

## Variants

- Trailing text is one slot: the group name, `Replaces Bug`, `Similar name`, or the date an archived label was archived.
- A selection of Tasks puts its count (`3/8`) at the end. A label on some of the Tasks has the partial mark: a gray mark with a dash, round in a single-select group. Only a label on every Task is black. The highlighted row adds what `Enter` does: `Adds to 5` or `Removes from 8`.
- The filter has square marks for every label, how many open Tasks each one keeps, and no footer or create row. A switch above the list says which labels the rows are for: `Any of`, `All of`, or `None of`, each with how many it holds. All three apply together, and a label that another one holds says so in its row. `No labels` and `Any` followed by a group name come first; archived labels come last.
- `Merge … into…` has no marks or footer. A label with a similar name is listed first under `Suggested`, and a line under the list says what the press does: "4 Tasks with Bugs will show Bug. Bugs is deleted."

## States

- `state`: open / groups / search / search-group / create / create-new / restore / empty / full / selection / filter / merge

`open` highlights the first suggestion and `search` the first match; `groups` and `search-group` are drawn after moving down with the arrow keys. `groups` is the list scrolled to its end, with a single-select label highlighted. `search` matches names and descriptions and `search-group` matches a group name. `create`, `restore`, and `full` list a similar label above the last row and highlight it; the last row is highlighted only when no label is listed, as in `create-new`. `empty` is a Workspace without labels and names the three labels that `Add these labels` adds. `full` is a Workspace with 500 labels, where the create row is disabled and says why. `selection` is eight Tasks, with `Tech debt` just added to all of them. `filter` holds any of `Bug` and `Checkout`, and none of `Safari`. `merge` is opened from the row menu of `Bugs`.

## Props mapping

| Board       | Code | Notes                                                                                       |
| ----------- | ---- | ------------------------------------------------------------------------------------------- |
| `state`     | --   | Pending: follows from the text in the field, the Workspace labels, and the highlighted row. |
| `labels`    | --   | Pending: labels on the Task when the picker opened, comma separated. They fix the order.    |
| `toggled`   | --   | Pending: labels toggled since it opened. They change marks, never the order.                |
| `suggested` | --   | Pending: up to three suggestions computed on the device.                                    |
| `counts`    | --   | Pending: Tasks with each label: of the selection, or all open ones in the filter.           |
| `placed`    | --   | Board only: drops the stage around the picker when another board imports it.                |

## Tokens

- `surface-popover`: root
- `fg-on-popover`: names, the line of a merge
- `fg-muted`: matched part of a description, footer icon, partial marks
- `fg-subtle`: section titles, trailing text, counts, placeholder, matched description
- `fg-disabled`: the create row of a full Workspace
- `fg`: selected part of the filter switch
- `fill-strong`: highlighted row, partial marks
- `fill-primary`: radio and check marks, `Add these labels`; neutral, so the dots are the only color
- `fg-on-primary`: check in a mark, text of `Add these labels`
- `fill-regular`: clear button, track of the filter switch
- `fill-segment-on`: selected part of the filter switch
- `line-control`: marks that are off
- `label-gray`, `label-red`, `label-orange`, `label-yellow`, `label-green`, `label-teal`, `label-blue`, `label-violet`: color dots
- `accent`: caret
- `fill-scrollbar-hover`: scroll thumb
- `line-overlay`: ring
- `line-overlay-divider`: dividers under the field, above the last row, and above the footer
- `elevation-overlay`: root shadow
- `radius-card`: root
- `radius-inner`: rows and check marks
- `radius-capsule`: radio marks, dots, buttons, filter switch

## Accessibility

- The field is a `combobox` that keeps focus and points at the highlighted option with `aria-activedescendant`; the list is a multiselectable `listbox`.
- Each row is an `option` with `aria-checked` (`mixed` for a selection that only partly has the label). Its name includes the group and `one per Task`. In `merge` the highlighted option is described by the line under the list, through `aria-describedby`.
- In `empty` there is no list: the field is collapsed, without `aria-controls` or `aria-activedescendant`, and `Tab` reaches `Add these labels`.
- In `merge` one label is chosen and that is the action, so the `listbox` is not multiselectable and its options have no checked state.
- Round and square marks tell single-select from multi-select without color; the name always sits beside the dot.
- Up and Down move the highlight, `Enter` toggles, `Esc` closes and returns focus to the trigger, `Tab` reaches `Manage labels…`. An `Enter` that ends IME composition does nothing else.

## Do not

- Do not reorder or jump the list while the picker is open.
- Do not list a label twice.
- Do not add a band that describes the highlighted label; the list gets shorter and the words change with every key.
- Do not highlight `Create` while a label is listed.
- Do not tint rows or chips with a label color.
- Do not put a confirmation in front of create, restore, or replace.

## Deviations

None.
