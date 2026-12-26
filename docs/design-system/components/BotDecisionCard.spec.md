---
board: BotDecisionCard
---

# BotDecisionCard (Pending Implementation)

A result of a Bot that waits for a yes, in its conversation on the desk and on the phone. Only the owner sees that conversation; what a delivery looks like to others is in the Task (DeskTaskDetail). It is the card of Home: the same order, words and buttons wherever it is shown. Board [BotDecisionCard](../../design/BotDecisionCard.dc.html), rules [answering](../../design/rules/answering.md), design decisions [0050](../../design/decisions/0050-bot-chat-and-cards.md), [0067](../../design/decisions/0067-delivery-and-review.md) and [0173](../../design/decisions/0173-answers-that-cannot-go-wrong.md).

## Structure

- One surface, nothing boxed inside it but the action or the program's own words: Desktop `surface-float`, `radius-panel`, `elevation-composer`, padding 18 / 22 / 16, at most 680px; iOS `surface-card`, radius 26, padding 16 / 18 / 18.
- Header, 12 / 16: which Task it belongs to, and since when. Who asks and where are already on the screen (rule A1).
- Title: the result, 18 / 26 (iOS 20 / 26) 600. One sentence under it, `fg-muted`.
- Delivery, in the order it is judged: what was asked, each line with its proof, and first what nobody has checked with the button that checks it; the pictures; the changes as one row; what `Accept` does.
- Buttons at the left, the filled one first; `Open terminal` or `Later` as plain text at the right. iOS: full-width 50pt capsules in the same order.
- `Request changes…` opens a field in the card, and the buttons become `Request changes` and `Cancel`.
- Settled: one line in the conversation with the answer, the question, and where and when. It opens the card again without buttons.

## Variants

`platform` changes type sizes, corner radius, target height and the direction of the buttons.

## States

- `platform`: desk / ios / android
- `state`: open / note / notSent / resolved / resolvedElsewhere / stale
- `preview`: ready / unavailable
- `focused`: true / false

The board has only the delivery since decision 0205. The code still has the variants `question`, `guardrail`, `error` and `setting`; they leave with the first step of ADR-0103.

## Props mapping

| Board      | Code                        | Notes                                                                                                                                               |
| ---------- | --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform` | —                           | Separate Web and Mobile components                                                                                                                  |
| `state`    | `card.status`               | `pending` is `open`; `answered` is `resolved` or `resolvedElsewhere`; `expired` and `superseded` are `stale`; `note` and `notSent` have no code yet |
| `preview`  | `card.payload.previewState` | `unavailable` when there is nothing to open; a sleeping Cloud computer wakes when `Open preview` is pressed                                         |
| `focused`  | —                           | Desktop and Web only (decision 0173): the card with the keyboard focus shows its keys                                                               |
| `when`     | `card.answeredAt`           | How long ago it was settled                                                                                                                         |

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
