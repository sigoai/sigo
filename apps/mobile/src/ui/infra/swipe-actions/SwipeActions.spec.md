---
component: apps/mobile/src/ui/infra/swipe-actions/SwipeActions.tsx#SwipeActions
---

# SwipeActions

Reveals quick swipe actions on mobile list rows.

## Structure

Foreground row wraps caller children. Action trays on either side display equal-width buttons with an icon over a label. An action without an icon is words only, and its button is 88 wide (board [PhoneTerminals](../../../../../../docs/design/PhoneTerminals.dc.html), `state=swiped`). Tapping an action closes the row before invoking the handler.

## Variants

By default the caller provides the foreground background. Passing `surface="sidebar"` fills the foreground with the sidebar surface (falling back to canvas) so hidden actions do not bleed through.

## States

Closed shows only the foreground row. Swiping left reveals `actions`; swiping right reveals `leadingActions`. Empty arrays disable swiping on that side.

## Props mapping

| Code             | Notes                                                    |
| ---------------- | -------------------------------------------------------- |
| `actions`        | Trailing actions on left swipe; destructive on far right |
| `leadingActions` | Leading actions on right swipe; omitted by default       |
| `surface`        | Foreground surface (`sidebar`)                           |
| `testID`         | Root test ID; action buttons use `${testID}-${key}`      |
| `children`       | Swipeable row content                                    |

## Tokens

- `surface-sidebar`: sidebar foreground surface
- `surface-canvas`: fallback foreground surface
- `accent`: accent action background
- `status-attention`: attention action background
- `danger`: destructive action background
- `fill-regular`: neutral action background
- `fill-strong`: `strong` action background, the first of two gray ones
- `fill-primary`: primary action background
- `fg-on-accent`: foreground on accent action
- `fg-on-primary`: foreground on primary action
- `fg`: foreground on neutral action

## Accessibility

Action buttons use `button` role and descriptive labels. Callers must also expose equivalent menu or accessibility actions.

## Do not

- Never make swipe the sole entry point for any action.

## Deviations

No standalone component board.
