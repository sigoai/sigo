---
board: ModelNeededCard
---

# ModelNeededCard (Pending Implementation)

Why a Bot cannot answer now, above its message field. Board [ModelNeededCard](../../design/ModelNeededCard.dc.html), mounted by [DeskBotChat](../../design/DeskBotChat.dc.html) and [DeskBotNew](../../design/DeskBotNew.dc.html); [ADR-0046](../../adr/0046-feature-plans-own-models-and-one-billing-channel.md) and [ADR-0057](../../adr/0057-bots-answer-only-with-a-real-model.md). Rule M7 in [main window](../../design/rules/main-window.md).

## Structure

- The upper part of the card at the bottom of the conversation, above the message field, without a ground of its own, padding 16 / 18: one bold sentence with what happened, one line with what it means for the Bot, then the buttons. The one that fixes it is first and filled, but nothing is filled when the Bot goes on by itself.
- No icon and no tint. The message a person has written stays in the field below; Send is quiet until the Bot can answer.
- It goes away by itself when the agent works again, and the Bot goes on.

## Variants

Every kind is about the agent that a Bot works with (decision 0205). The code still calls `noAgent` `noModel`, and still has `keyRejected` and `outOfCredit` for API keys; they leave with the first step of ADR-0103.

## States

- `kind`: noAgent / notInstalled / installing / signIn / limitReached

## Props mapping

| Board  | Code                                   | Notes                         |
| ------ | -------------------------------------- | ----------------------------- |
| `kind` | Model readiness, `code` of the failure | `installing` has no code yet  |
| `bot`  | `bot.name`                             | The Bot the sentence is about |

## Tokens

- `fill-primary`, `fg-on-primary`: the button that fixes it
- `fill-regular`: the other button, and the first one while it works
- `fg`, `fg-muted`, `fg-disabled`: text

## Accessibility

- `role="status"`: the reason is announced once, when it appears.
- A button that works is `aria-busy` and keeps its size.

## Do not

- Do not lead to a Sigo plan: it holds no model use.
- Do not show a command to run; Sigo installs and opens the sign-in itself.
- Do not switch to another model without a press.
