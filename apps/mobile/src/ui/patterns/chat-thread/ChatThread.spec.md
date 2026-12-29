---
board: IOSChat
component: apps/mobile/src/ui/patterns/chat-thread/ChatThread.tsx#ChatThread
---

# ChatThread (phone and tablet)

The Chat view of an agent's terminal on a phone and a tablet: the conversation, and one card at the bottom with whatever needs the person and the message field. Boards [IOSChat](../../../../../../docs/design/IOSChat.dc.html) and [IPadPortrait](../../../../../../docs/design/IPadPortrait.dc.html); decisions [0198](../../../../../../docs/design/decisions/0198-everything-an-agent-asks-is-answered-in-chat.md) and [0199](../../../../../../docs/design/decisions/0199-one-card-at-the-bottom-of-a-chat.md); rules in [answering](../../../../../../docs/design/rules/answering.md).

It draws the state the Host daemon computed (ADR-0102): `ChatSnapshot` from `@sigo/conversations/client`, with the rows, steps, status, requests and panels of `sigo.chat.v1`. It groups, counts and words nothing itself. What only a device knows stays here: the draft, what is ticked, which rows are open, and the reader's place. The screen ([terminal-chat.tsx](../../../terminal-chat.tsx)) brings the snapshot, the pictures and what waits elsewhere.

## Structure

- Messages: one column, at most 720 wide, 20 at the sides, 14 between rows, at the bottom of the screen. The day stands above its first message.
  - What the person said: `fill-strong`, radius 22, at most 84% wide, at the right, its pictures above it. What the agent said has no bubble (`ChatMarkdown`: headings, lists, code with its colors, tables that scroll sideways).
  - Steps: one quiet line, or the step itself when there is one. It opens to the steps, and a step to its output, its change or its result, read from the computer when it opens (`ChatSteps.tsx`).
  - A subagent: its name and task, then what it does. A notice: words in `fg-muted`, or a line across for a new conversation or a compaction.
  - The files of a finished turn: one row that opens Changes, at the file when there is only one.
  - Last: what runs now with the time (`WorkingText`: light passes through the words, no mark and no spinner), queued messages with `Waits for this turn to end`, and messages on their way.
- Bottom card (`ChatBottom.tsx`): `surface-card`, at most 712 wide, 16 at the sides. Above the hairline stands one thing, the first of: text in the terminal that nobody sent, a connection problem, the question ([RequestCard](../request-card/RequestCard.spec.md)), the agent's own screen (`ChatPanelView.tsx`), an answer from another device for a minute, tasks and background work (`ChatWork.tsx`). Below it is the message field.
- Message field (`ChatField.tsx`): one line between `+` and Send. A longer draft lifts to the card's full width, up to four lines, then scrolls. Send says how many answers are ticked. Stop takes its place while the agent works and there is nothing to send. What is typed for the agent's own screen never enters the draft, and a secret shows as dots. In the chat with a Bot the microphone stands before Send, and in its place while there is nothing to send.
- The agent's own screen: its lines keep their columns and move sideways together, at most 14 lines high. Below are its keys with the agent's words, and the arrow keys as one control as wide as the card. When Sigo cannot read the conversation, the screen takes the place of the messages.
- Above the card: files after `@` (`ChatPicker.tsx`), the agent's commands and skills after `/` or `$` (`ChatCommandPicker.tsx`), `Open a pull request` and `Explain it to me` after a turn that changed files, the next terminal that waits or `Back to Home` after an answer, and the way back to the latest message.
- `Model and limits` is a sheet of the screen's menu (`ChatSettingsSheet.tsx`): the agent's settings, their choices, and its limits.

## Variants

- `platform=ios`: 26 radius, 50 high field and options, a `line-glass` edge and a shadow.
- `platform=android`: Material sizes and weights (`useChatLook.ts`): 28 radius on the card, 56 high field, 48 high options.
- On a tablet with a keyboard attached (iPad), the options show their number in a 44 wide column, and the keys 1 to 9 choose while the field is empty and has no focus.

## States

- `platform`: ios / android
- `state`: question / longOptions / many / several / longList / permission / panel / page / password / signIn / unsent / stopFailed / notSent / answeredElsewhere / next / home / working / steps / plan / agents / queued / result / blocks / typing / mention / commands / commandsMore / commandsFilter / commandsLoading / commandsNone / commandsFailed / codexCommands / codexSkills / image / attach / menu / settings / settingsModel / older / loading / loadingLong / notStarted / unavailable / error / offline / largeText

The Gallery draws them from [chat-states.ts](../../../dev/gallery/chat-states.ts), which has the messages as the computer sends them.

- The board states from `commands` to `codexSkills` are the `/` and `$` menu of [decision 0204](../../../../../../docs/design/decisions/0204-chat-commands-and-skills-from-the-agent.md). When it opens, its groups and order, and what a tap does come from `@sigo/commands/agent`, the same as on the other clients; `useChatCommands` reads the list. It is at most 320 high, ends below the header where there is less room, and scrolls. A newer list takes the place of an open one with the rows in sight kept where they are; a list belongs to one terminal, agent and folder. Without a list for this terminal there is no menu.
- A connection that comes back keeps the rows on the screen: no skeleton over rows that are there. The skeleton shows after 300 ms, `Still waiting for <computer>` after 8 seconds.
- A message, an answer or a key that did not go in says why where it was done. The words return to the field. Nothing is sent again by itself.
- A card that has just come up takes no tap for 600 ms.

## Props mapping

| Board      | Code                      | Notes                                                                                                                             |
| ---------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `platform` | the device                | One component; sizes from `useChatLook`                                                                                           |
| `w`        | the layout                | Drawing only: the size of the column and the space for the system above it                                                        |
| `h`        | the layout                | Drawing only: the size of the column and the space for the system above it                                                        |
| `top`      | the layout                | Drawing only: the size of the column and the space for the system above it                                                        |
| `pane`     | -                         | Pending (decision 0235): beside the list there is no Back, but the button that hides the list                                     |
| `fold`     | -                         | Pending (decision 0235): the lower half of a half-open iPhone Duo                                                                 |
| `keys`     | `numbers` of the card     | Pending: true on an iPad with a keyboard                                                                                          |
| `state`    | `snapshot`, `draft`, etc. | The phase of `snapshot.state.status` and `snapshot.connection`; `menu`, `settings`, `settingsModel` and `attach` are the screen's |

Code also takes `chat` (the `ChatTerminal` that everything the person does goes to), `computer`, `offline`, `agentName` until the conversation says it, `folder`, `now`, `draft` with `onDraftChange`, `pictures`, `readPicture`, `searchFiles`, `onOpenChanges`, `next`, `onHome` and `numberKeys`.

## Tokens

- `surface-grouped`: the screen, also behind the bottom card
- `surface-card`: the bottom card, changed files, the next terminal, pickers
- `surface-modal`: the way back to the latest message
- `line-hair`: hairlines, and the line across of a notice
- `line-glass`: edge of the bottom card on iOS
- `line-control`: a task that has not started
- `fill-strong`: what the person said, ideas
- `fill-regular`: Stop, keys of a panel, pictures, settings, `Try again` for the commands
- `fill-primary`: Send, the first action
- `fg-on-primary`: words and icons on `fill-primary`
- `fill-faint`: code and output
- `fill-selected`: a pressed row
- `fill-key-active`: a pressed arrow key
- `fg`: words
- `fg-muted`: steps, times, notes, the placeholder
- `fg-subtle`: chevrons
- `fg-terminal`: the agent's own screen
- `fg-terminal-dim`: its dim text
- `fg-diff-added`: added lines
- `fg-diff-removed`: removed lines
- `fill-diff-added`: ground of an added line
- `fill-diff-removed`: ground of a removed line
- `danger`: what failed or did not go in
- `status-attention`: dot of the next terminal that waits
- `font-mono`: code, commands, the agent's own screen

## Accessibility

- A row that opens is a button with `expanded`. Its label is the whole line.
- The working line reads without its time, so it is not announced every second.
- A command or skill reads its name, where it comes from, and what it does. A group's name is a header, and the line in place of the list is a polite live region.
- Problems are polite live regions. The skeleton is a progress bar named `Loading the conversation`.
- Send says `Send 2 answers`. While a picture is on its way it says so.
- The light in `WorkingText` stands still with reduced motion.

## Do not

- Do not group, count or word anything the state already says.
- Do not keep a conversation on the device.
- Do not send a message, an answer or a key a second time by itself.
- Do not show the terminal key bar in Chat (decision 0034).
- Do not write literal color values.
