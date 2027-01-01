---
component: apps/web/src/ui/bot-decision-card.tsx#BotDecisionCard
---

# BotDecisionCard

What a Bot itself asks for: a question, a guardrail, a turn without an answer, or something to set up. While it waits it is the top of the card at the bottom of the conversation ([message-composer](./message-composer.spec.md)); afterwards it is one line in the text. What a Local Task asks has cards of its own: `ReviewCard`, `FailedQuestionCard` and `AgentRequestCard`. Board [BotDecisionCard](../../../../docs/design/BotDecisionCard.dc.html), rules [answering](../../../../docs/design/rules/answering.md), decisions [0208](../../../../docs/design/decisions/0208-one-review-card-and-the-failed-question.md) and [0225](../../../../docs/design/decisions/0225-a-calm-bot-chat-and-two-pages.md).

## Structure

- Open: no frame of its own. The question as the title, one sentence, the command word for word, then the buttons at the right end with the filled one last. No kind, no time and no field: words go in the message field below.
- Options are rows as wide as the card, each with all its words.
- Settled: one line in the text with the result, the question, and when or on which device. It opens the card again without buttons. Cards about a task from before Local Tasks (`delivery`, and `error` that is not of a turn) always are such a line.

## Variants

- `question`: its options as rows. Words in the message field answer it as well.
- `question` with a `proposal`: a Task that somebody asked for in an Outside conversation (decision [0219](../../../../docs/design/decisions/0219-outside-conversations-are-read-in-bot-home.md)), as plain text: what it is, and when it is done. `Start` waits for the end of the text like `Approve` does; `Don't start` never waits. Its one line says from where it was asked.
- `card.origin`: who asked for it and where, under the title, also when it is settled. It opens that conversation.
- `guardrail`: the rule by its name, the command, `Decline` and `Approve`. A long action scrolls between the title and the buttons, and `Approve` waits until its end was on the screen (decision [0265](../../../../docs/design/decisions/0265-a-long-request-scrolls-inside-its-card.md)). `CardReading` scrolls it and `CardReadOn` says how many lines are left (`longText`). A new version of the card has to be read again. Words in the message field decline it and say what to do instead.
- `guardrail` caused by text from outside (`approvalCause`, decision 0205): fixed plain words, and `Open Settings` leads to `Start fresh…`.
- `error` of a turn: what is in the way, the last output of the model or the message that was not finished, and `Retry` when there is a message to send again, else `Dismiss`; `Use another model` opens the models.
- `setting`: what is to be set up, `Later` and the button that does it.

## States

- `open`: `pending`. While an answer is on its way, or the computer is offline, nothing can be pressed; `problem` says why the last answer did not leave (rule A14).
- `resolved`, `resolvedElsewhere`: answered here, or on another device.
- `stale`: `No longer needed`, with why when the computer says it.

## Props mapping

| Board     | Code                             | Notes                                                                       |
| --------- | -------------------------------- | --------------------------------------------------------------------------- |
| `kind`    | `card.kind`                      | The words of an `error` are `turnErrorWords` of `@sigo/bots/contract`       |
| `state`   | `card.status`, `offlineComputer` | A settled card is a `SettledLine` (`decisionCardLine`), the same on a phone |
| `focused` | `keys`                           | False while a message is written: a digit belongs to it                     |

## Tokens

- `surface-terminal`, `fg-terminal`: the command and the output of a program
- `fill-primary`, `fg-on-primary`: the one filled button
- `fill-regular`, `fill-strong`: the other buttons
- `fill-faint`: the block of a computer that is offline
- `danger`: why an answer did not leave
- `line-hair`: between two options
- `fg`, `fg-muted`, `fg-subtle`: text

## Accessibility

- The `section` is named by its question; a guardrail as `Needs your approval: …`. The page puts the focus on it when it opens because it needs you (rule A16).
- `Approve` takes a click or `⌘⏎` on the card with the focus, never a bare `⏎`. A digit chooses an option.

## Do not

- Do not expose the internal word `Run` as a user-facing noun.
- Do not approve on bare `⏎`, and do not let anybody approve before all of a long command was shown.
- Do not cut the command, an option or the question without a mark.
