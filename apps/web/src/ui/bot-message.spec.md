---
board: BotMessage
component: apps/web/src/ui/bot-message.tsx#BotMessage
---

# BotMessage

What the owner wrote to a Bot, and what became of it. Board [BotMessage](../../../../docs/design/BotMessage.dc.html), [decision 0272](../../../../docs/design/decisions/0272-every-message-to-a-bot-has-an-outcome.md); every word is in the [rules](../../../../docs/design/rules/words-and-marks.md#messages-to-a-bot). The states and the words come from `messageLook` in `@sigo/bots/contract`, the same for every client. `BotUserMessage` puts the attachments and the source around it. Desktop shows this component in its Web surface.

## Structure

- The bubble, at the right: 15 / 24 (iOS 17 / 25, Android 16 / 24), 10px 16px inside, `radius-bubble` (phone 22). With the Bot it is `fill-regular`, on the phone `fill-primary` with `fg-on-primary`. Not with the Bot yet: no ground, a 1px line in `line-control` inside, text in `fg`.
- The line, 4px under it (phone 6): 13 / 18 in `fg-muted`, at the right. Only `Not sent.` and `No answer.` are `danger`. It wraps before its buttons do. It is a `status`.
- The buttons after it: 500, 24px high (phone 15 / 20 with 44pt, Android 48dp, to press). The way on is `fg`; `Edit` and `Cancel` are `fg-muted`.
- The name of another conversation in the line is underlined and opens it.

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

In code: `sent`, `seen`, `notSent`, `noAnswer`, `next` without `Edit` and `Cancel` (SIGO-1582), and `offline` without `Kept on ...`, `Edit` and `Cancel`, because nothing sends a message again by itself before SIGO-1583. A message that got no reply has only `Try again` until the computer was read and does not have it: it may have arrived. SIGO-1582, 1583, 1584 and 1572 add the others.

`earlier` is one of several that wait: only the newest has the line. `earlierPointed` has `Edit` and `Cancel` at its side, under the pointer and with the focus; the phone has a menu instead.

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
| `device`   | -                | Comes with SIGO-1583                                                 |
| `computer` | `look.line.text` | The name of the computer                                             |
| `platform` | -                | Separate Web and Mobile components                                   |
| `width`    | -                | Board only: shows how the line wraps                                 |
| `bare`     | -                | Board only: the conversation has the ground and the margins          |
