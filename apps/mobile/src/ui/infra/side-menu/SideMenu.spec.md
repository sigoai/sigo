---
component: apps/mobile/src/ui/infra/side-menu/SideMenu.tsx#SideMenu
---

# SideMenu

What stands behind the three first pages of the phone, with the Spaces and the person in it. Board [IOSSpaces](../../../../../../docs/design/IOSSpaces.dc.html), [design decision 0243](../../../../../../docs/design/decisions/0243-the-phones-side-menu-and-several-accounts.md), rule T10.

## Structure

- iPhone: the menu is 322 wide and lies still. The page moves aside with the finger as a card with a radius of 46 and a thin edge, and 53 of it at least stay in sight. In the dark it also gets darker.
- Android: the navigation drawer of Material, which comes over the page and puts a scrim on it.

## Variants

None. A wide screen has no side menu: `inbox/places.tsx` hangs the same list from the title there.

## States

- Closed: the menu is hidden from screen readers.
- Open: a tap on the page, a swipe to the left, the back of Android or the escape gesture of VoiceOver closes it.
- `locked`: a swipe does nothing, for example on Search. An open menu can still be closed.
- Held: a row that is swiped open keeps the swipe to the right for itself (`sideMenuHold.ts`).

## Props mapping

| Board | Code                | Notes                                        |
| ----- | ------------------- | -------------------------------------------- |
| -     | `menu`              | What the menu holds                          |
| -     | `ref.open`, `close` | For the round button in the bar and the rows |

## Tokens

- `surface-sidebar`: the ground of the menu
- `line`: the edge of the page
- `fill-scrim`: Android, over the page

## Accessibility

- The round button in the bar opens it, so nobody needs the swipe.
- Opening it puts the keyboard away.

## Do not

- Do not put it on a page behind the first ones: the left edge goes back there.
