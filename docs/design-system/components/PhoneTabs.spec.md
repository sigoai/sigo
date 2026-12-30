---
board: PhoneTabs
---

# PhoneTabs (Pending Implementation)

The bottom of every root screen on the phone: Terminals, Bots and Tasks, and Search beside them on iOS. Board [PhoneTabs](../../design/PhoneTabs.dc.html), [design decision 0234](../../design/decisions/0234-the-phone-starts-with-terminals.md). It replaces the content of [HomeTabBar](../../../apps/mobile/src/ui/patterns/home-tab-bar/HomeTabBar.spec.md); move this spec there once all of it is implemented. On iPhone the names and icons of `Terminals` and `Bots` are; `Spaces` stands in the place of `Tasks`, and Search is not there yet.

## Structure

- iOS: the system tab bar with three tabs, and the system's search button beside it. Content fades under it by the system's edge effect.
- Android: a Material 3 navigation bar (80 high). Search is in the app bar.
- An icon is a thin line and filled when its tab is chosen. Its number stands on its upper right corner.

## Variants

`platform` picks the system's own controls. Size, material and movement are the system's.

## States

- `platform`: ios / android
- `tab`: terminals / bots / tasks
- `side`: true / false

Tasks opens a placeholder ([IOSTasks](../../design/IOSTasks.dc.html)) until the phone can read Tasks, and has no number. `side` is the column of iPhone Duo, where the system stacks the tabs, with Search under them. It is narrow, so the tabs there are icons without words; the names stay for VoiceOver ([DuoColumn](./DuoColumn.spec.md)).

## Props mapping

| Board       | Code | Notes                                                  |
| ----------- | ---- | ------------------------------------------------------ |
| `platform`  | -    | Follows the OS                                         |
| `tab`       | -    | Pending: the selected tab                              |
| `side`      | -    | Placed by the system on iPhone Duo                     |
| `terminals` | -    | Pending: the number of agents and people that need you |
| `bots`      | -    | Pending: the number of Bots that need you              |

## Tokens

- `surface-glass`: iOS bar and search
- `line-glass`: their edge
- `surface-card`: the Android navigation bar
- `fill-selected`: the chosen tab on iOS
- `fill-badge`: the number on iOS
- `status-attention`: the number on Android

## Accessibility

- `Terminals, 2 need you`: the number is part of the tab's name.
- The number is hidden at zero, not `0`.

## Do not

- Do not add Search as a tab: it is an action, not a place.
- Do not put a button for something new above the tabs. It is the `+` of each page.
