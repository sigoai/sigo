---
board: StateMark
component: apps/desktop/src/ui/StateMark.tsx#StateMark
---

# StateMark (Native macOS NSH)

What an agent is doing, drawn the same in the sidebar, on a tab, in a pane title and in a menu ([StateMark.dc.html](../../../../docs/design/StateMark.dc.html), [decision 0179](../../../../docs/design/decisions/0179-tabs-on-top-places-and-agents.md)). The phone draws it too, on its Computers page. Web still draws a spinner and a red dot of its own.

## Structure

- A box of 8 by 14 that everything is centered in, so the marks of a list stand below each other.
- Inside it one of: a dot of 7, a ring of the same size, or six dots, 2 wide and 3 high.

## Variants

On macOS, Working uses the braille spinner from decision 0008. The mark of a Space (`SpaceMark`) and the tail of a folded row (`FoldTail`) keep their own motion as part of [DeskShell](../DesktopShell.spec.md).

## States

- `platform`: desk / ios / android
- `state`: needs / working / done / idle

Only `working` moves. A single native clock advances all visible marks through ten braille frames at 333 ms per frame. The last mark to unmount stops the clock. Reduced motion shows a solid 6 px dot and runs no spinner clock.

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

- An image with the state as its name. `labelled={true}` hides it from screen readers where the state is written beside it.

## Do not

- Do not use it for the status of a Task or a Project.
- Do not draw a state that stands still with moving dots, or two marks in one row.
