---
board: ChatPanel
---

# ChatPanel (Pending Implementation)

What an agent shows and Sigo cannot read as a question: the agent's own screen, live, above the message field, with a button for each key it takes. Board [ChatPanel](../../design/ChatPanel.dc.html), mounted by [ChatThread](../../design/ChatThread.dc.html) and [IOSChat](../../design/IOSChat.dc.html). Decision [0198](../../design/decisions/0198-everything-an-agent-asks-is-answered-in-chat.md).

## Structure

- No frame of its own: it is the upper part of the card at the bottom of the chat, above the message field (decision [0199](../../design/decisions/0199-one-card-at-the-bottom-of-a-chat.md)). `whole` stands on the ground of the chat.
- The screen: Desktop 12 / 18, at most 15 lines; phone 13 / 19, at most 14. More lines scroll. A line never wraps: where the screen is wider than the panel, all lines move sideways together.
- The buttons: the agent's own line of key hints, in its words and order, all alike. Desktop 28px with the key behind the words; phone 44pt (48dp on Android) without it. The arrows are one control: right after the words on Desktop, a row of its own on the phone.
- `stop` and `whole` have a sentence above the screen that says why it is there.

## Variants

`platform` changes sizes and whether keys show (rule T11).

## States

- `platform`: desk / ios / android
- `panel`: menu / page / password / signIn / stop / whole

## Props mapping

| Board      | Code | Notes                                                                |
| ---------- | ---- | -------------------------------------------------------------------- |
| `platform` | —    | Pending                                                              |
| `panel`    | —    | Pending: `screen`, `keys` and `link` of the `panel` phase (ADR-0102) |
| `title`    | —    | Empty when the page around it already says why the screen is shown   |

## Tokens

- `fg-terminal`, `fg-terminal-dim`: the screen
- `fill-regular`: the keys
- `fill-primary`, `fg-on-primary`: `Open sign-in page`, the one button Sigo names itself

## Accessibility

- The screen is a `log` with the agent's name and can take the focus to scroll. The buttons are a `toolbar`; an arrow is named by its direction.
- While the message field is empty, the keys work from the keyboard.

## Do not

- Do not guess what a line means, and do not make a line a button.
- Do not keep a password as a draft or show it.
- Do not change the size of the terminal for it.
