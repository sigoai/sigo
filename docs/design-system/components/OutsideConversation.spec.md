---
board: OutsideConversation
---

# OutsideConversation (Pending Implementation)

What people said with a Bot in one thread of a chat app, for its owner to read. It fills Bot home on Desktop and Web, and a page of its own on the phone. Board [OutsideConversation](../../design/OutsideConversation.dc.html), the phone's page [IOSOutsideConversation](../../design/IOSOutsideConversation.dc.html), [decision 0219](../../design/decisions/0219-outside-conversations-are-read-in-bot-home.md), [ADR-0105](../../adr/0105-outside-conversations.md). Built by SIGO-1341.

## Structure

- A list of messages, all at the left: the mark of who said it (18px, phone 24px), the name and the time, then the text. Desktop text is 15 / 24, iOS 17 / 22, Android 16 / 22.
- Desktop and Web have the source label above the first message; the phone has it in its bar.
- Images and files of a message stand between its name and its text ([BotAttachments](./BotAttachments.spec.md), [decision 0237](../../design/decisions/0237-images-and-files-stand-with-their-message.md)).
- What the Bot read for an answer is one quiet line above the answer.
- In the place of a message field is a quiet block: where to write instead, and at most one button. Desktop `fill-faint` and `radius-card`, phone `surface-card` with a full-width button.

## Variants

`platform` changes type sizes, corner radius, target height and the direction of the block at the bottom.

## States

- `platform`: desk / ios / android
- `state`: idle / asked / working / stopped / notStopped / fresh / forgotten / ended / offline / loading / loadingLong / failed / pictures

`working` has `Stop`; `idle`, `asked` and `stopped` have `Start fresh…`. `fresh`, `forgotten`, `ended` and `offline` have no button. After the next message, `fresh` and `forgotten` are `idle` again, with their line where it was. The host shows `loading` only after 300 ms, and `loadingLong` after 10 seconds.

## Props mapping

| Board      | Code    | Notes                              |
| ---------- | ------- | ---------------------------------- |
| `platform` | -       | Separate Web and Mobile components |
| `state`    | Pending | From the conversation and its turn |

## Tokens

- `surface-pane`, `surface-grouped`: behind the messages on Desktop and on the phone
- `fill-faint`, `surface-card`: the block at the bottom
- `fill-regular`, `fill-strong`: `Stop` and `Start fresh…`
- `fill-primary`, `fg-on-primary`: `Try again`
- `fg`, `fg-muted`, `fg-subtle`: text

## Accessibility

- The messages are an ordered list. What the Bot does now, and every notice, is a `status`.
- Names, titles and messages are other people's text: each is isolated for its writing direction, and none is read as markup.

## Do not

- Do not add a message field, not even a disabled one.
- Do not put anyone's messages at the right.
- Do not take the source label apart.
