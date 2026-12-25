---
board: ChangeCounts
component: apps/desktop/src/files/ChangesNotes.tsx#ChangeCounts
---

# ChangeCounts (Native macOS NSH)

How many lines a change adds and removes, written the same in the Files card, in the Changes sheet and in File Peek ([ChangeCounts.dc.html](../../../../docs/design/ChangeCounts.dc.html), [decision 0195](../../../../docs/design/decisions/0195-files-and-agents-read-at-a-glance.md)).

## Structure

- `+N`, a gap of 6, `−M`, in one line that never shrinks or wraps.

## Variants

One size. Thousands have a comma, and all digits are equally wide, so the numbers of a list stand below each other.

## States

The board has no states. Without added or without removed lines, that number is left out.

## Props mapping

| Board     | Code                        | Notes                              |
| --------- | --------------------------- | ---------------------------------- |
| `added`   | `ChangeCountsProps.added`   | Left out when it is 0              |
| `removed` | `ChangeCountsProps.removed` | Left out when it is 0              |
| `title`   | `ChangeCountsProps.tooltip` | Says what the sum is compared with |

## Tokens

- `fg-diff-added`, `fg-diff-removed`

## Accessibility

- The row around it has the numbers in its name.

## Do not

- Do not cut the numbers. The name beside them gives way.
