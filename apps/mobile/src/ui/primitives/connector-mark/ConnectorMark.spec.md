---
component: apps/mobile/src/ui/primitives/connector-mark/ConnectorMark.tsx#ConnectorMark
---

# ConnectorMark

The mark of a service that a Bot can use: rows of the Connectors sheet and the head of a connector card. Board [ConnectorMark](../../../../../../docs/design/ConnectorMark.dc.html), design decision [0218](../../../../../../docs/design/decisions/0218-connectors.md).

## Structure

- One SVG path in one color, with the view box of the vendor's file, else a plug drawn with a 1.9 stroke. No tile.

## Variants

None. iOS and Android draw the same marks.

## States

- `platform`: ios / android
- `of`: github / linear / sentry / notion / vercel / cloudflare / url
- `quiet`: true / false

## Props mapping

| Board      | Code    | Notes                                                  |
| ---------- | ------- | ------------------------------------------------------ |
| `platform` | -       | Taken from the theme.                                  |
| `of`       | `mark`  | The `mark` of the catalog entry; `url` is `undefined`. |
| `quiet`    | `quiet` | Its computer cannot be reached.                        |
| `size`     | `size`  | 24 without one.                                        |

## Tokens

- `fg`: the mark
- `fg-subtle`: the quiet mark

## Accessibility

- Decoration (`accessible={false}`): the name of the service always stands beside it.

## Do not

- Do not put it on a tile or give it the color of the brand.
- Do not show a state with it; the state is written under the name.
