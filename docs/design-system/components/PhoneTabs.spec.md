---
board: PhoneTabs
---

# PhoneTabs (Pending Implementation)

The bottom of every root screen on the phone: the way to hand something off, and Home, Bots and Spaces. Board [PhoneTabs](../../design/PhoneTabs.dc.html), [design decision 0177](../../design/decisions/0177-the-phone-follows-the-same-line.md) and [0202](../../design/decisions/0202-the-phone-spaces-page.md). It replaces the content of [HomeTabBar](../../../apps/mobile/src/ui/patterns/home-tab-bar/HomeTabBar.spec.md); move this spec there once implemented.

## Structure

- iOS: the system tab bar with its bottom accessory (50 high, `Hand something off`), three tabs and the search tab. Content fades under it by the system's edge effect.
- Android: a Material 3 extended floating action button (56 high, tonal) above a navigation bar (80 high). Search is in the app bar.

## Variants

`platform` picks the system's own controls. Size, material and movement are the system's.

## States

- `platform`: ios / android
- `tab`: home / bots / spaces
- `handoff`: true / false

`handoff` is false while no computer is connected: there is nowhere to hand anything off to. The badge on Home is the number of things that need you and is hidden at zero.

## Props mapping

| Board      | Code | Notes                                         |
| ---------- | ---- | --------------------------------------------- |
| `platform` | -    | Follows the OS                                |
| `tab`      | -    | Pending: the selected tab                     |
| `badge`    | -    | Pending: the number of things that need you   |
| `handoff`  | -    | Pending: false while no computer is connected |

## Tokens

- `surface-glass`: iOS bar, accessory and search
- `line-glass`: their edge
- `surface-card`: the Android navigation bar
- `accent`: the selected tab on iOS
- `accent-dim`: the selected tab and the action button on Android
- `fill-badge`: the badge on iOS
- `status-attention`: the badge on Android

## Accessibility

- `Home, 3 need you`: the count is part of the tab's name.
- The accessory and the action button come before the tabs in the reading order.

## Do not

- Do not add a fourth place. What is not on Home is under a Bot or a Space.
- Do not hide the hand-off action on a root screen that has a computer.
