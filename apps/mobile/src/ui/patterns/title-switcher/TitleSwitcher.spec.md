---
component: apps/mobile/src/ui/patterns/title-switcher/TitleSwitcher.tsx#TitleSwitcher
---

# TitleSwitcher

The one line of text in the bar of a first page of the phone: what the page shows, and the way to show something else. Rule T14, [design decision 0234](../../../../../../docs/design/decisions/0234-the-phone-starts-with-terminals.md), board [PhoneTerminals](../../../../../../docs/design/PhoneTerminals.dc.html).

## Structure

- The name, 18/24 semibold, then a 16 px chevron, 6 px apart, in a line of 44 px.
- It stands in the system bar through `PageHeader.leadingView`, without glass behind it.

## Variants

None.

## States

- `waits`: a 9 px red dot after the chevron, when something that is not on the page needs the person.
- Pressed: 60%.
- A long name is cut at the end.

## Props mapping

| Board         | Code                 | Notes                                     |
| ------------- | -------------------- | ----------------------------------------- |
| `place.name`  | `title`              |                                           |
| `place.label` | `accessibilityLabel` | Says what it shows and that it can change |
| `place.waits` | `waits`              |                                           |

## Tokens

- `fg`: the name and the chevron
- `status-attention`: the dot

## Accessibility

- `button`, with the whole sentence as its label. The dot is part of the label.
- The name does not grow with the system text size, like the title of the system bar.

## Do not

- Do not put a large title above it: the name is the title of the page.
