---
board: BotMessage
component: apps/mobile/src/ui/patterns/bot-message/BotMessage.tsx#BotMessage
---

# BotMessage (iOS and Android)

What the owner wrote to a Bot, and what became of it. Board [BotMessage](../../../../../../docs/design/BotMessage.dc.html), [decision 0277](../../../../../../docs/design/decisions/0277-every-message-to-a-bot-has-an-outcome.md); every word is in the [rules](../../../../../../docs/design/rules/words-and-marks.md#messages-to-a-bot). The states and the words come from `messageLook` in `@sigo/bots/contract`, the same for every client. `BotOwnerMessage` puts the attachments and the source around it.

## Structure

- The bubble, at the right: 15 / 24 (iOS 17 / 25, Android 16 / 24), 10px 16px inside, `radius-bubble` (phone 22). With the Bot it is `fill-regular`, on the phone `fill-primary` with `fg-on-primary`. Not with the Bot yet: no ground, a 1px line in `line-control` inside, text in `fg`.
- The line, 4px under it (phone 6): 13 / 18 in `fg-muted`, at the right. Only `Not sent.` and `No answer.` are `danger`. It wraps before its buttons do. It is a `status`.
- The buttons after it: 500, 24px high (phone 15 / 20 with 44pt, Android 48dp, to press). The way on is `fg`; `Edit` and `Cancel` are `fg-muted`.
- The name of another conversation in the line is underlined and opens it.

On the phone the bubble flies to its place when it is sent ([decision 0279](../../../../../../docs/design/decisions/0279-the-phone-answers-at-once.md)): `id` names the flight that ends here, and the bubble is not seen until it has landed.

## Variants

`platform` changes type, colors of the filled bubble and targets. `width` only shows how the line wraps.

## Tokens

- `fill-regular`
- `fill-primary`
- `fg-on-primary`
- `line-control`
- `radius-bubble`
- `radius-row`
- `fill-hover`
- `fg`
- `fg-muted`
- `danger`

## States

- `platform`: desk / ios / android
- `state`: sent / seen / next / limit / signIn / model / paused / offline / noConnection / time / turn / turns / room / earlier / earlierPointed / editing / canceled / notSent / noAnswer
- `width`: wide / narrow

In code: all but `turn`, which does not happen (decision 0277, Not covered). A message that got no reply waits without `Edit` and `Cancel` until the computer was read and does not have it: it may have arrived.

`earlier` is one of several that wait: only the newest has the line. `earlierPointed` has `Edit` and `Cancel` at its side, under the pointer and with the focus; the phone has a menu instead, with `Copy` and what the message can still take.

## Accessibility

- The line is a `status`, so a change is read once; a new reason replaces the old one in the same element.
- The look of the bubble never stands alone: an outlined bubble has its reason in words, and an earlier one of several says `Waits` in its label.
- `Edit`, `Cancel` and the way on are buttons in this order, reached with Tab after the message. Under the pointer and with the focus the same two appear beside an earlier message.
- After `Cancel` the focus goes to `Undo`; after `Edit` to the message field.

## Do not

- Do not say that all is well: no ticks, no `Sent`, no clock.
- Do not repeat in the card at the bottom what the line says.
- Do not put a ground or a colored bar behind the line.

## Props mapping

| Board      | Code             | Notes                                                                |
| ---------- | ---------------- | -------------------------------------------------------------------- |
| `state`    | `look`           | `BotMessageDelivery`, turned into a look and a line by `messageLook` |
| `words`    | `children`       | Also the reply that a message quotes                                 |
| `device`   | `look.line.text` | The device that keeps it                                             |
| `computer` | `look.line.text` | The name of the computer                                             |
| `platform` | -                | Separate Web and Mobile components                                   |
| `width`    | -                | Board only: shows how the line wraps                                 |
| `bare`     | -                | Board only: the conversation has the ground and the margins          |
