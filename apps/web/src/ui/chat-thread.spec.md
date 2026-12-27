---
board: ChatThread
component: apps/web/src/ui/chat-thread.tsx#ChatThread
---

# ChatThread (Web)

A conversation with an agent, over its terminal: the rows, and one card at the bottom with what waits and the message field (decisions [0198](../../../../docs/design/decisions/0198-everything-an-agent-asks-is-answered-in-chat.md), [0199](../../../../docs/design/decisions/0199-one-card-at-the-bottom-of-a-chat.md)). Board [ChatThread](../../../../docs/design/ChatThread.dc.html). It draws the Chat state of `sigo.chat.v1.ChatService` (ADR-0102) as it comes: the computer groups the rows and words them, and this component words only what depends on this device.

## Structure

- Column: at most 720 wide, centred, 20px gutters; the list scrolls over the whole width.
- Rows (`ChatStream`, `chat-rows.tsx`), by the kind of `ChatRow`, on the text of [ChatBlocks](../../../../docs/design/ChatBlocks.dc.html): `you` is a bubble at the right under its images, or a monospace line for a command; `reply` is Markdown; `steps` and `agent` are one line that opens; `notice` is a line, or a rule across the list for `divider`. The last row of a finished turn has the changed files with `Undo` and `View changes`, then the time and `Copy`.
- A line that opens (`chat-step.tsx`, board [ChatToolRow](../../../../docs/design/ChatToolRow.dc.html)) reads `ReadDetail` when it opens, and again when its row changes. Counts and the chevron stand right after the words.
- What runs now is the last line: the computer's words with a light over them, then the time (`.chat-light`). Reduced motion leaves the words still in `fg-muted`.
- The card: [ChatComposer](../../../../docs/design/ChatComposer.dc.html), with one of these above its field: a problem, a [request](./request-card.spec.md), the agent's own screen (`ChatPanel`, board [ChatPanel](../../../../docs/design/ChatPanel.dc.html)), or tasks and background work (`ChatSide`). Its menus open above the card (`chat-composer-menu.tsx`): files after `@`, and the agent's commands and skills after `/` or `$` (decision [0204](../../../../docs/design/decisions/0204-chat-commands-and-skills-from-the-agent.md)), with the rules of `@sigo/commands/agent`: groups or one ranked list, or one line of words that takes no key but Esc. A newer list keeps the chosen row. Under the card stand the agent's settings, a note and the limits (`ChatLimits`, board [ChatLimits](../../../../docs/design/ChatLimits.dc.html)).

## Variants

None. The phone has its own `ChatThread`.

## States

- `state`: question / described / longOptions / many / several / longList / permission / panel / page / password / signIn / unsent / notSent / answeredElsewhere / next / last / working / plan / agents / queued / result / older / newMessages / sent / loading / loadingLong / notStarted / unavailable / error / stopFailed / sendFailed / answerFailed / settingFailed
- `textSize`: 12 / 14 / 18

Connection and access: `failed` shows `This conversation did not load`, ten seconds without a reply `Still waiting for <computer>`, both with `Try again`. A computer that ended this browser's access, or whose Sigo has no Chat, shows one sentence and no field. A device that may only look sees everything, has no field and presses nothing.

## Props mapping

| Board         | Code                          | Notes                                                                                  |
| ------------- | ----------------------------- | -------------------------------------------------------------------------------------- |
| `state`       | `snapshot`                    | The phase of the status, the rows, the messages on their way, and the connection       |
| `textSize`    | —                             | The browser has one Chat text size                                                     |
| `requestMode` | `snapshot.state.status.phase` | The request of `asking`                                                                |
| `plan`        | `snapshot.state.status.tasks` | Folded above the message field                                                         |
| `next`        | —                             | `Next: <name>` is not in the browser; the two next steps after a turn with changes are |
| `bare`        | —                             | Always inside the terminal's pane                                                      |

`chat` is the terminal's `ChatTerminal`, which every call goes through. `files` opens files and changes and finds them for `@`; without it nothing opens. `draftSlot` keeps the draft in memory between composers. `focused` is set when the person opened this view just now.

## Tokens

- `surface-card`: the list; `surface-popover` on `elevation-composer`: the card
- `fill-regular`: bubble; `fill-faint`: what a line opens to, and the changes card
- `fill-diff-added` / `fill-diff-removed`, `fg-diff-added` / `fg-diff-removed`: changes
- `line-hair`: dividers, and between the card's parts
- `fg`, `fg-muted`, `fg-subtle`: text, lines, times; `danger`: what failed
- `radius-bubble`, `radius-panel`, `radius-row`

## Accessibility

- The list is a region named `Conversation`. A request or panel that arrives moves no focus and is announced (rule A17). What runs now is not announced every second.
- When the person opens a chat that waits, the focus goes to the card, never to a button in it (rule A16); otherwise to the message field.
- The field keeps the focus while a menu is open and points at the chosen row. A row reads out its name, its source and what it does; the line in place of a list is a `status`, and `Try again` in it is a button beside it, not a row.
- A line that opens is a `button` with `aria-expanded`.
- A refusal is a `status` where the thing was done.

## Do not

- Do not regroup rows, count, or word anything that the state already says.
- Do not send anything again by itself, and do not keep a password.
- Do not write literal color values.

## Deviations

- A queued message has no `Take back`: `ChatService` has no call for it.
- The numbers of the options always show, and are fainter while they do not work, without the focus on the card (rule A6).
