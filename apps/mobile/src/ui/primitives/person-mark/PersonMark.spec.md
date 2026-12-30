---
component: apps/mobile/src/ui/primitives/person-mark/PersonMark.tsx#PersonMark
---

# PersonMark

A person by the first letter of their name, where a row of the first page would have the logo of an agent. It is `who=person` of the board [MarkIcon](../../../../../../docs/design/MarkIcon.dc.html), [design decision 0177](../../../../../../docs/design/decisions/0177-the-phone-follows-the-same-line.md).

## Structure

- A round tile with one letter in upper case. The letter is half as high as the tile and does not follow the text size of the phone, so that it stays inside.
- From 40 on it stands for an account (boards [IOSSettings](../../../../../../docs/design/IOSSettings.dc.html) and [IOSAccounts](../../../../../../docs/design/IOSAccounts.dc.html), [design decision 0243](../../../../../../docs/design/decisions/0243-the-phones-side-menu-and-several-accounts.md)): the letter is the picture there, in `fg` and a little smaller in its tile.

## Variants

- `raised`: on the ground of a page and not in a row, with a thin edge and a shadow (the first page of Settings).

## States

None.

## Props mapping

| Board    | Code   | Notes                            |
| -------- | ------ | -------------------------------- |
| `letter` | `name` | The first character of the name  |
| `size`   | `size` | The edge in px, 26 when left out |

## Tokens

- `fill-strong`: the tile
- `fill-chip`, `line-glass`, `elevation-overlay`: the raised tile
- `fg-muted`: the letter
- `fg`: the letter of an account

## Accessibility

- Hidden from screen readers: the name always stands beside it.

## Do not

- Do not use it for an agent, a Bot, a Space or a computer.
