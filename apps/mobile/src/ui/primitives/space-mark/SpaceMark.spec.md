---
component: apps/mobile/src/ui/primitives/space-mark/SpaceMark.tsx#SpaceMark
board: SpaceMark
---

# SpaceMark

The mark of a Space: 3 by 3 dots of one color that grow towards one corner. Board [SpaceMark](../../../../../../docs/design/SpaceMark.dc.html), [design decision 0042](../../../../../../docs/design/decisions/0042-brand-mark-halftone-s.md) for the dots and [0234](../../../../../../docs/design/decisions/0234-the-phone-starts-with-terminals.md) for the phone. The sidebar of the desktop and of the web draw the same mark in their own code.

## Structure

- Nine dots in a square, drawn as one path. Four corners and three colors take turns, by the place of the Space on its computer.

## Variants

`size` is the edge in px: 13 beside a name, 22 in the list of Spaces.

## States

- `platform`: desk / ios / android
- `space`: sigo / edgex-web / acme-app / explainers / media / service-api / relay
- `quiet`: true / false

`quiet` is gray, for a Space whose computer cannot be reached.

## Props mapping

| Board      | Code    | Notes                                                   |
| ---------- | ------- | ------------------------------------------------------- |
| `platform` | -       | Picks the stylesheet of the board only                  |
| `space`    | `index` | The place of the Space decides its color and its corner |
| `quiet`    | `quiet` | Its computer is offline                                 |
| `size`     | `size`  | The edge in px, 13 when left out                        |

## Tokens

- `label-blue`, `label-teal`, `label-violet`: the color of the Space
- `fg-subtle`: while `quiet`

## Accessibility

- Decorative: the name of the Space always stands beside it.

## Do not

- Do not use it for an agent or a Bot. A square is a Space, two dots wide is an agent at work, a round face is a Bot.
- Do not use its color for anything else on the page.
- Do not expect a mark that a person picked on Desktop: it is stored on that Mac only.
