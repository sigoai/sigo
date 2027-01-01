---
board: BotDecisionCard
---

# BotDecisionCard

What a Bot asks for, in its conversation on the desk and on the phone: a question, a guardrail or a setting. A result to review is [ReviewCard](../../../apps/web/src/ui/review-card.spec.md). Only the owner sees that conversation. It is the card of Home: the same order, words and buttons wherever it is shown. Board [BotDecisionCard](../../design/BotDecisionCard.dc.html), rules [answering](../../design/rules/answering.md), design decisions [0050](../../design/decisions/0050-bot-chat-and-cards.md), [0173](../../design/decisions/0173-answers-that-cannot-go-wrong.md), [0208](../../design/decisions/0208-one-review-card-and-the-failed-question.md) and [0225](../../design/decisions/0225-a-calm-bot-chat-and-two-pages.md).

In code the board is several components, on Web and on the phone: `BotDecisionCard` for what the Bot itself asks, `FailedQuestionCard` for a question with a cause, `AgentRequestCard` and `DelegatedAnswers` for the kinds `agent*`, and `ConnectorCard`. In a conversation all of them are `bare`; only over the page (`needsYou`) and on Home do they have a surface of their own.

## Structure

- One surface, nothing boxed inside it but the action or the program's own words: Desktop `surface-float`, `radius-panel`, `elevation-composer`, padding 18 / 22 / 16, at most 680px; iOS `surface-card`, radius 26, padding 16 / 18 / 18.
- Header, 12 / 16: `Guardrail` or `Failed`, then the Task it belongs to, and since when. In a chat, who asks is already on the screen; away from it the Bot's mark and name come first (rule A1).
- Title: the question or the result, 18 / 26 (iOS 20 / 26) 600. One sentence under it, `fg-muted`.
- Guardrail: the command word for word on `surface-terminal`, then the known facts. A long text scrolls between the title and the buttons, and `Approve` waits until its end was on the screen (`38 more lines` goes there).
- Failure: what failed as a question, what was tried and what was not touched, the words of Git, the agent or the model as they are, then the next steps. The first step is filled, a step that ends in `…` opens a field in the card, and `Cancel Task…` asks once in the card.
- Computer offline: a quiet block above the buttons, and no button works.
- Buttons at the left, the filled one first; `Open terminal` or `Later` as plain text at the right. iOS: full-width 50pt capsules in the same order.
- `Decline with note…` opens a field in the card, and the buttons become `Decline` and `Cancel`.
- In the card at the bottom of a conversation (`bare`): the mark of the agent and its Task, the question, one sentence, the command, then the buttons at the right end with the filled one last. No field, no time, no program output, and `Open terminal` only for `agentTerminal`. A failure has what the Bot can do about it as rows.
- Settled: one line in the conversation with the answer, the question, and where and when. It opens the card again without buttons.

## Variants

`platform` changes type sizes, corner radius, target height and the direction of the buttons.

- `reconnect`, `connect`, `turnOn` (decision 0218): a connector the Bot needs. The head has the mark and name of the service instead of a kind. `Reconnect` and `Connect` open the sign-in in the browser; `Turn on` needs none. `Not now` lets the Bot go on without the service.

## States

- `platform`: desk / ios / android
- `kind`: question / guardrail / setting / reconnect / connect / turnOn / agentQuestion / agentSeveral / agentPermission / agentGuardrail / agentTerminal / agentAnswers / proposal
- `state`: open / longOptions / longText / outsideText / note / confirm / notSent / signingIn / notSignedIn / offline / files / resolved / resolvedElsewhere / declined / stale
- `cause`: none / worktree / gaveUp / lost / model / interrupted
- `asked`: true / false
- `focused`: true / false
- `bare`: true / false

A `proposal` is a Task that the Bot proposes because someone asked for it in an **Outside conversation**; `declined` is its `Don't start`, and `files` names the images and files that came with the request, each with its whole name and its size, or why it is not there. They are handed over with `Start` and not before. `asked` puts `Asked by Mei in #eng (Telegram)` under the title of any other card, and a proposal always has it ([decision 0219](../../design/decisions/0219-outside-conversations-are-read-in-bot-home.md)).

`cause` belongs to a question and makes it a failure: `worktree`, `gaveUp` and `lost` are about a Task, `model` and `interrupted` about an answer of the Bot. `confirm` and `offline` belong to the first three. `longOptions` belongs to a question without a cause, `longText` to a guardrail.

`signingIn` and `notSignedIn` exist only for `reconnect` and `connect`: the sign-in is open in the browser, or it ended without one.

## Props mapping

| Board      | Code                                     | Notes                                                                                                                                                                                                                                                               |
| ---------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform` | -                                        | Separate Web and Mobile components                                                                                                                                                                                                                                  |
| `kind`     | `card.kind`                              | A failure of an answer is `error` in code. `delivery` is only a settled line of the time before Local Tasks                                                                                                                                                         |
| `state`    | `card.status`                            | `pending` is `open`; `answered` is `resolved` or `resolvedElsewhere`; `expired` and `superseded` are `stale`; `longText` is a guardrail for which `reviewApproval` is not `ready`; `note` is the message field in a conversation, and a field of the card elsewhere |
| `cause`    | `payload.cause`, or `FailedQuestionView` | `model` and `interrupted` are cards of the conversation (decision 0122); the others are questions of a Local Task (`FailedQuestionCard`). Nothing is sent again by itself                                                                                           |
| `asked`    | `card.origin`                            | Who asked and where; other people's text, shown as it is                                                                                                                                                                                                            |
| `focused`  | -                                        | Desktop and Web only (decision 0173): the card with the keyboard focus shows its keys                                                                                                                                                                               |
| `bare`     | `place` is `bottom`                      | The card without its own frame, in the one card at the bottom of the conversation, above the message field (decision 0225)                                                                                                                                          |
| `place`    | -                                        | `chat`, `needsYou` or `home`: where it is shown. Only the header and the plain text buttons differ                                                                                                                                                                  |
| `item`     | `card`                                   | `setting` cards: `repo` or `connect`                                                                                                                                                                                                                                |
| `when`     | `card.answeredAt`                        | How long ago it was settled                                                                                                                                                                                                                                         |

## Tokens

- `surface-float`, `surface-card`: the card on Desktop and iOS
- `elevation-composer`: Desktop card
- `line-focus`: the card or field with the keyboard focus
- `surface-terminal`, `fg-terminal`: the command and a program's output
- `fill-primary`, `fg-on-primary`: the one filled button
- `fill-regular`, `fill-strong`: other buttons, on iOS also options
- `fill-faint`, `fill-regular`: the note field, the offline block
- `status-attention`: `Guardrail`
- `danger`, `fg-on-danger`: `Failed`, `Not sent`, and the button that cancels a Task
- `fg`, `fg-muted`, `fg-subtle`: text

## Accessibility

- The `section` is named by its kind and question. A failure is named `Question, failed`.
- `Approve` takes a click or `⌘⏎`, never a bare `⏎`; only the card with the focus shows the keys (rules A6 to A8).
- Options are a group named `Options`; all look the same (rule A5).

## Do not

- Do not give the card a colored outline or put boxes inside it.
- Do not cut the command, an option or the question.
- Do not repeat that a preview is encrypted.
- Do not send anything again without a press.
