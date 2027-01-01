---
board: EarlierVersions
---

# EarlierVersions

The list of the versions of one text: a Document, the description of a Task, or the brief of a Project. Board [EarlierVersions](../../design/EarlierVersions.dc.html), design decision [0077](../../design/decisions/0077-workspace-documents-screen.md#earlier-versions-m2), which has every sentence. There is no code component yet.

## Structure

- Root: an `aside`, 256px wide, padding 8px 12px 0 0.
- Header: 30px, the title `Earlier versions` in 13/20 semibold and a 28px `Close` button.
- List: one row of 50px for `Now` and one for each version. First line 13/20, the name or what changed; second line 12/16, who and when. Both are cut off at the end.
- Row button: a 28px pencil at the right end of a row, beside the button of the row and never inside it.
- Name field: 26px in the room of the first line, with one line of help under it. The row keeps its 50px.
- Message: words only, in place of the list or below it, with at most one 28px button.

## Variants

- Beside the page: no surface of its own.
- Over the page, in a narrow window (rule M15): `surface-float`, `radius-card`, padding 8px. The page draws the veil.

## States

- `platform`: desktop / web
- `state`: chosen / open / name / rename / name-now / name-failed / first / loading / slow / more / more-failed / failed / offline / update / guest / restored

`chosen` also shows a row under the pointer. `name`, `rename`, `name-now` and `name-failed` are the field. `first` to `update` have a message or bars. `guest` has no pencil. `platform` only changes the button of `update`: `Update` on Desktop, `Reload` on the Web.

## Props mapping

| Board      | Code           | Notes                                                                                         |
| ---------- | -------------- | --------------------------------------------------------------------------------------------- |
| `platform` | Not a prop     | The code takes the label and the action from the required update of the Workspace             |
| `state`    | Several values | The versions, the chosen one, the one being named, and the state of loading                   |
| `of`       | Which text     | `document`, `task` or `project`. The board picks its sample rows by it, the code its sentence |
| `placed`   | Not a prop     | Only on the board: leaves out the ground around the list                                      |
| `over`     | Not a prop     | The code decides it from the width of the window                                              |
| `wide`     | Not built      | The list fills a card of 376px beside the page of a Project (proposed, decision 0258)         |

## Tokens

- `fill-selected`: the chosen row
- `fill-hover`: a row and a button under the pointer
- `fill-faint`: the name field and the loading bars
- `fill-regular`: the button of a message
- `line-focus`: the ring of the name field
- `accent`: the text cursor
- `danger`: a name that was not saved
- `fg-muted`: icons and the text of a message
- `fg-subtle`: the second line and the help under the field
- `surface-float`: the list over the page
- `line-overlay`: its edge
- `elevation-overlay`: its shadow
- `radius-row`: rows
- `radius-inner`: the name field
- `radius-card`: the list over the page
- `radius-capsule`: buttons

## Accessibility

- The rows are buttons in a list, with `aria-pressed` on the chosen one. Its name is the first line, everyone who edited, and the time.
- Only one row is a tab stop. Up and Down move through the versions, `Tab` goes to the pencil of the row, `Esc` closes the list, or only the field while a name is written.
- The pencil is named `Name this version` or `Rename this version`.
- After a name is saved or canceled the focus is on its row again.
- Loading is a `status`; a failure is an `alert`.

## Do not

- Do not show a number, or the word `revision`.
- Do not make a second list for one kind of text.
- Do not move the rows when the pencil or the field appears.
- Do not put the pencil inside the button of the row.

## Deviations

None.
