---
board: ChatComposer
component: apps/desktop/src/chat/ChatComposer.tsx#ChatComposer
---

# ChatComposer (Native macOS NSH)

The bottom of a chat: one card with what waits on top and the message field as its last row, and the settings under it ([ChatComposer](../../../../docs/design/ChatComposer.dc.html), [ChatLimits](../../../../docs/design/ChatLimits.dc.html), [ChatPanel](../../../../docs/design/ChatPanel.dc.html), decisions 0198 and 0199).

## Structure

- Above the card: `ChatApproval` when an operation asks for approval, and `ChatNextStep`.
- On top of the card, one of: `ChatRequestCard`, `AnsweredCard`, `ChatPanel`, `ChatProblem`, or `ChatSide` with the tasks and what runs in the background. A hairline divides it from the field.
- `ChatComposerAttachments`: the pictures of the message, each uploading as soon as it is attached (decision 0090).
- `ChatField`: `+`, the text, and `Send` or `Stop`. The same field takes a message, an answer in own words, or what is typed into the agent's screen.
- `ChatSettingsRow`: one menu for each `status.settings` entry, read with `ReadChoices` when it opens, and `ChatLimits` at the end.
- The menu over the card has the agent's commands and skills, read with `ReadCommands`.

## Variants

None.

## States

- `agent`: claude / codex / agy
- `state`: idle / typing / working / queue / notSent / image / imageWaiting / plus / mention / command / commandMore / commandFilter / commandLoading / commandNone / commandFailed / skill / skillFilter / model / effort / permissions / settingFailed / limits / limitNear

`command` to `commandFailed`, `skill` and `skillFilter` are the `/` and `$` menu of [decision 0201](../../../../docs/design/decisions/0201-chat-commands-and-skills-from-the-agent.md): groups, where a row comes from, and one line of words when there is no list. `ChatCommandList` still draws one flat list, and nothing at all while there is none, until SIGO-1305. What a choice does is `takeAgentCommand` of `@sigo/commands/agent`: only a built-in command that takes nothing is sent at once.

## Props mapping

| Board         | Code                                | Notes                                                                                                                                  |
| ------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `agent`       | `chat.agent`                        | Settings, commands and skills all come from the computer; Sigo has no list of them                                                     |
| `state`       | `chat.compose`, `chat.status`       | `notSent` and `settingFailed` are the refusal of the action                                                                            |
| `bare`        | -                                   | Always in a conversation                                                                                                               |
| `who`         | `chat.agentName`                    |                                                                                                                                        |
| `placeholder` | `compose.target`, `chat.suggestion` | A message, an answer or the agent's screen; the agent's own suggestion while there is one, or its example in a new conversation (0127) |
| `off`         | `chat.mayType`                      | The text stays and `Send` is quiet                                                                                                     |
| `text`        | `compose.value`                     |                                                                                                                                        |
| `part`        | -                                   | The field and the settings row are components of their own: `ChatField` and `ChatSettingsRow`                                          |
| `ticked`      | `answers.ticked`                    | `Send 2`                                                                                                                               |
| `limit`       | `status.limits`                     | `ChatLimits`                                                                                                                           |
| `textSize`    | -                                   | Desktop has no text size for Chat                                                                                                      |

## Tokens

- `surface-popover`: the card
- `surface-popover`: the menus
- `fg`: what is written
- `fg-muted`: the settings, and the ring of the limits
- `fg-subtle`: placeholders and notes
- `fg-terminal`: the agent's own screen
- `danger`: why something did not go in, and a limit that is used up
- `fill-primary`: `Send` with something to send
- `fg-on-primary`: the words on it
- `fill-regular`: `Stop`, and `Send` with nothing to send
- `fill-strong`: the bar of a limit
- `fill-hover`: a row under the pointer
- `line-hair`: between the top of the card and the field
- `line-focus`: keyboard focus
- `radius-panel`: the card
- `radius-capsule`: `Send` and `Stop`

## Accessibility

- The name of the field says what it takes: a message, an answer, or text for the agent's screen.
- Commands are a `listbox` with `option`s, settings a `menu` with `menuitemradio`s. `Up`, `Down`, `Return`, `Tab` and `Escape` work in them without leaving the field.
- `Tab` takes the agent's suggestion while the field is empty. It moves the focus in every other case, as `Shift+Tab` always does.
- The ring of the limits is a stop of the keyboard, and its name has every window: `Limits: 5 hours 34%, This week 12%`.

## Do not

- Do not send anything again by itself. A message that did not go in returns to the field.
- Do not keep or show what is typed for a secret: it is drawn as dots.
- Do not use an `NSMenu` for the settings (decision 0156).

## Deviations

- `mention` has no list of files. `Add file` writes the `@`, and the agent finds the file.
- `image` has no way to stop an upload. The picture can be removed.
