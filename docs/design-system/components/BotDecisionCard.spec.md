---
board: BotDecisionCard
---

# BotDecisionCard (Pending Implementation)

What a Bot asks for, in its conversation on the desk and on the phone. Only the owner sees that conversation; what a delivery looks like to others is in the Task (DeskTaskDetail). It is the card of Home: the same order, words and buttons wherever it is shown. Board [BotDecisionCard](../../design/BotDecisionCard.dc.html), rules [answering](../../design/rules/answering.md), design decisions [0050](../../design/decisions/0050-bot-chat-and-cards.md), [0067](../../design/decisions/0067-delivery-and-review.md) and [0173](../../design/decisions/0173-answers-that-cannot-go-wrong.md).

## Structure

- One surface, nothing boxed inside it but the action or the program's own words: Desktop `surface-float`, `radius-panel`, `elevation-composer`, padding 18 / 22 / 16, at most 680px; iOS `surface-card`, radius 26, padding 16 / 18 / 18.
- Header, 12 / 16: `Guardrail` or `Error`, or what it belongs to, and since when. Who asks and where are already on the screen (rule A1).
- Title: the question or the result, 18 / 26 (iOS 20 / 26) 600. One sentence under it, `fg-muted`.
- Guardrail: the command word for word on `surface-terminal`, then the known facts. Text over 12 lines or 600 characters is cut with a mark, and `Approve` waits until `Show full text` was pressed.
- Delivery, in the order it is judged: what was asked, each line with its proof, and first what nobody has checked with the button that checks it; the pictures; the changes as one row; what `Accept` does.
- Buttons at the left, the filled one first; `Open terminal` or `Later` as plain text at the right. iOS: full-width 50pt capsules in the same order.
- `Decline with note…` and `Request changes…` open a field in the card, and the buttons become `Decline` or `Request changes`, and `Cancel`.
- Settled: one line in the conversation with the answer, the question, and where and when. It opens the card again without buttons.

## Variants

`platform` changes type sizes, corner radius, target height and the direction of the buttons.

- `reconnect`, `connect`, `turnOn` (decision 0209, no code yet): a connector the Bot needs. The head has the mark and name of the service instead of a kind. `Reconnect` and `Connect` open the sign-in in the browser; `Turn on` needs none. `Not now` lets the Bot go on without the service.

## States

- `platform`: desk / ios / android
- `kind`: question / guardrail / delivery / failed / setting / reconnect / connect / turnOn
- `state`: open / longOptions / longText / outsideText / note / notSent / signingIn / notSignedIn / resolved / resolvedElsewhere / stale
- `preview`: ready / unavailable
- `cause`: task / model / interrupted
- `focused`: true / false

`longOptions` belongs to a question, `longText` to a guardrail; `note` and `notSent` to a guardrail or a delivery. `preview` matters on a delivery only, `cause` on a failure only.

`signingIn` and `notSignedIn` exist only for `reconnect` and `connect`: the sign-in is open in the browser, or it ended without one.

## Props mapping

| Board      | Code                        | Notes                                                                                                                                                                                                                                   |
| ---------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform` | —                           | Separate Web and Mobile components                                                                                                                                                                                                      |
| `kind`     | `card.kind`                 | `failed` is `error` in code                                                                                                                                                                                                             |
| `state`    | `card.status`               | `pending` is `open`; `answered` is `resolved` or `resolvedElsewhere`; `expired` and `superseded` are `stale`; `longText` is a guardrail for which `reviewApproval` is not `ready`; `longOptions`, `note` and `notSent` have no code yet |
| `preview`  | `card.payload.previewState` | `unavailable` when there is nothing to open; a sleeping Cloud computer wakes when `Open preview` is pressed                                                                                                                             |
| `cause`    | `payload.cause`             | Only on `failed` (decision 0122): `task` gave up, `model` gave no answer, `interrupted` was cut off. Nothing is sent again by itself                                                                                                    |
| `focused`  | —                           | Desktop and Web only (decision 0173): the card with the keyboard focus shows its keys                                                                                                                                                   |
| `item`     | `card`                      | `setting` cards: `repo` or `connect`                                                                                                                                                                                                    |
| `when`     | `card.answeredAt`           | How long ago it was settled                                                                                                                                                                                                             |

## Tokens

- `surface-float`, `surface-card`: the card on Desktop and iOS
- `elevation-composer`: Desktop card
- `line-focus`: the card or field with the keyboard focus
- `surface-terminal`, `fg-terminal`: the command and a program's output
- `fill-primary`, `fg-on-primary`: the one filled button
- `fill-regular`, `fill-strong`: other buttons, on iOS also options
- `fill-faint`, `fill-regular`: the note field, pictures
- `status-attention`: `Guardrail`
- `status-done`: the check of a proven line
- `danger`: `Error`, `Not sent`
- `fg-diff-added`, `fg-diff-removed`: counts of the changes
- `fg`, `fg-muted`, `fg-subtle`: text

## Accessibility

- The `section` is named by its kind and question. Marks say `Checked` or `Not checked`.
- `Approve` and `Accept` take a click or `⌘⏎`, never a bare `⏎`; only the card with the focus shows the keys (rules A6 to A8).
- Options are a group named `Options`; all look the same (rule A5).

## Do not

- Do not give the card a colored outline or put boxes inside it.
- Do not cut the command, an option or the question.
- Do not repeat that a preview is encrypted.
- Do not send anything again without a press.
