---
board: RequestCard
component: apps/mobile/src/ui/patterns/request-card/RequestCard.tsx#RequestCard
---

# RequestCard (phone and tablet)

What an agent asks: the question, what it is about word for word, and the answers it offers. It is the upper part of the bottom card in [ChatThread](../chat-thread/ChatThread.spec.md), and stands on Home's card and in the Queue. Board [RequestCard](../../../../../../docs/design/RequestCard.dc.html) (`platform=ios` and `platform=android`); decisions [0198](../../../../../../docs/design/decisions/0198-everything-an-agent-asks-is-answered-in-chat.md) and [0199](../../../../../../docs/design/decisions/0199-one-card-at-the-bottom-of-a-chat.md); rules in [answering](../../../../../../docs/design/rules/answering.md). Desktop uses Web [RequestCard](../../../../../web/src/ui/request-card.spec.md).

It takes `ChatRequest` from `sigo.chat.v1`. `useChatAnswer` holds what is ticked and which question is shown, and sends the answer.

## Structure

- No ground of its own: the card around it has one. Padding 18.
- With several questions, `Question 1 of 2`. From the second on it is the way back.
- The question in `text-title-lg`, `You can choose more than one.` where that is so, then what the agent says about it, the command it wants to run (mono, on `fill-faint`, scrolls past 160) and the files it wants to change, each open to its lines.
- Why the last try did not go in, in `danger`.
- The options as rows with a hairline between them (`RequestOptions.tsx`): the whole label, its description below, no number. The list scrolls past 272. With `numbers`, a 44 wide column shows the key that chooses each.
- Several answers: a checkbox before each. They leave with Send in the message field, or with `Send 2` on Home.

## Variants

- `platform=ios` and `platform=android`: this component; weights and heights from `useChatLook`.
- `platform=desk`: Web `RequestCard`.

## States

- `platform`: desk / ios / android
- `requestMode`: options / longOptions / question / many / several / longList / permission / notSent / approval / approval-expired / approval-unavailable
- `settled`: true / false

`settled` is `AnsweredRequest`: the question in `fg-muted`, `Answered on MacBook Pro` and the answer. It takes no tap, and only shows an answer from another device (rule A13).

A question takes no tap for 600 ms after it came up. An answer that is on its way takes no second one.

## Operation approvals

The Inbox places `OperationApprovalCard` under Needs you. The neutral card shows the requested action, agent, originating Computer, and target. Pending Requests offer Decline and Approve. After a decision, the status remains visible briefly across clients. Expired and unavailable Requests show their status in the same position. The Host daemon owns the decision and the resulting operation.

## Props mapping

| Board         | Code                | Notes                                                                   |
| ------------- | ------------------- | ----------------------------------------------------------------------- |
| `platform`    | the device          | One component                                                           |
| `requestMode` | `request`           | What the request has: options, several questions, a command, files      |
| `settled`     | `AnsweredRequest`   | `ChatStatus.answered`                                                   |
| `waited`      | not used            | Home shows how long it has waited                                       |
| `asks`        | -                   | No code yet (decision 0205): a Bot's helper and its Task                |
| `about`       | -                   | Words of the example only                                               |
| `command`     | -                   | Words of the example only                                               |
| `question`    | `request.questions` | The one on the card is `answering.question`                             |
| `options`     | `request.questions` | `question.options`; a press answers, or ticks where several may be true |
| `textScale`   | the system          | The text grows with the system's size                                   |

Code also takes `answering` (from `useChatAnswer`), `numbers`, and `scrolls` (false where the page around the card scrolls).

## Tokens

- `fg`: question, options, command
- `fg-muted`: descriptions, step, answered question
- `line-hair`: between options
- `line-control`: an empty checkbox
- `fill-primary`: a ticked one
- `fg-on-primary`: its check mark
- `fill-faint`: the command
- `fill-selected`: a pressed option
- `fg-diff-added`: added lines
- `fg-diff-removed`: removed lines
- `danger`: why an answer did not go in

## Accessibility

- The card is named `Waiting for reply`, and `Answered` when settled. The question is a header.
- An option is a button with its label, and its description as the hint; with `numbers`, `key 1` follows. Where several may be true it is a checkbox.
- The reason an answer did not go in is a polite live region.

## Do not

- Never mark or recommend an option (decision 0031).
- The card has no status color: its words say that it waits (rule A15).
- Do not shorten an option or a command.
- Do not send an answer a second time by itself.
- Do not write literal color values.
