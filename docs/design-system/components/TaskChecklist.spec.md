---
board: TaskChecklist
---

# TaskChecklist (Pending Implementation)

The checklist of a Task once a result answered it. Board [TaskChecklist](../../design/TaskChecklist.dc.html), design decision [0273](../../design/decisions/0273-the-task-page-answers-each-item-once.md). The hosts are the description of a Task, a Result whose checklist was changed since, and an earlier result that is open.

## Structure

- One row for each item, in the order the person wrote: the verdict as a 16px mark, the text at 15/24, the word for what is not met or not verified, and the box for a person's tick.
- A note at 13/20 below the text.
- In the description, one line below the list: who checked it, in which revision, and how many items are met.

## Variants

- In the description it has the boxes and the last line. In a Result it has neither, because it is only read there.

## States

- `state`: answered / opened / risks / ticked / changed / earlier

`answered` is how it is after a delivery: met items are one line, the others are open. In `opened` the note of a met item is open. `risks` has one of each verdict. In `ticked` a person checked by hand what the agent could not. `changed` and `earlier` are the list in a Result.

## Props mapping

| Board      | Code | Notes                                                                      |
| ---------- | ---- | -------------------------------------------------------------------------- |
| `state`    | --   | Pending: follows from the findings of the revision and the checklist now.  |
| `who`      | --   | Pending: the agent or Bot that delivered.                                  |
| `revision` | --   | Pending: written as `r2`.                                                  |
| `guest`    | --   | Pending: a Guest only reads, so there are no boxes.                        |
| `settled`  | --   | Pending: the revision was accepted, so an empty box goes and a tick stays. |
| `placed`   | --   | Board only: drops the stage around the list when another board imports it. |

## Tokens

- `status-done`: the mark of what is met
- `fg`, `surface-pane`: the marks of what is not met or not verified, which also differ in shape
- `fg-muted`, `fg-subtle`: notes; the arrow and the line below the list
- `line-control`, `fill-primary`, `fg-on-primary`: the box and its tick
- `fill-hover`, `radius-row`, `radius-inner`: a row that opens, the box

## Accessibility

- It is a list named `Checklist`. Each mark says its verdict.
- An item that opens is a button with `aria-expanded`. What is not met or not verified has no button, because it does not fold.
- The box is a checkbox named `Tick` and the text of the item. On a met item it shows with the focus too.

## Do not

- Do not sort the items, and do not tick a box for an agent.
- Do not count a tick as met.
- Do not show the verdicts beside words that were changed since.
