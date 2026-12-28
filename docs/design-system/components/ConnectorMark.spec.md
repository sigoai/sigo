---
board: ConnectorMark
---

# ConnectorMark (Pending Implementation)

The mark of a service a Bot can use, the same in Bot settings, the catalog, Settings and a card in the conversation. Board [ConnectorMark](../../design/ConnectorMark.dc.html), [design decision 0218](../../design/decisions/0218-connectors.md). Web has a part of it in [BrandMark](../../../apps/web/src/ui/brand-marks.spec.md), without Notion, Vercel and Cloudflare. Move next to the component and add `component:` once implemented.

## Structure

- A square of `size` (14 in the head of a card, 16 in a Desktop row, 24 in a dialog and a phone row) without a background.
- Inside it the service's own mark in one color, or a plug for a server added by URL.

## Variants

`platform` only picks the stylesheet; the drawing is the same.

## States

- `platform`: desk / ios / android
- `of`: github / linear / sentry / notion / vercel / cloudflare / url
- `quiet`: true / false

`quiet` is a connection whose computer is offline, or that this Bot does not use.

## Props mapping

| Board      | Code | Notes                                      |
| ---------- | ---- | ------------------------------------------ |
| `platform` | -    | Follows the shell                          |
| `of`       | -    | Pending: the mark named by a catalog entry |
| `quiet`    | -    | Pending                                    |
| `size`     | -    | Pending: 14, 16 or 24                      |

## Tokens

- `fg`: the mark
- `fg-subtle`: a quiet mark

## Accessibility

- Hidden from screen readers. The name of the service is always written beside it.

## Do not

- Do not use a brand color or put a tile behind it.
- Do not load an icon from a server the owner added.
