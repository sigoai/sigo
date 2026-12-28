---
component: apps/web/src/ui/agent-request-card.tsx#AgentRequestCard
---

# AgentRequestCard (Web)

What an agent asks while it works for a Bot, when the Bot did not answer it: a question, a permission, or something that a Guardrail stopped. Board [BotDecisionCard](../../../../docs/design/BotDecisionCard.dc.html) with `kind` `agent*`, rules [answering](../../../../docs/design/rules/answering.md) A8, A19 and A24, [design decision 0208](../../../../docs/design/decisions/0208-one-review-card-and-the-failed-question.md). `DelegatedAnswers` beside it lists what the Bot did answer.

## Structure

- The surface, header and buttons of [ReviewCard](./review-card.spec.md). The header has the title of the Task, and `Guardrail` when one stopped it.
- The question as the title, then what the agent says about it as plain text, the command and the changed files word for word.
- The options as rows with all their words, one question at a time. Every row has the same `fill-faint`, and its number inside the row, at 55% while the card does not have the focus. The count goes back. Own words open a field in the card, and in a permission they decline.
- Stopped by a Guardrail: `Approve` and `Decline`, and no option of the agent. A long action is cut, and `Approve` waits until all of it was shown.
- What Sigo cannot show or press whole has no answer here, only the way to the terminal.

## Variants

`request.ask` decides how it is answered: `questions`, `approval` for what a Guardrail stopped, or `terminal`. `place` changes the header and the plain text buttons, as on ReviewCard.

## States

- `open`, sending, not sent and offline, as on ReviewCard.
- Settled: one line with the answer. `No longer needed` when it ended without an answer from this device, which Sigo cannot tell apart from an answer elsewhere.

## DelegatedAnswers

One line for each answer: `Iris answered: Yes`, since when, and what was asked. The last one is shown, and `2 earlier answers` opens the others. `Correct…` is there while the agent works, and once for each answer. After it the line says `You corrected Iris`, and `The agent does not have it yet` until it does.

## Accessibility

- The card is named `Question: <title>` or `Guardrail: <title>`.
- With the focus on the card, the number keys choose an option once the card has been there for 600 ms, and `⌘⏎` approves. A Guardrail has no number keys.
- The next question keeps the keyboard focus in the card.

## Props mapping

| Board   | Code                               | Notes                                                                         |
| ------- | ---------------------------------- | ----------------------------------------------------------------------------- |
| `kind`  | `request.ask`, `request.guardrail` | `agentAnswers` is `DelegatedAnswers`                                          |
| `state` | `request.state`                    | `note` is state of the card; `longText` follows from the length of the action |
| `place` | `place`                            | As on ReviewCard                                                              |

The view types are in `@sigo/bots/contract` (`agent-request-view.ts`), one set for Web and Mobile. `local-task-views.ts` there is the one mapping from the protocol, and `useRequestSteps` in `@sigo/bots/headless` asks the questions one by one.

## Tokens

- `surface-popover`: the card
- `surface-terminal`, `fg-terminal`: the command and the changed lines
- `status-attention`: `Guardrail`
- `fill-primary`, `fg-on-primary`: `Approve`, `Send` and a marked option
- `fill-faint`: the rows of the options
- `fill-regular`: other buttons, and a row under the pointer or with the keyboard focus
- `danger`: `Not sent`
- `fg`, `fg-muted`, `fg-subtle`: text

## Do not

- Do not read the words of an agent as Markdown, and do not make one of its options stand out.
- Do not offer the options of the agent for what a Guardrail stopped: one of them can allow more than this one time.
- Do not cut a text without a mark, and do not let anybody approve before all of it was shown.
