---
board: PhoneHome
---

# PhoneHome (Pending Implementation)

Home beside the iPad sidebar: how things are, the longest wait as one card, and everything else as rows. The phone has [PhoneTerminals](./PhoneTerminals.spec.md) instead. Board [PhoneHome](../../design/PhoneHome.dc.html), shown in [IPadSplit](../../design/IPadSplit.dc.html) and [IPadPortrait](../../design/IPadPortrait.dc.html), [design decision 0177](../../design/decisions/0177-the-phone-follows-the-same-line.md). Rules: [answering](../../design/rules/answering.md) and [phone](../../design/rules/phone.md).

## Structure

- The title says how things are: `3 things need you`, `1 result to look at` or `Nothing needs you`.
- One card: who, where and how long; the question; one line of context; the options or the actions; `Later` and `Open`.
- Sections `Next`, `Left open on <computer>`, `To look at` and `In progress`, each one list of rows. An empty section is not drawn.

## Variants

`platform` changes type sizes, corner radius (26 / 24) and target height (50 / 48).

## States

- `platform`: ios / android
- `state`: needsYou / longOptions / guardrail / terminalOnly / review / reviewOffline / reviewAnswered / reviewNotSent / nothingLeft / failure / answered / answeredElsewhere / notSent / invitation / accessRequest / explainerRequest / result / calm / offline / noConnection / swiped / long
- `handoff`: true / false

The states are those of Desktop Home. `noConnection` is the phone itself without a network: it says how old the page is and takes no answers. `review` and `failure` mount the cards of the Bot conversation, [ReviewCard](../../../apps/mobile/src/ui/patterns/review-card/ReviewCard.spec.md) and [BotDecisionCard](./BotDecisionCard.spec.md), whole and answered here ([decision 0208](../../design/decisions/0208-one-review-card-and-the-failed-question.md)). A card whose computer is offline has the first place only when nothing else waits. `handoff` shows the terminal that was open on a computer a moment ago.

## Props mapping

| Board      | Code | Notes                                                                                          |
| ---------- | ---- | ---------------------------------------------------------------------------------------------- |
| `platform` | -    | Follows the OS                                                                                 |
| `state`    | -    | Pending: what waits, its answers and the connection                                            |
| `handoff`  | -    | Pending: the last terminal in front on a computer                                              |
| `lent`     | -    | Pending (decision 0209): the line of an agent whose terminal is lent to a Bot, under `Working` |

## Tokens

- `surface-card`: the card and the lists
- `fill-strong`: options and second buttons
- `fill-primary`: the one filled button
- `status-attention`: the dot of a row that needs you, and `Guardrail`
- `danger`: `Not sent`
- `line-hair`: between rows

## Accessibility

- A row reads its name, its state and its line.
- After an answer the focus goes to the next card, and the notice with `Undo` is announced.

## Do not

- Do not give the card or a row a colored outline.
- Do not show key numbers: there is no keyboard.
- Do not let a swipe answer.
