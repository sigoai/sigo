---
board: RequestCard
component: apps/web/src/ui/request-card.tsx#RequestCard
---

# RequestCard (Web)

What an agent asks, with its options: above the message field in [ChatThread](./chat-thread.spec.md), and in a card of its own on the first page. Board [RequestCard](../../../../docs/design/RequestCard.dc.html), decisions [0174](../../../../docs/design/decisions/0174-options-are-equal-and-answered-where-they-are-read.md), [0198](../../../../docs/design/decisions/0198-everything-an-agent-asks-is-answered-in-chat.md), [0199](../../../../docs/design/decisions/0199-one-card-at-the-bottom-of-a-chat.md).

## Structure

- `section` named `Waiting for reply`, without a frame: whoever shows it draws that.
- `Question 2 of 2` when there are several; from the second on it is a button that goes back one.
- The question at 15 / 22, weight 600, then what the agent says about it (Markdown, `fg-muted`), the command word for word in monospace on `fill-faint`, and the changes it asks for.
- One row for each option, as wide as the card and all alike (rule A5): the number in a 30px column, or a 16px box when several answers fit, then the label and its description. More than six rows scroll.
- `AnsweredCard` says who answered elsewhere, and what, for a moment (rule A13).

## Variants

`platform=desk` only. Approvals of operations are `OperationRequest` in `features/inbox`.

## States

- `platform`: desk / ios / android
- `requestMode`: options / longOptions / question / many / several / longList / permission / notSent / approval / approval-expired / approval-unavailable
- `settled`: true / false

## Props mapping

| Board         | Code                       | Notes                                                                     |
| ------------- | -------------------------- | ------------------------------------------------------------------------- |
| `platform`    | —                          | Always `desk`                                                             |
| `requestMode` | `request`                  | From the `ChatRequest`: its questions, command and files                  |
| `settled`     | `AnsweredCard`             | A component of its own                                                    |
| `waited`      | —                          | The board shows no time any more                                          |
| `asks`        | —                          | No code yet (decision 0205): a Bot's helper and its Task                  |
| `about`       | —                          | Words of the example only                                                 |
| `command`     | —                          | Words of the example only                                                 |
| `question`    | `answers.question`         | `useRequestAnswers` keeps the answers and sends them once, after the last |
| `options`     | `answers.question.options` |                                                                           |
| `textScale`   | —                          | Phones only                                                               |

`keys` is false while a message is being written: a digit belongs to it.

## Tokens

- `fg`, `fg-muted`, `fg-subtle`: question and labels, descriptions, numbers
- `fill-faint`: the command; `fill-hover`: the row under the pointer or with the focus
- `fill-primary`, `fg-on-primary`, `line-control`: a ticked box and an empty one
- `danger`: why an answer did not go in; `radius-row`, `radius-tile`

## Accessibility

- The options are one tab stop; the arrows move between them, and Enter picks one only after they did (rule A6). `1`-`9` work with the focus in the card, 600 ms after it came.
- Options that can be combined are `checkbox`es.
- A number is not part of a button's name; `aria-keyshortcuts` says it.

## Do not

- Do not mark or suggest an option.
- Do not move the focus to a request that arrives.

## Deviations

- The numbers show only while they work, with the focus in the card. The board always draws them.
