---
board: IOSChat
component: apps/mobile/src/ui/patterns/chat-thread/ChatThread.tsx#ChatThread
---

# ChatThread (phone and tablet)

The Chat view of an agent's terminal on a phone and a tablet: the conversation, and one card at the bottom with whatever needs the person and the message field. Boards [IOSChat](../../../../../../docs/design/IOSChat.dc.html) and [IPadPortrait](../../../../../../docs/design/IPadPortrait.dc.html); decisions [0198](../../../../../../docs/design/decisions/0198-everything-an-agent-asks-is-answered-in-chat.md) , [0199](../../../../../../docs/design/decisions/0199-one-card-at-the-bottom-of-a-chat.md) and [0234](../../../../../../docs/design/decisions/0234-the-phone-starts-with-terminals.md); rules in [answering](../../../../../../docs/design/rules/answering.md).

It draws the state the Host daemon computed (ADR-0102): `ChatSnapshot` from `@sigo/conversations/client`, with the rows, steps, status, requests and panels of `sigo.chat.v1`. It groups, counts and words nothing itself. What only a device knows stays here: the draft, what is ticked, which rows are open, and the reader's place. The screen ([terminal-chat.tsx](../../../terminal-chat.tsx)) brings the snapshot, the pictures and what waits elsewhere.

## Structure

- Messages: one column, at most 680 wide with its 28 at the sides (`READING_COLUMN`, rules T12 and T27), 20 between rows, at the bottom of the screen. The day stands above its first message.
  - What the person said: `surface-card-plain`, radius 22, at most 80% wide, at the right, its pictures above it. What the agent said has no bubble. `ChatMarkdown` draws it, and what a Bot says in its bubble: headings, lists, tasks, code with its colors, tables that scroll sideways. In a bubble code and tables lie on `surface-canvas`. Code in a line has a small space at both ends and, on iOS, a rounded ground (`modules/code-ground`).
  - Steps: one quiet line, or the step itself when there is one. It opens to the steps, and a step to its output, its change or its result, read from the computer when it opens (`ChatSteps.tsx`).
  - A subagent: its name and task, then what it does. A notice: words in `fg-muted`, or a line across for a new conversation or a compaction.
  - The files of an earlier turn: one row that opens Changes, at the file when there is only one. Those of the last turn are on the result.
  - Last: what runs now with the time (`WorkingText`: light passes through the words, no mark and no spinner), queued messages with `Waits for this turn to end`, and messages on their way.
- Bottom card (`ChatBottom.tsx`): `surface-card`, in the same column with 20 at the sides. The light ([TabLight](../../primitives/tab-light/TabLight.spec.md)) is over it while the agent waits for the person (rule T19). Above the message field stands one thing, the first of: text in the terminal that nobody sent, a connection problem, the question ([RequestCard](../request-card/RequestCard.spec.md)), the agent's own screen (`ChatPanelView.tsx`), an answer from another device for a minute, tasks and background work (`ChatWork.tsx`). A hairline parts it from the field, except under a few soft options and an answered question, whose own blocks do.
- Result (`ChatNextStep.tsx`, rule T20): after a turn that changed files the card is the result, without the message field: the files, then `Change something…` and `Looks good`, 48 high beside each other. `Change something…` brings the field back with the keyboard; `Looks good` leads to what waits next. A result that was there when the chat opened is not a card.
- Message field (`ChatField.tsx`): one line between `+` and Send. While nothing is written the microphone stands in the place of Send, where the device can dictate; a tap starts it and the next one ends it. A longer draft lifts to the card's full width, up to four lines, then scrolls. Send says how many answers are ticked. Stop takes its place while the agent works and there is nothing to send. What is typed for the agent's own screen never enters the draft, and a secret shows as dots. In the chat with a Bot the microphone stands before Send, and in its place while there is nothing to send.
- The agent's own screen: its lines keep their columns and move sideways together, at most 14 lines high. Below are its keys with the agent's words, and the arrow keys as one control as wide as the card. When Sigo cannot read the conversation, the screen takes the place of the messages.
- Above the card: files after `@` (`ChatPicker.tsx`), the agent's commands and skills after `/` or `$` (`ChatCommandPicker.tsx`), after an answer the row `Next, 2 left` with the next question, or `Back to Terminals` when nothing waits (rule A11), and the way back to the latest message (`JumpToLatest`). The terminal has the same button while it is scrolled up, with `Go to the end` as its label.
- `Model and limits` is a sheet of the screen's menu (`ChatSettingsSheet.tsx`): the agent's settings, their choices, and its limits.

## Variants

- `platform=ios`: 28 radius on the card, 26 on what stands above it, 50 high field and options, a `line-glass` edge and a shadow.
- `platform=android`: Material sizes and weights (`useChatLook.ts`): 28 radius on the card, 24 above it, 56 high field, 48 high options.
- On a tablet with a keyboard attached (iPad), the options show their number, and the keys 1 to 9 choose while the field is empty and has no focus.

## States

- `platform`: ios / android
- `state`: question / longOptions / many / several / longList / permission / panel / page / password / signIn / unsent / stopFailed / notSent / answeredElsewhere / next / home / working / steps / plan / agents / queued / result / blocks / typing / mention / commands / commandsMore / commandsFilter / commandsLoading / commandsNone / commandsFailed / codexCommands / codexSkills / image / attach / menu / settings / settingsModel / settingsEffort / older / loading / loadingLong / notStarted / unavailable / error / offline / largeText

The Gallery draws them from [chat-states.ts](../../../dev/gallery/chat-states.ts), which has the messages as the computer sends them.

- The board states from `commands` to `codexSkills` are the `/` and `$` menu of [decision 0204](../../../../../../docs/design/decisions/0204-chat-commands-and-skills-from-the-agent.md). When it opens, its groups and order, and what a tap does come from `@sigo/commands/agent`, the same as on the other clients; `useChatCommands` reads the list. It is at most 320 high, ends below the header where there is less room, and scrolls. A newer list takes the place of an open one with the rows in sight kept where they are; a list belongs to one terminal, agent and folder. Without a list for this terminal there is no menu.
- A connection that comes back keeps the rows on the screen: no skeleton over rows that are there. The skeleton shows after 300 ms, `Still waiting for <computer>` after 8 seconds.
- A message, an answer or a key that did not go in says why where it was done. The words return to the field. Nothing is sent again by itself.
- A card that has just come up takes no tap for 600 ms.

## Props mapping

| Board      | Code                      | Notes                                                                                                                                               |
| ---------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform` | the device                | One component; sizes from `useChatLook`                                                                                                             |
| `w`        | the layout                | Drawing only: the size of the column and the space for the system above it                                                                          |
| `h`        | the layout                | Drawing only: the size of the column and the space for the system above it                                                                          |
| `top`      | the layout                | Drawing only: the size of the column and the space for the system above it                                                                          |
| `pane`     | the shell                 | Beside the list there is no Back, but the button that hides the list (`split/list-button.tsx`)                                                      |
| `fold`     | -                         | Pending (decision 0235): the lower half of a half-open iPhone Duo                                                                                   |
| `keys`     | `numberKeys`              | Given on an iPad with a keyboard attached                                                                                                           |
| `state`    | `snapshot`, `draft`, etc. | The phase of `snapshot.state.status` and `snapshot.connection`; `menu`, `settings`, `settingsModel`, `settingsEffort` and `attach` are the screen's |

Code also takes `chat` (the `ChatTerminal` that everything the person does goes to), `computer`, `offline`, `agentName` until the conversation says it, `folder`, `now`, `draft` with `onDraftChange`, `pictures`, `readPicture`, `searchFiles`, `onOpenChanges`, `next`, `onHome`, `numberKeys`, `newResult` (the last turn ended on this screen), `verdict` (what was said about it on Changes) and `dictation`.

## Tokens

- `surface-canvas`: the screen, also behind the bottom card
- `surface-card`: the bottom card, pickers
- `surface-card-plain`: what the person said and their pictures, code, tables, the files of an earlier turn
- `fill-key`: options, the next question
- `surface-modal`: the way back to the latest message
- `line-hair`: hairlines, and the line across of a notice
- `line-glass`: edge of the bottom card on iOS
- `line-control`: the ring of a step that waits or is in progress
- `fill-strong`: `Change something…`
- `fill-regular`: Stop, keys of a panel, settings, `Try again` for the commands
- `fill-primary`: Send, the first action
- `fg-on-primary`: words and icons on `fill-primary`
- `fill-faint`: code and output
- `fill-selected`: a pressed row
- `fill-key-active`: a pressed arrow key, option or next question
- `accent`, `fg-on-accent`: the microphone while it listens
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
- `font-mono`: code, commands, the agent's own screen

## Accessibility

- A row that opens is a button with `expanded`. Its label is the whole line.
- The working line reads without its time, so it is not announced every second.
- A command or skill reads its name, where it comes from, and what it does. A group's name is a header, and the line in place of the list is a polite live region.
- Problems are polite live regions. The skeleton is a progress bar named `Loading the conversation`.
- Send says `Send 2 answers`. While a picture is on its way it says so.
- The microphone says `Dictate`, and `Stop dictating` with `selected` while it listens.
- The light in `WorkingText` and the ring of the step in progress stand still with reduced motion.

## Do not

- Do not group, count or word anything the state already says.
- Do not keep a conversation on the device.
- Do not send a message, an answer or a key a second time by itself.
- Do not show the terminal key bar in Chat (decision 0034).
- Do not write literal color values.
