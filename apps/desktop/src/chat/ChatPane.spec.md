---
board: ChatThread
component: apps/desktop/src/chat/ChatPane.tsx#ChatPane
---

# ChatPane (Native macOS NSH)

The Chat of one agent terminal, in the pane of its terminal ([ChatThread](../../../../docs/design/ChatThread.dc.html), [ChatBlocks](../../../../docs/design/ChatBlocks.dc.html), [ADR-0102](../../../../docs/adr/0102-one-chat-state-computed-by-the-host.md), decisions 0198 and 0199). It draws the state of the Host daemon as it comes: no row is grouped, counted or worded here.

## Structure

- No ground of its own: the title row and Chat share the surface of the card (decisions 0138 and 0168).
- `ChatThread`: a virtualized `List` with a centered column of at most 720px. `ChatRowView` draws one row by its case, `ChatChanges` the files a turn changed, and the last line is what the agent does now.
- `ChatReply` draws what the agent wrote with the look of the Web (`REPLY_CLASSES`, decision 0257). A file it names is a link to the peek with a menu of its own; `chat-files.ts` says what counts as a file (decision 0247).
- `ChatStart`, `ChatLoading`, `ChatSentence` or the terminal's own screen (`ChatPanel` with `whole`) stand in place of the rows.
- `ChatComposer` floats over the end of the conversation (decision 0261). It is the one card at the bottom, with everything that waits on top of the message field.
- The time, how long the turn took and `Copy` of the last reply stand in the gap under it.

## Variants

None. There is no Detailed view any more.

## States

- `state`: question / described / longOptions / many / several / longList / permission / panel / page / password / signIn / unsent / notSent / answeredElsewhere / next / last / working / plan / agents / queued / result / older / newMessages / sent / loading / loadingLong / notStarted / unavailable / error / stopFailed / sendFailed / answerFailed / settingFailed
- `textSize`: 12 / 14 / 18

`chat-model.ts` says which place is drawn (`place`) and what is on top of the card (`top`). `loadingLong` is `loading` after ten seconds.

## Props mapping

| Board         | Code                                   | Notes                                                                                                                  |
| ------------- | -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `state`       | `ChatSession.rows`, `ChatSession.view` | What waits comes from `status`; `unsent`, `notSent` and the four `...Failed` states from the refusal of an action here |
| `textSize`    | -                                      | Desktop has no text size for Chat                                                                                      |
| `requestMode` | `ChatStatus.phase`                     | `ChatRequestCard`, or `ChatPanel` for a screen                                                                         |
| `plan`        | `ChatStatus.tasks`                     | `ChatSide`, not drawn while something waits for an answer                                                              |
| `next`        | `NextStep`                             | `ChatNextStep`: two things to say about a turn that changed files, or who waits next                                   |
| `bare`        | -                                      | The pane is the frame                                                                                                  |

## Tokens

- `fg`: messages, replies and the names of files
- `fg-muted`: what the agent did and does
- `fg-subtle`: times, notes and line numbers
- `danger`: a problem
- `fill-regular`: a message of the person
- `fill-faint`: the changed files and an opened step
- `fill-hover`: a line under the pointer
- `line-focus`: keyboard focus
- `line-control`: the ring of a step that waits or is in progress
- `line-hair`: a divider
- `surface-popover`: `New messages`
- `radius-bubble`: a message
- `radius-card`: the changed files

## Accessibility

- Loading, notices and problems are `role="status"`. Every control has a role and a name.
- `1` to `9` answer the question, or say one of the two things after a finished turn, while the message is empty and this pane has the keyboard, from 600 ms after they came up (rules A7 and A17). A held key counts once.
- With reduced motion the light over the words and the ring of the step in progress stand still.

## Do not

- Do not regroup rows, count anything or word what the state already says.
- Do not send a person to the terminal: what a terminal shows is drawn here, with its keys.
- Do not keep a signal in a row: rows are used again for other rows. What is open lives in `chat-details.ts`.
- Do not report a failed action with a toast. It is said where the action was made.

## Deviations

- `queued` has no `Take back`: `ChatService` has no call for it.
- `error` has its sentence and `Try again`, without the screen of the terminal: nothing arrived to draw.
