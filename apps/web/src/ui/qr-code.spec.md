---
component: apps/web/src/ui/qr-code.tsx#QrCode
---

# QrCode

A link as a code for the camera of a phone: pairing a phone, and the chat with a Bot in Telegram or Lark. Boards [DeskBotChatApps](../../../../docs/design/DeskBotChatApps.dc.html) and [WebBotChatApps](../../../../docs/design/WebBotChatApps.dc.html), design decision [0226](../../../../docs/design/decisions/0226-lark-as-a-chat-app.md).

## Structure

- A white tile with a hairline ring, and one black square for each dark module, with error correction level M.

## Variants

- The usual one, `size-qr-code` with a 14 padding and `rounded-card`, is the way on.
- `compact`, 132 with a 10 padding and `rounded-inner`, stands beside other content that leads to the same place.

## States

None. A code that is not there yet is drawn by whoever shows it.

## Props mapping

No board state attributes; code entry points are listed below.

| Slot    | Code      | Notes                                    |
| ------- | --------- | ---------------------------------------- |
| Content | `link`    | Encoded as it is                         |
| Name    | `label`   | What the code opens, for a screen reader |
| Size    | `compact` | `false` by default                       |

## Tokens

- `line-hair`: the ring

## Accessibility

One image (`role="img"`) with `label` as its name. The same link is always there to press as well, since nobody can scan the screen of the device in their hand.

## Do not

- Do not turn the colors around in the dark theme: a scanner needs dark modules on white.
- Do not make it smaller than `compact`.

## Deviations

None.
