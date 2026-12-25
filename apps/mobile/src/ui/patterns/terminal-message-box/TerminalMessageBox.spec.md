---
component: apps/mobile/src/ui/patterns/terminal-message-box/TerminalMessageBox.tsx#TerminalMessageBox
---

# TerminalMessageBox

The card above the key bar for writing a prompt before it is sent ([IOSTerminal](../../../../../../docs/design/IOSTerminal.dc.html), decision [0200](../../../../../../docs/design/decisions/0200-terminal-input-like-herdr.md)). The Chat view has its own composer ([ChatThreadComposer](../chat-thread/ChatThreadComposer.tsx)).

## Structure

- Card: `surface-float`, radius 26, 0.5pt `line` border, padding 12 / 14 / 6.
- Optional `header` for draft notices.
- Pictures: a sideways row of 62pt thumbnails, radius 10, 8pt apart, with an 18pt remove button in the corner.
- `Getting ready…` while dictation starts, or `Downloading <language> speech… 13%` while its speech model arrives.
- Draft: `callout` text, up to six lines, then it scrolls.
- Tools, 8pt under it, 40pt each with 4pt between: Paste, Attach, room for the status label, Dictate, Send.

## Variants

- Attach is a pull-down menu on iOS and a sheet on Android (`ActionMenu`).
- Send opens `Send with Enter` and `Type without Enter` on a long press (`ContextMenu`), also with an empty draft.

## States

- Empty: Send still works and presses Enter.
- `ready=false`: Send is off, the draft stays editable.
- `sending`: a spinner takes the place of Send, and pictures cannot be removed.
- `dictation.state`: `preparing` and `listening` lock the draft, which shows what is recognized; Dictate becomes a filled Stop; Send ends the recording and sends. `Listening…` takes the place of the status label.
- `readOnly`: only the draft and the status label are left.

## Props mapping

| Board             | Code            | Notes                                             |
| ----------------- | --------------- | ------------------------------------------------- |
| `state=message`   | `value=""`      |                                                   |
| `state=writing`   | `value`         |                                                   |
| `state=draft`     | `value`         | Six lines                                         |
| `state=attach`    | `onAttach`      | The menu is the system's                          |
| `state=picture`   | `pictures`      |                                                   |
| `state=sendMenu`  | `onSend(false)` | `Type without Enter`                              |
| `state=dictating` | `dictation`     | Left out where the device cannot recognize speech |
| Paste             | `paste`         | The system paste control, passed in by the host   |

## Tokens

- `surface-float`, `line`: card
- `fg`, `fg-muted`: draft, placeholder, tools, status label
- `fill-primary`, `fg-on-primary`, `fill-strong`, `fg-disabled`: Send
- `accent`, `fg-on-accent`: Dictate while recording, `Listening…`
- `fill-primary`, `fg-on-primary`: remove button of a picture

## Accessibility

- The placeholder is the input's label. All tools are named buttons with targets of at least 44pt.
- Pictures and their remove buttons are numbered. `Getting ready…` and `Listening…` are announced.
- Dictate reports `selected` while recording; Send reports `busy` while sending.

## Do not

- Do not send from the Return key: it is a new line.
- Do not turn on autocapitalize or smart punctuation: quotes, dashes and names are literal. Suggestions and autocorrect are on, as this is where prose is written; the terminal itself has neither.
- Do not upload, record or paste here; the host does.
