---
component: apps/mobile/src/ui/patterns/title-switcher/TitleSwitcher.tsx#TitleSwitcher
---

# TitleSwitcher

The one line of text in the bar of a first page of the phone: what the page shows, and the way to show something else. Rule T14, [design decision 0234](../../../../../../docs/design/decisions/0234-the-phone-starts-with-terminals.md), board [PhoneTerminals](../../../../../../docs/design/PhoneTerminals.dc.html).

## Structure

- The name, 18/24 semibold, then on a wide screen a 16 px chevron, 6 px apart, in a line of 44 px. Android: 22/24 regular in a line of 48 px, as the title of its app bar.
- It stands in the system bar through `PageHeader.leadingView`, without glass behind it.

## Variants

- Without `chevron`, on a phone: the round menu button beside it already says that there is more ([design decision 0243](../../../../../../docs/design/decisions/0243-the-phones-side-menu-and-several-accounts.md)). The red dot is on that button too.
- Without `onPress` it is only the name of the page (`Bots`): no chevron, and `header` instead of `button`.

## States

- `waits`: a 9 px red dot after the chevron on a wide screen, when something that is not on the page needs the person.
- `updating`: a small spinner and `Updating…` in `label` after everything else, while the page shows what was there last ([design decision 0252](../../../../../../docs/design/decisions/0252-terminals-says-when-it-updates.md)). The name gives way first.
- Pressed: 60%.
- A long name is cut at the end, 120 px before the other side of its column, so the buttons there keep their place.

## Props mapping

| Board         | Code                 | Notes                                     |
| ------------- | -------------------- | ----------------------------------------- |
| `place.name`  | `title`              |                                           |
| `place.label` | `accessibilityLabel` | Says what it shows and that it can change |
| `place.waits` | `waits`              |                                           |
| `updating`    | `updating`           |                                           |

## Tokens

- `fg`: the name and the chevron
- `fg-muted`: `Updating…` and its spinner
- `status-attention`: the dot

## Accessibility

- `button`, with the whole sentence as its label. The dot is part of the label.
- The name does not grow with the system text size, like the title of the system bar.

## Do not

- Do not put a large title above it: the name is the title of the page.
