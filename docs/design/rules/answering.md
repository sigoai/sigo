# Rules: answering and approving

What holds **now** when someone answers an agent, a Bot or a person. Read this page before you draw or build a screen where people answer; you do not need the decisions behind it. They say why, and the last column links them.

A rule with a name in the Check column fails `pnpm design:check` when a board breaks it. The others are checked by eye.

## The test

Before anything else, ask: **could a tired person press the wrong thing here, and could they take it back?** If yes and no, the screen is not done.

## Rules

### What the card shows

| #   | Rule                                                                                                                                                                                                                                                                                                                  | Check                  | Why                                                                                                                                           |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | A card says who asks, where, since when, and the whole question. In a chat, who and where are already on the screen, so the question is enough.                                                                                                                                                                       |                        | [0169](../decisions/0169-one-main-line-and-home.md)                                                                                           |
| A2  | **An option shows all its words.** It wraps; its key stays on the first line. Never an ellipsis.                                                                                                                                                                                                                      | `answer-whole-option`  | [0173](../decisions/0173-answers-that-cannot-go-wrong.md)                                                                                     |
| A3  | A key is always next to the words it stands for. Bare `1` `2` `3` appear only where the end of the terminal is visible.                                                                                                                                                                                               |                        | [0057](../decisions/0057-mobile-inbox-cards-match-desktop.md)                                                                                 |
| A4  | When Sigo cannot read the options, it does not guess. The card says so and has one button, to the terminal.                                                                                                                                                                                                           |                        | [0057](../decisions/0057-mobile-inbox-cards-match-desktop.md), [0141](../decisions/0141-every-agent-request-answered-in-chat-and-bot-chat.md) |
| A5  | **No option stands out.** Options keep the agent's order and words, and look the same. A filled button is for actions Sigo names itself. Desktop: at most three short ones (28 characters, no descriptions) are buttons in one row; all others are rows. Phone: rows without a key number, and chips in the terminal. | `answer-equal-options` | [0174](../decisions/0174-options-are-equal-and-answered-where-they-are-read.md), [0169](../decisions/0169-one-main-line-and-home.md)          |

### Giving the answer

| #   | Rule                                                                                                                                                                                                                                                                                                                                                                | Check                 | Why                                                                                                                                        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| A6  | `1` to `3` answer only while the message field is empty and does not have the focus, and only after the card has been in front for 600ms. A held key counts once. A card shows its keys only while they work. `⏎` picks an option only after the arrow keys moved to it. Clicks are not delayed; on the phone, a card that has just come up takes no tap for 600ms. |                       | [0173](../decisions/0173-answers-that-cannot-go-wrong.md), [0174](../decisions/0174-options-are-equal-and-answered-where-they-are-read.md) |
| A7  | **`⌘⏎` belongs to one card:** the one with the keyboard focus. Only that card shows it. While a message field has the focus, it answers no card.                                                                                                                                                                                                                    | `answer-one-shortcut` | [0173](../decisions/0173-answers-that-cannot-go-wrong.md)                                                                                  |
| A8  | **A guardrail looks the same everywhere.** Where it can be approved, it shows the rule and the action word for word. It has no number keys. `Approve` is a click, or `⌘⏎`; a bare `⏎` never approves.                                                                                                                                                               | `answer-guardrail`    | [0050](../decisions/0050-bot-chat-and-cards.md), [0173](../decisions/0173-answers-that-cannot-go-wrong.md)                                 |
| A9  | A swipe never answers. It holds only harmless actions, such as mark as read.                                                                                                                                                                                                                                                                                        |                       | [0014](../decisions/0014-swipe-harmless-actions-only.md)                                                                                   |
| A10 | From the lock screen, only a question can be answered. A guardrail, a delivery and an error can only be opened.                                                                                                                                                                                                                                                     |                       | [0053](../decisions/0053-mobile-bots.md)                                                                                                   |

### After the answer

| #   | Rule                                                                                                                                                                                                                                                                   | Check | Why                                                                                                                                                                                                    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A11 | The card leaves at once. On the phone the next one takes its place. On the desktop the tab stays, and what waits next is the first row under `Needs you`; a notice may offer it. Nobody has to look for it.                                                            |       | [0169](../decisions/0169-one-main-line-and-home.md), [0179](../decisions/0179-tabs-on-top-places-and-agents.md)                                                                                        |
| A12 | An answer given on the phone's Home or on the first page of the Web workbench, and one given to a person on Workspaces or Explainers, can be taken back for five seconds: a notice with `Undo`, and `⌘Z`. An answer given in the chat or the terminal is sent at once. |       | [0173](../decisions/0173-answers-that-cannot-go-wrong.md), [0174](../decisions/0174-options-are-equal-and-answered-where-they-are-read.md), [0179](../decisions/0179-tabs-on-top-places-and-agents.md) |
| A13 | The first answer wins on every device. On the others the card stays for a moment, neutral, and says `Answered on iPhone` and what was chosen. A later tap does nothing.                                                                                                |       | [0092](../decisions/0092-request-card-answered-elsewhere.md)                                                                                                                                           |
| A14 | An answer that could not be sent brings the card back with `Not sent` and the reason. Sigo never sends it again by itself.                                                                                                                                             |       | [0169](../decisions/0169-one-main-line-and-home.md)                                                                                                                                                    |

### Where the focus is

| #   | Rule                                                                                                                                                                                                                             | Check | Why                                                                                                                                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| A16 | What opens because it needs you has the focus on its card, never on a button in it: a tab, a Bot, Workspaces or Explainers. Opened for any other reason, a chat has the focus in its message field.                              |       | [0174](../decisions/0174-options-are-equal-and-answered-where-they-are-read.md), [0179](../decisions/0179-tabs-on-top-places-and-agents.md) |
| A17 | On Web, a request that arrives in a chat leaves the keyboard to someone who is writing: the message field has text, is composing, or was typed in within the last 1.5 seconds. It shows, is announced, and the user moves to it. |       | [0186](../decisions/0186-web-request-leaves-the-keyboard-to-a-writer.md)                                                                    |

### Color

| #   | Rule                                                                                                                                                                                 | Check                                                      | Why                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| A15 | Red (`status-attention`) means needs you. The only other red is an error or a button that destroys something (`danger`). The request card itself is neutral: its words say it waits. | `pnpm tokens:check` keeps boards from defining `status-*`. | [0008](../decisions/0008-agent-status-colors.md), [0116](../decisions/0116-chat-quiet-by-default.md) |

## Where each thing can be answered

| Place                                   | Question                                                | Options not readable | Guardrail                  | Delivery                |
| --------------------------------------- | ------------------------------------------------------- | -------------------- | -------------------------- | ----------------------- |
| Web: the first page, the card           | On the card                                             | `Open in terminal`   | Not here; it is a Bot's    | Not here; it is a Bot's |
| Web: the sidebar                        | Opens it                                                | Opens it             | Opens the Bot chat         | Opens the Bot chat      |
| Desktop: the sidebar, a tab             | Opens it                                                | Opens it             | Opens the Bot chat         | Opens the Bot chat      |
| Desktop and Web: Workspaces, Explainers | On the card, what a person asks                         | -                    | -                          | -                       |
| Desktop: Chat                           | Above the message field                                 | `Open terminal`      | Not here; it is a Bot's    | Not here; it is a Bot's |
| Desktop and Web: Bot chat               | On the card                                             | Typed reply          | On the card (A8)           | On the card             |
| Phone: Home, the card                   | On the card                                             | `Open terminal`      | `Review`                   | `Review`                |
| Phone: Home, a row                      | Opens it                                                | Opens it             | `Review`                   | `Review`                |
| Phone: Chat                             | On the card, with `Open terminal` below it              | `Open terminal`      | Not here; it is a Bot's    | Not here; it is a Bot's |
| Phone: terminal                         | Chips above the message box                             | Keys                 | Not here; it is a Bot's    | Not here; it is a Bot's |
| Phone: long press on an agent's row     | Options with their words, below the end of the terminal | `Open terminal`      | Not here; it is a Bot's    | Not here; it is a Bot's |
| Phone: lock screen                      | Options with their words, then Face ID                  | Opens it             | Opens it (A10)             | Opens it (A10)          |
| Phone: Bot chat                         | On the card                                             | Typed reply          | On the card, by a tap (A8) | On the card             |

`Review` opens the Bot chat with that card in view and the focus on it. On the phone `Other reply…` is not an option of its own: the message field below the card says `Or answer in your own words`.

## Words

| Use                             | For                                               | Not                    |
| ------------------------------- | ------------------------------------------------- | ---------------------- |
| `Needs you`                     | The state, and what is counted                    | `Waiting for you`      |
| `Waiting for reply · 4 min`     | The line above a question: how long it has waited | `Pending`              |
| `Approve`, `Decline with note…` | A guardrail                                       | `Yes`, `OK`, `Confirm` |
| `Accept`, `Request changes…`    | A delivery                                        | `Approve merge`        |
| `Later`                         | Put a card at the back                            | `Skip`, `Dismiss`      |
| `Not sent`                      | An answer that did not leave                      | `Failed`, `Error`      |
| `Answered on iPhone`            | Answered elsewhere                                | `Expired`              |

## Boards that show it

`DeskShell` · `DeskWorkspaceWaiting` · `RequestCard` · `BotDecisionCard` · `ChatThread` · `DeskBotChat` · `DeskTries` · `PhoneHome` · `IOSInbox` · `IOSChat` · `IOSBotChat` · `IOSTerminal` · `IOSQuickReply` · `IOSLockScreen` · `AndroidInbox`

When a rule here changes, go through these boards in the same change.

## Not settled

Nothing at the moment. When decisions disagree or say nothing, list it here and ask the owner; do not pick an answer while drawing.
