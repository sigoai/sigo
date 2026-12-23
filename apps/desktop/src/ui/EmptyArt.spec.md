---
board: EmptyArt
component: apps/desktop/src/ui/EmptyArt.tsx#EmptyArt
---

# EmptyArt (Native macOS NSH)

The picture of an empty page: the halftone of the Sigo mark, with what the page is for in the place of the S. Board [EmptyArt.dc.html](../../../../docs/design/EmptyArt.dc.html), [decision 0179](../../../../docs/design/decisions/0179-tabs-on-top-places-and-agents.md).

## Structure

- A square of dots in one color. The dots of the ground are at 45%, those of the shape at full strength.

## Variants

None.

## States

- `shape`: mark / terminal / computer / power / folder / tasks / page / design

Desktop draws `mark`, `terminal` and `computer`. The others are for pages of the Web surface. `mark` breathes once in 4.8 s while its page is on screen, and stands still with reduced motion.

## Props mapping

| Board   | Code                  | Notes                                             |
| ------- | --------------------- | ------------------------------------------------- |
| `shape` | `EmptyArtProps.shape` | The files in `assets/empty` hold the board's dots |

## Tokens

- `fg`: all dots

## Accessibility

- Hidden from screen readers. The title below it says what it shows.

## Do not

- Do not use it in a list, a menu or a pane: for a whole page only.
