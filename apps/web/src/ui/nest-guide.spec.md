---
component: apps/web/src/ui/nest-guide.tsx#NestGuide
---

# NestGuide

The line that ties a nested row of the sidebar to the row above it: the helpers of an agent under that agent. [Decision 0149](../../../../docs/design/decisions/0149-calmer-even-workbench-sidebar.md).

## Structure

- One vertical line for each level that goes on past the row.
- One elbow with a round corner, from the level of the row to its mark. For the last child the line ends there.
- Every line reaches 1px past the row, over the gap between rows. The row must be `relative`.

## Variants

None.

## States

None of its own. `nestGuideLevels(depths, index)` works out from a flat list of depths which lines go on.

## Props mapping

| Board | Code        | Notes                                                                                        |
| ----- | ----------- | -------------------------------------------------------------------------------------------- |
| None  | `continues` | `continues[level - 1]` says whether the line of that level goes on. Its length is the depth. |

## Tokens

- `line`: the lines.
- `radius-inner`: the corner of the elbow.

## Accessibility

- Hidden from screen readers, and it takes no pointer. The list itself says how its rows are nested.

## Do not

- Do not draw it where rows are not nested, or to separate rows.
