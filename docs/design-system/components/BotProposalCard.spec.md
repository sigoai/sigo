---
board: BotProposalCard
---

# BotProposalCard

A Bot offers its owner another Bot, and `Create` makes it. Board [BotProposalCard](../../design/BotProposalCard.dc.html), mounted by [DeskBotChat](../../design/DeskBotChat.dc.html) and [IOSBotChat](../../design/IOSBotChat.dc.html); [decision 0241](../../design/decisions/0241-a-bot-proposes-a-bot.md), rules [answering](../../design/rules/answering.md).

## Structure

- The avatar and `Create Nova?`, with one sentence that says what the Bot is for.
- One row for each thing that `Create` sets: `Starts`, `Uses`, `Skills`, `Model`, `Computer`. `Uses` and `Skills` are left out when there is nothing to say. Only `Model` can be changed.
- `Its job`: the whole text that goes into `SOUL.md`. It comes last because it is the only part that can be long, so access is always in sight.
- `Not now`, then `Create`, the one filled button. The words for a change go in the message field below.
- Settled: one line with the avatar and `Created Nova`, which opens the new Bot.

## Variants

`platform` changes type sizes, corner radius, target height and hairlines between the rows.

## States

- `platform`: desk / ios / android
- `state`: open / onMessage / now / full / signIn / longText / outsideText / models / noModel / creating / failed / offline / created / createdElsewhere / needsSignIn / declined / replaced
- `bare`: true / false

## Props mapping

| Board      | Code                        | Notes                                                                                                                               |
| ---------- | --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `platform` | -                           | [Web and Desktop](../../../apps/web/src/ui/bot-proposal-card.tsx) and [Mobile](../../../apps/mobile/src/bots/bot-proposal-card.tsx) |
| `state`    | The `new_bot` decision card | From its payload, its answer, and the readiness of the models                                                                       |
| `bare`     | -                           | In a conversation it has no frame: it stands in the card at the bottom                                                              |
| `focused`  | The keyboard focus          | The desk shows the shortcut when `Create` is enabled                                                                                |

## Tokens

- `surface-float`, `surface-card`: the card on the desk and on the phone
- `elevation-composer`: the card on the desk
- `surface-popover`, `surface-modal`: the menu of `Model`
- `fill-primary`, `fg-on-primary`: `Create`
- `fill-regular`, `fill-strong`: the other buttons
- `line-hair`: between the rows on the phone
- `status-attention`: the new Bot needs its owner
- `danger`: it was not created
- `fg`, `fg-muted`, `fg-subtle`, `fg-disabled`: text

## Accessibility

- The `section` is named by its question. The rows are a list of terms and values.
- `Model` is a button with a menu, named with the model it has.
- Offline and a failure are a `status` and move no focus.
- Activate `Create` with a click, a tap or Enter on the focused button. On the desk, Command+Enter or Control+Enter on the card also creates the Bot.

## Do not

- Do not leave out or shorten an access level.
- Do not enable `Create` while the job is cut: `Show full text` comes first.
- Do not open the new Bot by itself after `Create`.
