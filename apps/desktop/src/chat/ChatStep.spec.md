---
board: ChatToolRow
component: apps/desktop/src/chat/ChatStep.tsx#ChatStepLine
---

# ChatStepLine (Native macOS NSH)

One step of an agent as a quiet line that opens in place ([ChatToolRow](../../../../docs/design/ChatToolRow.dc.html), decisions 0101, 0150, 0151 and 0199). A group is the same line in `ChatRows.tsx`, with its steps under it.

## Structure

- The verb, what it was done to, the lines added and removed, a note, the problem, and the chevron right after them.
- Open: what `ReadDetail` answers. `ChatLines` draws output and changes in monospace, a thought is prose, and a foot has the exit code and `Open file` or `Open changes`.

## Variants

None.

## States

- `kind`: group / command / file / edit / search / thinking / other
- `status`: running / done / failed / interrupted
- `expanded`: true / false

## Props mapping

| Board      | Code                 | Notes                                                            |
| ---------- | -------------------- | ---------------------------------------------------------------- |
| `kind`     | `ChatStep.kind`      | Only a command looks different: its subject is monospace         |
| `status`   | `ChatStep.state`     | Light over the verb, `problem` in `danger`, or `stopped`         |
| `expanded` | `ChatDetails.isOpen` | By the id of the step; an open one is read again when it changes |
| `words`    | `ChatSteps.line`     | The words of a group come from the Host daemon                   |
| `bare`     | -                    | Always in a conversation                                         |
| `textSize` | -                    | Desktop has no text size for Chat                                |

## Tokens

- `fg-muted`: the line
- `fg`: the line under the pointer, and output
- `fg-subtle`: line numbers and the foot
- `danger`: the problem
- `fg-diff-added`: lines added
- `fg-diff-removed`: lines removed
- `fill-diff-added`: the ground of an added line
- `fill-diff-removed`: the ground of a removed line
- `fill-faint`: the ground of what is open
- `line-focus`: keyboard focus
- `radius-row`: the corners of what is open

## Accessibility

- A line that opens is a `button` that says whether it is open. A line without more behind it is text.

## Do not

- Do not keep a signal in a line: what is open lives in `chat-details.ts`.
- Do not word or count anything here.
