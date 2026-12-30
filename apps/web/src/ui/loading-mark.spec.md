---
component: apps/web/src/ui/loading-mark.tsx#LoadingMark
---

# LoadingMark

The Sigo mark while a page of the browser is opening and nothing is known about it yet. Board [BrandHalftone](../../../../docs/design/BrandHalftone.dc.html), section "Loading / thinking"; the phone does the same for a terminal (design decision [0112](../../../../docs/design/decisions/0112-mobile-terminal-loading-and-wrapping.md)).

## Structure

- One `<svg>` with a circle for each dot of the main mark (`mainMarkDots` of `@sigo/brand`), `size-16`.

## Variants

None. At 32px and below the board has another mark, which does not move.

## States

None. Each dot takes 3.2 seconds to light, rest and dim, and starts later the farther it is from the S. With reduced motion the whole mark is lit and stands still.

## Props mapping

No board state attributes. The props are those of `<svg>`; `className` may change the size.

## Tokens

- `fg`: the dots

## Accessibility

Decorative (`aria-hidden="true"`). Whoever shows it has a `role="status"` that says what is awaited.

## Do not

- Do not show it where the shape of the content is known: use `Skeleton` in that shape.
- Do not color it.

## Deviations

None.
