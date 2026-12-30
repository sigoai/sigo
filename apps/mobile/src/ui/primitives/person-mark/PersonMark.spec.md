---
component: apps/mobile/src/ui/primitives/person-mark/PersonMark.tsx#PersonMark
---

# PersonMark

A person by the first letter of their name, where a row of the first page would have the logo of an agent. It is `who=person` of the board [MarkIcon](../../../../../../docs/design/MarkIcon.dc.html), [design decision 0177](../../../../../../docs/design/decisions/0177-the-phone-follows-the-same-line.md).

## Structure

- A round tile with one letter in upper case. The letter is half as high as the tile and does not follow the text size of the phone, so that it stays inside.

## Variants

None.

## States

None.

## Props mapping

| Board    | Code   | Notes                            |
| -------- | ------ | -------------------------------- |
| `letter` | `name` | The first character of the name  |
| `size`   | `size` | The edge in px, 26 when left out |

## Tokens

- `fill-strong`: the tile
- `fg-muted`: the letter

## Accessibility

- Hidden from screen readers: the name always stands beside it.

## Do not

- Do not use it for an agent, a Bot, a Space or a computer.
