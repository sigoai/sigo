---
component: apps/web/src/ui/agent-request-card.tsx#AgentRequestCard
---

# AgentRequestCard (Web)

What an agent asks while it works for a Bot, when the Bot did not answer it: a question, a permission, or something that a Guardrail stopped. Board [BotDecisionCard](../../../../docs/design/BotDecisionCard.dc.html) with `kind` `agent*`, rules [answering](../../../../docs/design/rules/answering.md) A8, A19 and A24, [design decision 0208](../../../../docs/design/decisions/0208-one-review-card-and-the-failed-question.md). `DelegatedAnswers` beside it lists what the Bot did answer.

## Structure

- In the conversation it is the top of the card at the bottom, above the message field: the mark of the agent and its Task, the question, one sentence (why the Bot passed it on, or the Guardrail), the command and the changed files word for word. No time and no field: words go in the message field, and in a permission they decline.
- Away from it, over the page from `Needs you` and on the phone's Home, it has the surface, header and field of [ReviewCard](./review-card.spec.md).
- The options as rows with all their words, one question at a time. The count goes back. The number stands before the words, at 55% while the card does not have the focus.
- Stopped by a Guardrail: `Decline` and `Approve`, and no option of the agent. A long action scrolls between the title and the buttons, and `Approve` waits until its end was on the screen (decision [0265](../../../../docs/design/decisions/0265-a-long-request-scrolls-inside-its-card.md)).
- What Sigo cannot show or press whole has no answer here, only the way to the terminal.
- Settled, it is one line in the text that opens it again without its buttons.

## Variants

`request.ask` decides how it is answered: `questions`, `approval` for what a Guardrail stopped, or `terminal`. `place` changes the header and the plain text buttons, as on ReviewCard.

## States

- `open`, sending, not sent and offline, as on ReviewCard. Words that did not arrive come back to the message field (`useBotReply`).
- Settled: one line with the answer. `No longer needed` when it ended without an answer from this device, which Sigo cannot tell apart from an answer elsewhere.

## DelegatedAnswers

One line for each answer: `Iris answered: Yes`, since when, what was asked, and why the Bot answered so. The last one is shown, and `2 earlier answers` opens the others. `Correct…` is there while the agent works, and once for each answer. After it the line says `You corrected Iris`, and `The agent does not have it yet` until it does.

## Accessibility

- The card is named `Question: <title>` or `Guardrail: <title>`.
- With the focus on the card, the number keys choose an option once the card has been there for 600 ms, and `⌘⏎` approves. A Guardrail has no number keys.
- The next question keeps the keyboard focus in the card.

## Props mapping

| Board   | Code                               | Notes                                                                                                                |
| ------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `kind`  | `request.ask`, `request.guardrail` | `agentAnswers` is `DelegatedAnswers`                                                                                 |
| `state` | `request.state`                    | `note` is `steps`, held by the message field, or state of the card; `longText` follows from the length of the action |
| `place` | `place`                            | `bottom` in the conversation, `needsYou` over the page                                                               |

The view types are in `@sigo/bots/contract` (`agent-request-view.ts`), one set for Web and Mobile. `local-task-views.ts` there is the one mapping from the protocol, and `useRequestSteps` in `@sigo/bots/headless` asks the questions one by one.

## Tokens

- `surface-popover`: the card
- `surface-terminal`, `fg-terminal`: the command and the changed lines
- `status-attention`: `Guardrail`
- `fill-primary`, `fg-on-primary`: `Approve`, `Send` and a marked option
- `fill-faint`: the rows of the options away from the conversation
- `line-hair`: between two options in the conversation
- `fill-regular`: other buttons, and a row under the pointer or with the keyboard focus
- `danger`: `Not sent`
- `fg`, `fg-muted`, `fg-subtle`: text

## Do not

- Do not read the words of an agent as Markdown, and do not make one of its options stand out.
- Do not offer the options of the agent for what a Guardrail stopped: one of them can allow more than this one time.
- Do not cut the text of a request, do not let its buttons scroll away, and do not let anybody approve before its end was on the screen.
