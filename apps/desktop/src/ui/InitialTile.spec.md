---
component: apps/desktop/src/ui/InitialTile.tsx#InitialTile
---

# InitialTile (Native macOS NSH)

The first letter of a Workspace on its color, before its name in the list of Workspaces and in the Command palette. [Decision 0227](../../../../docs/design/decisions/0227-a-navigation-with-three-places.md).

## Structure

- A square with the letter in its middle. Its radius is 22.5% of its side, which NSH cannot take as a percentage, so each size has its own.

## Variants

- `sm`: 20px, bold caption. The list of Workspaces.
- `md`: 22px, semibold label. The Command palette.

## States

None. The row it stands in shows hover and selection.

## Props mapping

| Board | Code                     | Notes                                                       |
| ----- | ------------------------ | ----------------------------------------------------------- |
| None  | `letter`, `tone`, `size` | Rust gives the letter and the tone, the same as in the page |

## Tokens

- `tile-1`, `tile-2`, `tile-3`, `tile-4`: the ground. A `tone` that is not one of the four takes the first.
- `fg-on-tile-1`, `fg-on-tile-2`, `fg-on-tile-3`, `fg-on-tile-4`: the letter.
- `text-caption`, `text-label`: the size of the letter.
- `radius-inner`: the corners of `md`.

## Accessibility

- Hidden from screen readers. The name beside it says which Workspace it is.

## Do not

- Do not use it for a Bot or a Space: they have marks of their own.
- Do not work out the letter or the tone in TSX, or the native list and the page show two colors for one Workspace.
