---
board: RequestCard
component: apps/desktop/src/chat/ChatRequestCard.tsx#ChatRequestCard
---

# ChatRequestCard (Native macOS NSH)

What an agent asks, on top of the card of `ChatComposer` ([RequestCard](../../../../docs/design/RequestCard.dc.html), decisions 0198 and 0199).

## Structure

- `Question 2 of 2` when there are several. From the second one on it goes back one.
- The question, what it is about, the command that will run and the files that will change. A file opens to its changes.
- The options: rows as wide as the card, with the number right before the words, or a 16px box in its place when several answers fit. More than six scroll inside the card.
- `AnsweredCard` says who answered elsewhere.
- `ChatApproval` is the card of an operation that asks for approval. It stands above the card of the message field, with a frame of its own.

## Variants

- `platform=desk` only.

## States

- `platform`: desk / ios / android
- `requestMode`: options / longOptions / question / many / several / longList / permission / notSent / approval / approval-expired / approval-unavailable
- `settled`: true / false

## Props mapping

| Board         | Code                       | Notes                                                                   |
| ------------- | -------------------------- | ----------------------------------------------------------------------- |
| `platform`    | -                          | Always `desk`                                                           |
| `requestMode` | `answers.request`          | From its questions, command and files; `ChatApproval` for the approvals |
| `settled`     | `AnsweredCard`             | A component of its own                                                  |
| `waited`      | -                          | The board shows no time any more                                        |
| `asks`        | -                          | No code yet (decision 0205): a Bot's helper and its Task                |
| `about`       | -                          | Words of the example only                                               |
| `command`     | -                          | Words of the example only                                               |
| `question`    | `answers.question`         | `chat-answers.ts` keeps the answers and sends them once, after the last |
| `options`     | `answers.question.options` |                                                                         |
| `textScale`   | -                          | Phones only                                                             |

## Tokens

- `fg`: the question and the options
- `fg-muted`: what it is about, descriptions and numbers
- `danger`: why an answer did not go in
- `fill-faint`: the command
- `fill-hover`: the option under the pointer or with the focus
- `fill-primary`: a ticked box
- `line-control`: an empty box
- `line-focus`: keyboard focus
- `radius-row`: options and the command
- `surface-popover`: the card of an approval

## Accessibility

- The card is a `region` named `Waiting for reply`. Options that can be combined are `checkbox`es, the others `button`s.
- No option has the focus at first. The arrows move to one, and only then does `Return` pick it (rule A6).
- Numbers are shown only while they work (rule A6).

## Do not

- Do not mark or suggest an option (rule A5).
- Do not move the focus to a request that arrives.
- Do not cut the words of an option.

## Deviations

- An approval shows `Agent`, `From` and `Target` as three lines. The board has one sentence, and `InboxService` gives no words for it.
