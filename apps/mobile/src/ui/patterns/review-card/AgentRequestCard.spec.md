---
component: apps/mobile/src/ui/patterns/review-card/AgentRequestCard.tsx#AgentRequestCard
---

# AgentRequestCard (Mobile)

What an agent asks while it works for a Bot, when the Bot did not answer it: a question, a permission, or something that a Guardrail stopped. Board [BotDecisionCard](../../../../../../docs/design/BotDecisionCard.dc.html) with `kind` `agent*`, rules [answering](../../../../../../docs/design/rules/answering.md) A8, A19 and A24, design decisions [0208](../../../../../../docs/design/decisions/0208-one-review-card-and-the-failed-question.md) and [0225](../../../../../../docs/design/decisions/0225-a-calm-bot-chat-and-two-pages.md). `DelegatedAnswers` beside it lists what the Bot did answer.

## Structure

- In the conversation it is the top of the card at the bottom: the mark of the agent and its Task, the question, one sentence, the command and the changed files word for word. No time and no field: words go in the message field, and in a permission they decline.
- On Home it has the surface, header, buttons and field of [ReviewCard](./ReviewCard.spec.md).
- The options as rows with all their words, one question at a time. The count goes back.
- Stopped by a Guardrail: `Approve` and `Decline`, and no option of the agent. A long action scrolls between the title and the buttons, and `Approve` waits until its end was on the screen (decision [0265](../../../../../../docs/design/decisions/0265-a-long-request-scrolls-inside-its-card.md)).
- What Sigo cannot show or press whole has no answer here, only the way to the terminal.
- On Home a Guardrail shows no command and has only `Review`, which opens the conversation.

## Variants

`request.ask` decides how it is answered: `questions`, `approval` for what a Guardrail stopped, or `terminal`. `place` changes the header and the plain text buttons, as on ReviewCard.

## States

- `open`, sending, not sent and offline, as on ReviewCard.
- Settled: one line with the answer. `No longer needed` when it ended without an answer from this device, which Sigo cannot tell apart from an answer elsewhere.

## DelegatedAnswers

One line for each answer: `Iris answered: Yes`, since when, what was asked, and why the Bot answered so. The last one is shown, and `2 earlier answers` opens the others. `Correct…` is there while the agent works, and once for each answer. After it the line says `You corrected Iris`, and `The agent does not have it yet` until it does.

## Accessibility

- The card is named `Question: <title>` or `Guardrail: <title>`.
- A new card or question takes no tap for 600 ms, so a tap meant for what was there before is lost.

## Props mapping

| Board   | Code                               | Notes                                                                                                                |
| ------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `kind`  | `request.ask`, `request.guardrail` | `agentAnswers` is `DelegatedAnswers`                                                                                 |
| `state` | `request.state`                    | `note` is `steps`, held by the message field, or state of the card; `longText` follows from the length of the action |
| `place` | `place`                            | `bottom` or `home`                                                                                                   |

The view types are in `@sigo/bots/contract` (`agent-request-view.ts`), one set for Web and Mobile. `local-task-views.ts` there is the one mapping from the protocol, and `useRequestSteps` in `@sigo/bots/headless` asks the questions one by one.

## Tokens

- `surface-card`: the card
- `surface-terminal`, `fg-terminal`: the command and the changed lines
- `status-attention`: `Guardrail`
- `fill-primary`, `fg-on-primary`: `Approve`, `Send` and a marked option
- `fill-key`: other buttons
- `danger`: `Not sent`
- `fg`, `fg-muted`, `fg-subtle`: text

## Do not

- Do not read the words of an agent as Markdown, and do not make one of its options stand out.
- Do not offer the options of the agent for what a Guardrail stopped: one of them can allow more than this one time.
- Do not cut a text without a mark, and do not let anybody approve before all of it was shown.
