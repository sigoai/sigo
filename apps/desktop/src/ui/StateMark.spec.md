---
board: StateMark
component: apps/desktop/src/ui/StateMark.tsx#StateMark
---

# StateMark (Native macOS NSH)

What an agent is doing, drawn the same in the sidebar, on a tab and in a menu ([StateMark.dc.html](../../../../docs/design/StateMark.dc.html), [decision 0179](../../../../docs/design/decisions/0179-tabs-on-top-places-and-agents.md)). The phone draws it too, on its Computers page. Web still draws a spinner and a red dot of its own.

## Structure

- A box of 8 by 14 that everything is centered in, so the marks of a list stand below each other.
- Inside it one of: a dot of 7, a ring of the same size, or six dots, 2 wide and 3 high.

## Variants

`platform` only picks the stylesheet; the drawing is the same. The mark of a Space (`SpaceMark`) and the tail of a folded row (`FoldTail`) are drawn with the same light, but have no board of their own: they are part of [DeskShell](../DesktopShell.spec.md).

## States

- `platform`: desk / ios / android
- `state`: needs / working / done / idle

Only `working` moves: the light goes up and down through the rows in 1.6 s. With reduced motion it stands still.

## Props mapping

| Board      | Code                    | Notes                                                                |
| ---------- | ----------------------- | -------------------------------------------------------------------- |
| `platform` | Native macOS NSH target | Always the `desk` stylesheet                                         |
| `state`    | `StateMarkProps.state`  | `agentMarkState` maps what the core says; an error counts as `needs` |
| `size`     | None                    | Always 14 high                                                       |

## Tokens

- `status-attention`: needs you
- `status-active`: working
- `status-done`: done
- `status-idle`: idle

## Accessibility

- An image with the state as its name. `labelled={false}` hides it from screen readers where the state is written beside it.

## Do not

- Do not use it for the status of a Task or a Project.
- Do not draw a state that stands still with moving dots, or two marks in one row.
