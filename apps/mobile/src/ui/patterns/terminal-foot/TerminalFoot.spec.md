---
component: apps/mobile/src/ui/patterns/terminal-foot/TerminalNote.tsx#TerminalNote
---

# TerminalNote, TerminalChoices, TerminalBones (Mobile)

What Sigo puts over a terminal, above its key bar. Board [IOSTerminal](../../../../../../docs/design/IOSTerminal.dc.html), rules A2, A5, A11, T11, T17 and T19, [design decision 0234](../../../../../../docs/design/decisions/0234-the-phone-starts-with-terminals.md).

## Structure

- `TerminalNote`: `surface-card`, radius 26 (Android 24), padding 16/18/18. The title is 17/22 strong, with a small spinner while Sigo is at it; the line under it is 16/22 in `fg-muted`. At most one button, 50 high (Android 48), 16 under the line.
- `TerminalChoices`: the light in the middle, then the options in one row that scrolls sideways to the edges of the screen: `fill-strong`, at least 44 high (Android 48), radius 22 (Android 16), 6 between them. The number that the terminal shows stands in front in `fg-muted`. An option wider than the page wraps. They take the whole width of the terminal; a note stays in the column of 680 (rule T12).
- `TerminalBones`: twelve lines, 11 high, `fill-regular`, at the top of the page. They come after 300 ms.
- The row after an answer is `AfterAnswer` of [ChatThread](../chat-thread/ChatThread.spec.md).

## Variants

- `platform=ios`, `platform=android`: radius, weight and height as above. The edge and the shadow of the note are only on iOS.

## States

- Note: `busy` has the spinner and no button.
- Choices: they take no tap in the first 600 ms and while an answer is on its way (rule A6). Why an answer did not go in stands above them in `danger`.

## Props mapping

- `TerminalNote`: `title`, `text`, `busy`, `action`, `testID`.
- `TerminalChoices`: `answering` from `useChatAnswer`.

## Tokens

- `surface-card`, `line-glass`, `fill-strong`, `fill-regular`, `fg`, `fg-muted`, `danger`.

## Accessibility

- A note is an alert, and read politely while Sigo is at it.
- An option is a button with its number and all its words.

## Do not

- Do not resize the terminal for them: the page moves its last lines up, and the program keeps its size.
- Do not draw them over an open keyboard or the message box, except a note.
- Do not use them for a question with several answers, or with none to choose: the chat asks those.
