---
board: ChatComposer
component: apps/desktop/src/chat/ChatComposer.tsx#ChatComposer
---

# ChatComposer (Native macOS NSH)

The bottom of a chat: one card with what waits on top and the message field as its last row, and the settings under it ([ChatComposer](../../../../docs/design/ChatComposer.dc.html), [ChatLimits](../../../../docs/design/ChatLimits.dc.html), [ChatPanel](../../../../docs/design/ChatPanel.dc.html), decisions 0198 and 0199).

## Structure

- Over a conversation it floats: `ChatPane` measures it, and `ChatThread` keeps that much room at its end. In place of a conversation (`floats` is false) the page ends above it.
- The card is glass over a conversation, and opaque while something on top of it asks for an answer. The ground behind the settings row is opaque ([decision 0261](../../../../docs/design/decisions/0261-small-floating-surfaces-are-glass.md)).
- Above the card: `ChatApproval` when an operation asks for approval, and `ChatNextStep`.
- On top of the card, one of: `ChatRequestCard`, `AnsweredCard`, `ChatPanel`, `ChatProblem`, or `ChatSide` with the tasks and what runs in the background. A hairline divides it from the field.
- `ChatComposerAttachments`: the pictures of the message, each uploading as soon as it is attached (decision 0090).
- `ChatField`: `+`, the text, and `Send` or `Stop`. The same field takes a message, an answer in own words, or what is typed into the agent's screen.
- `ChatSettingsRow`: one menu for each `status.settings` entry, read with `ReadChoices` when it opens, and `ChatLimits` at the end.
- `ChatCommandList` over the card: the agent's commands and skills, read with `ReadCommands`, or one line of words in their place. `createCommandMenu` (`chat-commands.ts`) keeps its state, and `@sigo/commands/agent` has the rules that all clients share: when it opens, what it shows in which order, and what a choice does.

## Variants

None.

## States

- `agent`: claude / codex / agy
- `state`: idle / typing / working / queue / notSent / image / imageWaiting / plus / mention / mentionBot / plusBot / command / commandMore / commandFilter / commandLoading / commandNone / commandFailed / skill / skillFilter / model / effort / permissions / settingFailed / limits / limitNear

`command` to `commandFailed`, `skill` and `skillFilter` are the `/` and `$` menu of [decision 0204](../../../../docs/design/decisions/0204-chat-commands-and-skills-from-the-agent.md):

- It opens for the word before the caret, and what is after the caret stays when a row is taken.
- The list is read again at each opening. The one from before stands there meanwhile, and a newer one keeps the highlighted row by its name. A read that fails leaves the list as it is.
- The list belongs to the terminal, its agent and its folder. Another one in the same pane starts with `Loading commands and skills`.
- A row that only its description brought there is not highlighted until an arrow key chooses it: Return then sends what is written, and Tab does nothing.
- A built-in command that needs no words goes out at once only while a message can go out. Otherwise it goes into the draft.

## Props mapping

| Board         | Code                                | Notes                                                                                                                                                               |
| ------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agent`       | `chat.agent`                        | Settings, commands and skills all come from the computer; Sigo has no list of them                                                                                  |
| `state`       | `chat.compose`, `chat.status`       | `notSent` and `settingFailed` are the refusal of the action                                                                                                         |
| `bare`        | -                                   | Always in a conversation                                                                                                                                            |
| `who`         | `chat.agentName`                    |                                                                                                                                                                     |
| `placeholder` | `compose.target`, `chat.suggestion` | A message, an answer or the agent's screen; the agent's own suggestion while there is one, or its example in a new conversation (0127)                              |
| `off`         | `chat.mayType`                      | The text stays and `Send` is quiet                                                                                                                                  |
| `text`        | `compose.value`                     |                                                                                                                                                                     |
| `part`        | -                                   | The field and the settings row are components of their own: `ChatField` and `ChatSettingsRow`                                                                       |
| `ticked`      | `answers.ticked`                    | `Send 2`                                                                                                                                                            |
| `attached`    | -                                   | Only a Bot: images or files stand above the field ([BotAttachments](../../../../docs/design-system/components/BotAttachments.spec.md)), so Send works without words |
| `limit`       | `status.limits`                     | `ChatLimits`                                                                                                                                                        |
| `textSize`    | -                                   | Desktop has no text size for Chat                                                                                                                                   |

## Tokens

- `surface-popover`: the card where it is opaque
- `surface-glass-tint-field`: the card as glass
- `surface-pane`: behind the settings row and the next steps
- `surface-popover`: the menus
- `fg`: what is written
- `fg-muted`: the settings, the ring of the limits, the words in place of the list, and the highlighted row beside its name
- `fg-subtle`: placeholders and notes, group names, and what stands beside the name of a row
- `fg-on-popover`: the name of a row
- `fg-terminal`: the agent's own screen
- `danger`: why something did not go in, and a limit that is used up
- `fill-primary`: `Send` with something to send
- `fg-on-primary`: the words on it
- `fill-regular`: `Stop`, `Send` with nothing to send, and `Try again`
- `fill-strong`: the bar of a limit, and the highlighted row
- `fill-hover`: a row under the pointer
- `line-overlay`: around the list of commands
- `line-hair`: between the top of the card and the field
- `line-focus`: keyboard focus
- `radius-panel`: the card
- `radius-card`: the list of commands
- `radius-inner`: a row in it
- `radius-capsule`: `Send` and `Stop`

## Accessibility

- The name of the field says what it takes: a message, an answer, or text for the agent's screen.
- Commands are a `listbox` with `option`s, named `<name>, <source>` and described by what they do. The name of a group is a `header`, and the words in place of the list are a `status`. The field names the highlighted row as its active one. Settings are a `menu` with `menuitemradio`s. `Up`, `Down`, `Return`, `Tab` and `Escape` work in them without leaving the field.
- While the list did not load, `Tab` is `Try again`, which the pointer presses without taking the keyboard from the field. `Return` sends what is written.
- While an input method composes, the arrow keys, `Tab`, `Return` and `Escape` are its own.
- `Tab` takes the agent's suggestion while the field is empty. It moves the focus in every other case, as `Shift+Tab` always does.
- The ring of the limits is a stop of the keyboard, and its name has every window: `Limits: 5 hours 34%, This week 12%`.

## Do not

- Do not send anything again by itself. A message that did not go in returns to the field.
- Do not keep or show what is typed for a secret: it is drawn as dots.
- Do not use an `NSMenu` for the settings (decision 0156).

## Deviations

- `mention` has no list of files. `Add file` writes the `@`, and the agent finds the file.
- `image` has no way to stop an upload. The picture can be removed.
