---
board: LabelPicker
---

# LabelPicker (Pending Implementation)

The one label picker behind a Task row, the Task page, New Task, and a selection of Tasks: search, toggle, create, and restore labels without leaving the keyboard. Board [LabelPicker](../../design/LabelPicker.dc.html), design decision [0147](../../design/decisions/0147-task-labels.md).

## Structure

- Root: `dialog`, 320px wide, `radius-card`, `surface-popover` with `elevation-overlay` and a 0.5px `line-overlay` ring. The host places it.
- Field: 44px high, 14px text, no search icon. Empty: placeholder `Search or create a label` and an `L` keycap. With text: a clear button in the same place.
- List: 4px padding, at most 334px high, cut through a row so it reads as scrollable. Section titles are 12px semibold; a single-select group adds `One per Task` at the end of its title.
- Row: at least 32px high and it grows with the line height of its text, so CJK names are never clipped. From the left: a 16px mark, an 8px color dot, the name (one line, ellipsis), an optional matched description, and trailing text.
- Last row of a search: a hairline, then `Create "..."` or `Restore "..."` with an icon in the mark column.
- Description: 48px, two lines, always reserved while the list shows.
- Footer: `Manage labels…`.

## Variants

- Trailing text is one slot: the group name, `Replaces Bug`, `Similar name`, or the date an archived label was archived.
- A selection of Tasks puts its count (`3/8`) in that slot. A label on some of the Tasks has the partial mark, a filled mark with a dash, round in a single-select group. The highlighted row adds what `Enter` does: `Adds to 5` or `Removes from 8`.
- `Merge into…` reuses the field, the list, and the description without marks, keycap, or footer. A label with a similar name is listed first under `Suggested`, and the description starts with the result: "4 Tasks with Bugs will show Bug."

## States

- `state`: open / groups / search / search-group / create / create-new / restore / empty / full / selection / merge

`open` highlights the first suggestion and `search` the first match; `groups` and `search-group` are drawn after moving down with the arrow keys. `groups` is the list scrolled to its end, with a single-select label highlighted. `search` matches names and descriptions and `search-group` matches a group name. `create`, `restore`, and `full` list a similar label above the last row and highlight it; the last row is highlighted only when no label is listed, as in `create-new`. `empty` is a Workspace without labels and offers `Add starter labels`. `full` is a Workspace with 500 labels, where the create row is disabled and says why. `selection` is eight Tasks, with `Tech debt` already added to all of them. `merge` is opened from the row menu of `Bugs`.

## Props mapping

| Board       | Code | Notes                                                                                       |
| ----------- | ---- | ------------------------------------------------------------------------------------------- |
| `state`     | --   | Pending: follows from the text in the field, the Workspace labels, and the highlighted row. |
| `labels`    | --   | Pending: labels on the Task when the picker opened, comma separated. They fix the order.    |
| `toggled`   | --   | Pending: labels toggled since it opened. They change marks, never the order.                |
| `suggested` | --   | Pending: up to three suggestions computed on the device.                                    |
| `counts`    | --   | Pending: how many selected Tasks have each label when the picker opened.                    |
| `placed`    | --   | Board only: drops the stage around the picker when another board imports it.                |

## Tokens

- `surface-popover`: root
- `fg-on-popover`: names
- `fg-muted`: description, footer, `Replaces Bug`, `Adds to 5`
- `fg-subtle`: section titles, group names, placeholder, matched description
- `fill-selected`: highlighted row
- `fill-primary`: radio, check, and partial marks; neutral, so the dots are the only label color
- `fg-on-primary`: check or dash in a mark
- `line-control`: marks that are off
- `label-gray`, `label-red`, `label-orange`, `label-yellow`, `label-green`, `label-teal`, `label-blue`, `label-violet`: color dots
- `accent`: caret, matched text, `Add starter labels`
- `fg-on-accent`: text of `Add starter labels`
- `fill-regular`: keycap and clear button
- `fill-scrollbar-hover`: scroll thumb
- `line-overlay`: ring and the hairline above the last row
- `line-overlay-divider`: field, description, and footer dividers
- `elevation-overlay`: root shadow
- `radius-card`: root
- `radius-row`: rows
- `radius-inner`: check marks and keycap
- `radius-capsule`: radio marks, dots, buttons

## Accessibility

- The field is a `combobox` that keeps focus and points at the highlighted option with `aria-activedescendant`; the list is a multiselectable `listbox`.
- Each row is an `option` with `aria-checked` (`mixed` for a selection that only partly has the label). Its name includes the group and `one per Task`. The highlighted option is described by the line under the list, through `aria-describedby`.
- In `empty` there is no list: the field is collapsed, without `aria-controls` or `aria-activedescendant`, and `Tab` reaches `Add starter labels`.
- In `merge` one label is chosen and that is the action, so the `listbox` is not multiselectable and its options have no checked state.
- Round and square marks tell single-select from multi-select without color; the name always sits beside the dot.
- Up and Down move the highlight, `Enter` toggles, `Esc` closes and returns focus to the trigger, `Tab` reaches `Manage labels…`. An `Enter` that ends IME composition does nothing else.

## Do not

- Do not reorder or jump the list while the picker is open.
- Do not list a label twice.
- Do not highlight `Create` while a label is listed.
- Do not tint rows or chips with a label color.
- Do not put a confirmation in front of create, restore, or replace.

## Deviations

None.
