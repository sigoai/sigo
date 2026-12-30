---
component: apps/mobile/src/ui/primitives/google-mark/GoogleMark.tsx#GoogleMark
---

# GoogleMark

The mark of Google on the button that signs in with it. Board [IOSStateEmpty](../../../../../../docs/design/IOSStateEmpty.dc.html), [design decision 0243](../../../../../../docs/design/decisions/0243-the-phones-side-menu-and-several-accounts.md).

## Structure

- One drawing in the four colors of Google, 17 when no size is given.

## Variants

None.

## States

None.

## Props mapping

| Board | Code   | Notes          |
| ----- | ------ | -------------- |
| -     | `size` | The edge in px |

## Tokens

- `fill-key`: the button it stands on

The mark itself uses no token: the rules of Google ask for exactly its four colors, in the light and in the dark.

## Accessibility

- Hidden from screen readers: the button says `Continue with Google`.

## Do not

- Do not draw it in one color, and do not use it for anything but signing in.
