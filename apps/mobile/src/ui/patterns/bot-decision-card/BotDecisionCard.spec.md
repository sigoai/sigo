---
board: BotDecisionCard
component: apps/mobile/src/ui/patterns/bot-decision-card/BotDecisionCard.tsx#BotDecisionCard
---

# BotDecisionCard (iOS)

What a Bot itself asks for, on the phone: a question, a guardrail, a turn without an answer, or something to set up. While it waits it is the top of the card at the bottom of the conversation; afterwards it is one line in the text. What a Local Task asks has cards of its own ([ReviewCard](../review-card/ReviewCard.spec.md), [AgentRequestCard](../review-card/AgentRequestCard.spec.md)). Board [BotDecisionCard](../../../../../../docs/design/BotDecisionCard.dc.html) with `bare`, `platform=ios` and `android`; on the desk it is the Web [BotDecisionCard](../../../../../web/src/ui/bot-decision-card.spec.md) with the same words. Design decisions [0053](../../../../../../docs/design/decisions/0053-mobile-bots.md), [0208](../../../../../../docs/design/decisions/0208-one-review-card-and-the-failed-question.md) and [0225](../../../../../../docs/design/decisions/0225-a-calm-bot-chat-and-two-pages.md).

## Structure

- Open: no frame of its own (`CardSurface` with `place` `bottom`). The question, one sentence, the command word for word, then the buttons. No kind, no time and no field: words go in the message field below.
- `Approve` and `Decline` share a row. Steps with longer words stand one under the other, the filled one first.
- Options are rows as wide as the card, each with all its words.
- While the keyboard is up, it is one line with the question (`FoldedQuestion`). A press puts the keyboard away.
- A question that was answered is what was said (decision [0279](../../../../../../docs/design/decisions/0279-the-phone-answers-at-once.md)): the question as a gray bubble that opens the rest of it, and the answer as a black one. Words of the owner are a message of their own, so only the question stands here. `Answered on …` stands under it when it was not here.
- Any other card, settled: one line in the text with the result and the question. It opens the card again without buttons. Cards about a task from before Local Tasks (`delivery`, and `error` that is not of a turn) always are such a line.

## Variants

- `question`: its options as rows. Words in the message field answer it as well.
- `question` with a `proposal`: a Task that somebody asked for in an Outside conversation (decision [0219](../../../../../../docs/design/decisions/0219-outside-conversations-are-read-in-bot-home.md)), as plain text: what it is, and when it is done. `Start` waits for the end of the text like `Approve` does; `Don't start` never waits.
- `card.origin`: who asked for it and where, under the title, also when it is settled. It opens that conversation.
- `guardrail`: the rule by its name, then each value that the approval uses. A long action scrolls between the title and the buttons, and `Approve` waits until its end was on the screen (decision [0265](../../../../../../docs/design/decisions/0265-a-long-request-scrolls-inside-its-card.md)). Words in the message field decline it and say what to do instead.
- `guardrail` caused by text from outside (`approvalCause`, decision 0205): fixed plain words, and `Open Settings`.
- `error` of a turn: what is in the way, the last output of the model or the message that was not finished, and `Retry`, `Use another model` or `Dismiss` (decision 0122).
- `setting`: what is to be set up, `Later` and the button that does it.
- `reconnect`, `connect`, `turnOn` (decision 0218): a connector the Bot needs. While it waits it is `ConnectorCard` in `apps/mobile/src/bots/connectors`, because signing in needs the computer. `Reconnect` opens the sign-in in the browser window of the system, or the code of GitHub in the Connectors sheet; `Turn on` needs none. `Not now` lets the Bot go on without the service. A phone has no `Connect`: the card says where to add a new service. A service whose sign-in on the computer expired has `Reconnect` there too.

## States

- `platform`: desk / ios / android
- `kind`: question / guardrail / setting / reconnect / connect / turnOn / agentQuestion / agentSeveral / agentPermission / agentGuardrail / agentTerminal / agentAnswers / proposal
- `state`: open / longOptions / longText / outsideText / note / confirm / notSent / signingIn / notSignedIn / offline / files / resolved / resolvedElsewhere / declined / stale
- `cause`: none / worktree / gaveUp / lost / model / interrupted
- `asked`: true / false
- `focused`: true / false
- `bare`: true / false

A `proposal` is a Task that the Bot proposes because someone asked for it in an **Outside conversation**; `declined` is its `Don't start`, and `files` names the images and files that came with the request, each with its whole name and its size, or why it is not there. They are handed over with `Start` and not before. `asked` puts `Asked by Mei in #eng (Telegram)` under the title of any other card, and a proposal always has it ([decision 0219](../../../../../../docs/design/decisions/0219-outside-conversations-are-read-in-bot-home.md)).

`signingIn` and `notSignedIn` exist only for `reconnect` and `connect`: the sign-in is open in the browser, or it ended without one.

## Props mapping

| Board      | Code                | Notes                                                                                                                                                                                                                                  |
| ---------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform` | —                   | `ios` or `android`, by the device; the desk card is a component of its own                                                                                                                                                             |
| `kind`     | `card.kind`         | A question with a `cause` is `error` in code; `reconnect`, `connect` and `turnOn` are `payload.ask` of `connector`                                                                                                                     |
| `state`    | `card.status`       | `pending` is `open`; `answered` is `resolved` or `resolvedElsewhere`; `expired` and `superseded` are `stale`; `longText` is a guardrail for which `reviewApproval` is not `ready`; `note` is the message field; `notSent` is `problem` |
| `cause`    | `payload.cause`     | `model` gave no answer, `interrupted` was cut off (decision 0122). The others are failures of a Task, which `FailedQuestionCard` shows. Nothing is sent again by itself                                                                |
| `asked`    | `card.origin`       | Who asked and where; other people's text, shown as it is                                                                                                                                                                               |
| `focused`  | —                   | Desktop and Web only (decision 0173): the card with the keyboard focus shows its keys                                                                                                                                                  |
| `bare`     | `place` is `bottom` | It has no other form here: a card of the Bot stands nowhere else on the phone                                                                                                                                                          |
| `place`    | -                   | Pending: the header away from the chat                                                                                                                                                                                                 |
| `item`     | `card`              | `setting` cards: `repo` or `connect`                                                                                                                                                                                                   |
| `when`     | `card.answeredAt`   | How long ago it was settled                                                                                                                                                                                                            |

## Tokens

- `surface-terminal`, `fg-terminal`: the command and the output of a program
- `fill-primary`, `fg-on-primary`: the one filled button
- `fill-regular`: other buttons, and the block of a computer that is offline
- `fill-selected`: a pressed row
- `line-hair`: between two options
- `danger`: why an answer did not leave
- `fg`, `fg-muted`, `fg-subtle`: text

## Accessibility

- Every button and row is at least 44pt (iOS) or 48dp (Android) high and is a `button` with its disabled state.
- A guardrail is named `Needs your approval: …`. A tap in the first 600 ms after the card changed is lost, because it was meant for what stood there before (rule A6).

## Do not

- Never expose the internal term `Run` as a noun in a heading or label.
- Never render swipe-to-approve or auto-submit actions on `guardrail` cards.
- Never hardcode literal hex colors or font sizes outside design tokens.
