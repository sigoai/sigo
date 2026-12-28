---
board: ConnectorMark
component: apps/web/src/ui/connector-mark.tsx#ConnectorMark
---

# ConnectorMark

The mark of a service in Connectors: rows of Bot settings, the catalog and the head of a sign-in. Board [ConnectorMark](../../../../docs/design/ConnectorMark.dc.html), design decision [0218](../../../../docs/design/decisions/0218-connectors.md).

## Structure

- A `BrandMark` when the catalog names a mark that Web has, else a plug drawn with a 1.9 stroke. No tile, no brand color.
- `size-4` in a row; `size-5` in the catalog and `size-7` over a sign-in through `className`.

## Variants

None on Web; iOS and Android draw the same marks in their own components.

## States

- `platform`: desk / ios / android
- `of`: github / linear / sentry / notion / vercel / cloudflare / url
- `quiet`: true / false

`quiet` is a connection that the Bot does not use, or whose computer is offline.

## Props mapping

| Board      | Code        | Notes                                                  |
| ---------- | ----------- | ------------------------------------------------------ |
| `platform` | -           | This component is the `desk` one.                      |
| `of`       | `mark`      | The `mark` of the catalog entry; `url` is `undefined`. |
| `quiet`    | `quiet`     | Same name.                                             |
| `size`     | `className` | A size class, `size-4` without one.                    |

## Tokens

- `fg`: the mark
- `fg-subtle`: the quiet mark

## Accessibility

Decorative (`aria-hidden="true"`): the name of the service always stands beside it.

## Do not

- Do not put it on a tile or give it the color of the brand.
- Do not show a state with it; the state is written under the name.

## Deviations

- The catalog gives Cloudflare the plug, because its logo needs written permission ([0218](../../../../docs/design/decisions/0218-connectors.md)). The component still has the mark of the board.
