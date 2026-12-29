---
board: SpaceMark
---

# SpaceMark (Pending Implementation)

The mark of a Space: 3 by 3 dots of one color that grow towards one corner. Board [SpaceMark](../../design/SpaceMark.dc.html), [design decision 0042](../../design/decisions/0042-brand-mark-halftone-s.md) for the dots and [0234](../../design/decisions/0234-the-phone-starts-with-terminals.md) for the phone. The desktop sidebar draws the same mark.

## Structure

- Nine dots in a square. The color and the corner they grow towards belong to the Space and are the same on every device.

## Variants

`size` is the edge in px: 13 beside a name, 22 in the list of Spaces.

## States

- `platform`: desk / ios / android
- `space`: sigo / edgex-web / acme-app / explainers / media / service-api / relay
- `quiet`: true / false

`quiet` is gray, for a Space whose computer cannot be reached.

## Props mapping

| Board      | Code | Notes                                              |
| ---------- | ---- | -------------------------------------------------- |
| `platform` | -    | Picks the stylesheet of the board only             |
| `space`    | -    | Pending: the Space, which decides color and corner |
| `quiet`    | -    | Pending: its computer is offline                   |
| `size`     | -    | Pending: the edge in px                            |

## Tokens

- `label-blue`, `label-teal`, `label-violet`: the color of the Space
- `fg-subtle`: while `quiet`

## Accessibility

- Decorative: the name of the Space always stands beside it.

## Do not

- Do not use it for an agent or a Bot. A square is a Space, two dots wide is an agent at work, a round face is a Bot.
- Do not use its color for anything else on the page.
