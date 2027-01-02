---
board: TaskChecklist
component: apps/web/src/features/tasks/task-checklist.tsx#TaskChecklist
---

# TaskChecklist

The checklist of a Task once a result answered it: the verdict of the agent in the place of each checkbox, in the order that the person wrote. Board [TaskChecklist](../../../../../docs/design/TaskChecklist.dc.html), decided in [Design Decision 0273](../../../../../docs/design/decisions/0273-the-task-page-answers-each-item-once.md).

## Structure

- A row: the mark, the words, `Not met` or `Not verified`, the arrow that opens the note, and the tick of a person.
- Below the last list of a description: who checked it, in which revision, and how much is met.

## Variants

- `TaskChecklist` draws whole rows that are only read: in a Result, and in a description without an editor.
- `TaskChecklistInEditor` draws the same parts around the rows of the description editor. `task-checklist-verdicts.ts` makes the places for them as decorations, so the shared document never has a verdict. The tick is the checkbox of the editor itself.

## States

- `state`: answered / opened / risks / ticked / changed / earlier

`answered` is how it stands after a delivery, and `opened` has the note of an item that is met. In `risks` one item is not met, and in `ticked` a person checked one by hand. `changed` and `earlier` are the list in a Result: nothing to tick, and no line below it.

## Props mapping

| Board      | Code                        | Notes                                                            |
| ---------- | --------------------------- | ---------------------------------------------------------------- |
| `state`    | `findings`, `ticked`        | What the Delivery says, and the ticks of the text                |
| `who`      | `ChecklistAnswer.agentName` | Named in the line below                                          |
| `revision` | `ChecklistAnswer.revision`  | `r2`, in the line below                                          |
| `settled`  | `data-settled`              | On the editor: an empty box goes, and a tick that was made stays |
| `guest`    | `data-readonly`             | The same for somebody who cannot tick                            |
| none       | `renderWords`               | The words with their inline Markdown                             |
| `placed`   | none                        | The page places it; only the board draws a stage                 |

## Tokens

- `status-done`, `fg`: the marks, which also differ in shape
- `fill-primary`, `fg-on-primary`: a tick, so that green stays the word of the agent
- `fg-muted`: the note; `fg-subtle`: the line below and the arrow

## Accessibility

- A verdict is always said in words: `Met` is read before the item, the others stand in it.
- The arrow is a button with `aria-expanded`. In the editor it does not move the caret.
- The tick of a met item comes under the pointer and with the keyboard focus, and it always shows where there is no pointer.

## Do not

- Do not write a verdict into the description, and do not tick a box for the agent.
- Do not sort the items. Their order is the person's.
- Do not show verdicts beside words that the agent was not given.
