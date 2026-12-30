---
board: EmptyArt
component: apps/mobile/src/ui/primitives/empty-art/EmptyArt.tsx#EmptyArt
---

# EmptyArt (Mobile)

The picture of an empty page: the halftone of the Sigo mark, with what the page is for in the place of the S. Board [EmptyArt](../../../../../../docs/design/EmptyArt.dc.html), [design decision 0185](../../../../../../docs/design/decisions/0185-empty-pages-have-the-colors-of-the-mark.md).

## Structure

- Dots in one square, from `emptyArtDots` in `@sigo/brand`, which all clients share.

## Variants

None.

## States

- `shape`: mark / terminal / computer / power / folder / tasks / page / design

The phone draws `mark` only, on `Terminals` when nothing is running. It stands still.

## Props mapping

| Board   | Code    | Notes                                         |
| ------- | ------- | --------------------------------------------- |
| `shape` | `shape` | The colors follow the light or the dark theme |

`size` is the edge in px.

## Tokens

- `surface-canvas`: the ground the picture lies on. The colors of the dots are those of the mark (`@sigo/brand`), not tokens.

## Accessibility

- Hidden from screen readers. The title below it says what it shows.

## Do not

- Do not use it in a list or a sheet: for a whole page only.
