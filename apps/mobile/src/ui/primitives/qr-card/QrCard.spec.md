---
component: apps/mobile/src/ui/primitives/qr-card/QrCard.tsx#QrCard
---

# QrCard

Text as a code for the camera of another device: the address of a computer, and the chat with a Bot in Telegram or Lark. Board [IOSBotChatApps](../../../../../../docs/design/IOSBotChatApps.dc.html), design decision [0226](../../../../../../docs/design/decisions/0226-lark-as-a-chat-app.md).

## Structure

- A white card with the code inside a quiet zone, and an optional icon on a white ring in its center.

## Variants

- `size=sm`: code 92, quiet zone 8. Beside a text, where another way on stands above it.
- `size=md`: code 140, quiet zone 15. The usual one.
- `size=lg`: code 196, quiet zone 12. Alone on a card that is shared.

## States

None.

## Props mapping

No board state attributes; code entry points are listed below.

| Slot    | Code    | Notes                                                                |
| ------- | ------- | -------------------------------------------------------------------- |
| Content | `value` | Encoded as it is, never shortened                                    |
| Size    | `size`  | `md` by default                                                      |
| Icon    | `logo`  | At most about 5% of the code, since error correction is level M only |

## Tokens

- `radius-card`: the corners of the card

The colors are fixed, because a scanner needs near-black on white in every theme.

## Accessibility

Hidden from screen readers. The text or the button beside it says the same.

## Do not

- Do not turn the colors around in the dark theme.
- Do not make the code the only way on: nobody can scan their own screen.

## Deviations

None.
