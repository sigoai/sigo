---
board: EmptyArt
component: apps/desktop/src/ui/EmptyArt.tsx#EmptyArt
---

# EmptyArt (Native macOS NSH)

The picture of an empty page: the halftone of the Sigo mark, with what the page is for in the place of the S. Board [EmptyArt.dc.html](../../../../docs/design/EmptyArt.dc.html), [decision 0185](../../../../docs/design/decisions/0185-empty-pages-have-the-colors-of-the-mark.md).

## Structure

- A square of dots, 184px, and 480px for `mark`. Each dot has the color of its direction from the center, as in the color version of the mark. The dots of the ground are at 60%, those of the shape at full strength.

## Variants

None.

## States

- `shape`: mark / terminal / computer / power / folder / tasks / page / design

Desktop draws `mark`, `terminal` and `computer`. `folder`, `tasks` and `page` are drawn by `EmptyPage` in `apps/web`. No page uses `power` and `design` yet. `mark` breathes once in 4.8 s while its page is on screen, and stands still with reduced motion.

## Props mapping

| Board   | Code                  | Notes                                                                                        |
| ------- | --------------------- | -------------------------------------------------------------------------------------------- |
| `shape` | `EmptyArtProps.shape` | The files in `assets/empty`, one for dark and one for light, come from `pnpm brand:generate` |

## Tokens

- `surface-pane`: the ground the picture lies on. The colors of the dots are those of the mark (`@sigo/brand`), not tokens.

## Accessibility

- Hidden from screen readers. The title below it says what it shows.

## Do not

- Do not use it in a list, a menu or a pane: for a whole page only.
