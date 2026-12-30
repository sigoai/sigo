---
id: 0200
title: "Terminal input on the phone: the terminal takes the keys, the message box opens above them"
group: Mobile (decided 2026-12-25)
date: 2026-12-25
---

# 0200 Terminal input on the phone: the terminal takes the keys, the message box opens above them

> Amended by [0234](./0234-the-phone-starts-with-terminals.md) (2026-12-29): the key bar and the message box stand 16pt from the edges, not 12pt, and the message box moves the last lines of the terminal up instead of covering them.

> 2026-12-25, decided by the owner: the input of the terminal page is the one of the Herdr mobile app, its look and its behavior. Measured on Herdr 1.0.9 on an iPhone 16. Replaces the input parts of [0128](./0128-mobile-terminal-message-box-first.md) and [0129](./0129-mobile-terminal-input-implementation.md). Board: [`IOSTerminal`](../IOSTerminal.dc.html).

## Background

- **Two ways of typing took turns.** The message box was the default, a full-screen program or a hardware keyboard switched to direct typing, and a switch by hand was remembered. The page changed under the person, and which way was on had to be read from a glyph.
- **The key bar was 84pt tall**, with a row of its own for turning pages, filled keycaps and no Enter.
- **The message box had two shapes** and four menus: expand, collapse, history, send options.
- **Ctrl and Alt only worked with keys of the bar.** Ctrl and then `c` on the keyboard sent a `c`.

## Decision

### 1. The terminal takes the keys

- Opening a terminal shows the terminal and the key bar. The keyboard button, or a tap on the terminal, raises the system keyboard for the terminal itself.
- The **message box** is a card the person opens with the last button and closes with the same button. Sending closes it too (§4). Nothing else opens or closes it: no full-screen program, no hardware keyboard. Each pane remembers it until the pane closes.
- iPhone, iPad and Android are the same.
- **Typed text is on screen at once**, also when the computer is far away. After the program has echoed the first character of a line as typed, the phone draws the next ones itself, underlined until the echo arrives. What a program does not echo as typed is never drawn: a password, a masked field, a command of a modal editor. Enter, Ctrl keys and anything the screen contradicts start over, and a character without an echo goes away when no echo has come for three seconds. With an echo under 30 ms nothing is drawn. iOS only so far.
- A key is a key: text typed into the terminal is never sent as a paste, also to a program in bracketed paste mode.

### 2. The key bar

- One row, 48pt, two capsules 8pt apart and 12pt from the edges, always there and never moving when the message box opens. 6pt under it is the keyboard or the safe area.
- The first capsule has three pages of six keys that **swipe sideways**, with three dots: `esc ctrl alt tab ⇧tab arrows`, `^C ^D ^Z ^L | ~`, `/ - home end pgup pgdn`. Keys are bare monospace glyphs.
- The second has **Enter**, the **keyboard** button and the **message box** button, 44pt each. Enter is left out while the keyboard is up, which has Return, or the message box is open, which has Send.
- Keys always go to the terminal at once, also over a draft.

### 3. Arrows, Ctrl and Alt

- The arrows key opens a bubble with four large keys. It stays open to walk through a menu, a held key repeats, and a tap beside it closes it. The page keys repeat too.
- Ctrl and Alt lock for one key and are tinted while locked. **The next key can come from anywhere**: the bar, the bubble or the keyboard. Text committed by an IME leaves the lock alone.

### 4. The message box

- The draft is on top, 16pt, and grows to six lines, then scrolls. Under it one row of tools: Paste, Attach (Camera, Photo library), Dictate, Send.
- **Return is a new line. Send sends**, then Enter. With an empty draft Send presses Enter.
- **Once a draft has arrived, the message box closes and the keyboard goes away**, so the answer is in view. A draft that did not arrive stays open with Retry.
- **A long press on Send** offers `Send with Enter` and `Type without Enter`. The second puts the draft into the terminal and closes the message box, to finish the line there.
- Opening it and closing it both put the keyboard away; the keyboard button or a tap on the text raises it again. The draft stays either way.
- The placeholder is `Message or command`. That sending takes control is not said: it is what happens everywhere.
- The message box has the keyboard's suggestions and autocorrect. It does not capitalize, and quotes and dashes stay as typed. Typing into the terminal has none of these.
- **Pictures wait in the message box**, from Attach or pasted, as 62pt thumbnails above the draft, each with its own way out. They stay when it closes. A photo is made no larger than 2560 pixels, because a camera original takes most of a minute to upload. Send uploads them first, each as its path in the program's input, then the text. One that does not arrive stays, with the text.
- **Dictate** is tapped on and off. `Getting ready…` stands above the draft until the microphone is open, or the progress of the download when the speech model of the language is not on the phone yet, then `Listening…` in the tool row, and the button is a filled Stop. The words appear in the draft as they are recognized. Send works meanwhile: it ends the recording and takes its last words along. Recognition is on the device; where a device cannot do that there is no button.

### 5. The size of the program

- The message box lies over the end of the terminal. Nothing behind it moves or resizes; what it covers is mostly the prompt of the agent, which it stands in for. The keyboard resizes it only for a full-screen program, as in 0129 §6.
- In the normal screen the terminal rises with the keyboard only as far as its last text and the cursor need. The first lines of a new shell stay in view instead of being pushed out by the empty rows below them.

## What stays from 0128 and 0129

Writing a draft does not take control, sending does; one draft is one bracketed paste; the draft and what was sent are kept per pane on the device, and ↑ on a hardware keyboard recalls it; the native text input of the terminal with its IME; literal text without autocorrect while typing into the terminal; the slot for answer chips above the input.

## Rationale

- A terminal is typed into. The page now starts as what it is, and the message box is one tap away for a prompt.
- A thing that only changes when it is pressed does not need to be explained.
- One row gives the terminal 36pt back, and swiping is how pages turn on a phone.

## Rejected alternatives

- **The message box first, restyled.** Keeps the automatic switching, which is the part that had to go.
- **A History button in the message box.** History is ↑ in the shell or the agent.

## Superseded old decisions

- [0128](./0128-mobile-terminal-message-box-first.md): §1, §2, §3, §5, the placeholder of §6, and "the terminal yields room" for the PTY of §7.
- [0129](./0129-mobile-terminal-input-implementation.md): the name `Insert without Enter` of §3, §4, §5, the full-screen part of §6 for the message box and its bottom alignment (§5 here), the History button of §7, and §8.

## Corresponding check rules

Unit tests: `terminalKeys.test.ts`, `TerminalKeyBar.test.tsx`, `TerminalMessageBox.test.tsx`, `terminal-observer-input-surface.test.tsx`, `terminal-observer-keyboard.test.tsx`, `predicted-echo.test.mjs`. Look and native input: `verify-mobile`.
