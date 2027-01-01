---
board: TabLight
component: apps/mobile/src/ui/primitives/tab-light/TabLight.tsx#TabLight
---

# TabLight (Mobile)

The light over what waits for the person: the row of dots of the desktop's front tab. Board [TabLight](../../../../../../docs/design/TabLight.dc.html), rule T19, [design decision 0234](../../../../../../docs/design/decisions/0234-the-phone-starts-with-terminals.md).

## Structure

- Two rows of dots, 230 px wide and 9 px high, 5 px above the upper edge of the view it is put in, in the middle. That view leaves 14 px of room above itself.
- The dots grow towards the middle and end in nothing.

## Variants

None.

## States

None. It is there while something waits, and it stands still.

## Props mapping

| Board   | Code | Notes                                                |
| ------- | ---- | ---------------------------------------------------- |
| `count` | -    | The width, which is the same everywhere on the phone |
| `gap`   | -    | Always 9 on the phone; 7 is for the tabs of Desktop  |

## Tokens

- `surface-card`: the ground of the card it stands over. The colors of the dots are those of the mark (`NEBULA_STOPS` in `@sigo/brand`), a little lighter in dark and deeper in light, not tokens.

## Accessibility

- Hidden from screen readers and without touches. The question under it says that something waits.

## Do not

- Do not put it in something that cuts what stands out of it (`overflow-hidden`).
- Do not show two on one screen, or one over something that does not wait.
