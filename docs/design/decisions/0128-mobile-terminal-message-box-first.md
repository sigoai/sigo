---
id: 0128
title: "Mobile terminal input: message box first, direct typing when the terminal needs it"
group: Mobile (decided 2026-12-12)
date: 2026-12-12
---

# 0128 Mobile terminal input: message box first, direct typing when the terminal needs it

> 2026-12-12, decided by the owner. Replaces the "Terminal page input" section of [0060](./0060-mobile-inbox-density-and-terminal-input.md). Board: [`IOSTerminal`](../IOSTerminal.dc.html) (`input`, `composer`), [`IOSCompose`](../IOSCompose.dc.html) (full height). **The input itself is replaced by [0200](./0200-terminal-input-like-herdr.md) (2026-12-25).** Refined for the iOS and Android implementation by [0129](./0129-mobile-terminal-input-implementation.md).

## Background

- [0060](./0060-mobile-inbox-density-and-terminal-input.md) made the phone terminal page type straight into the PTY and moved long text to a separate Compose sheet. The app shipped an inline message box above the key bar instead, and the boards drew neither the box nor how the two ways of typing relate.
- On a phone, typing straight into the PTY pays a network round trip per key (typos and Backspace included), loses iOS autocorrect, text selection and cursor dragging, and can only imitate the CJK IME preedit. Dictation, paste and images need a detour.
- Most phone work in a terminal is writing a prompt to an agent or answering its question. Operating a full-screen TUI (vim, less, htop) is the exception.

## Decision

### 1. One input surface, two ways of typing

- **Message box** (`input=box`, default): a native text field above the key bar. Text is edited locally with the system keyboard (autocorrect off, IME, dictation, selection) and sent as one bracketed paste followed by Enter.
- **Direct typing** (`input=keys`): no text field; the system keyboard types straight into the PTY and CJK IME preedit is drawn inline at the terminal cursor, as in 0060.
- The two are one surface, not two pages. A single switch button sits at the leading edge of the bottom row: `Type in terminal` (keyboard glyph) in the message box, `Use message box` (text field glyph) in direct typing. The keyboard stays up across the switch.

### 2. The key bar always types straight into the PTY

- The paged key bar (esc, ctrl, alt, tab, ⇧tab, arrows; page 2 navigation) sits directly above the system keyboard in both ways of typing and never moves when switching. Its keys go to the PTY immediately, also while the message box holds a draft, so single keys never need a switch.
- The message box sits above the key bar; answer chips (§4) sit above the message box.

### 3. Which way of typing is used

- Default is the message box.
- The page switches to direct typing by itself while the terminal is in the alternate screen (full-screen TUI) and back when it leaves, unless the user switched by hand in that screen.
- With a hardware keyboard attached (iPad, Bluetooth), direct typing is the default; there is no soft keyboard to work around.
- A manual switch is remembered per pane until the pane closes.

### 4. Answer chips for agent choices

- When the agent shows a numbered choice ([Needs you](../../../GLOSSARY.md)), the options appear as chips above the message box: one tap sends that option's key and Enter. The last chip, `Other reply…`, focuses the message box.
- Chips are shown in the message box only; in direct typing the user answers with keys.

### 5. Three heights, one draft

- **Line** (`composer=line`): one row; the keyboard Return key is labeled `send` and sends. With IME text still marked, Return commits the candidate and does not send.
- **Expanded** (`composer=expanded`): grows with the text up to six lines, shows attachments and a toolbar (Paste, Photos, Insert snippet, Dictate); Return inserts a newline and the Send button sends. It opens on a newline paste, an attachment, or dragging the box up.
- **Full** ([`IOSCompose`](../IOSCompose.dc.html)): dragging up again opens the full-height sheet for long text. It is the same draft; collapsing keeps it. `IOSCompose` is no longer reached from a separate Compose button.
- The draft survives disconnects and input from other devices ([0016](./0016-draft-kept-after-other-input.md)).

### 6. Typing does not take control; sending does

- While observing, focusing the message box and writing a draft does not take control. Sending (or a key bar key, or a direct-typing key) takes control implicitly ([0012](./0012-implicit-take-control.md)). The placeholder says so while observing: `Message · sending takes control`.

### 7. The terminal yields room

- While the input surface and keyboard are up, the terminal viewport ends above the topmost input row (chips, box or key bar) and is bottom-aligned, so the cursor row and the agent's last lines stay visible. No input row overlaps terminal text.

### 8. Message box behaviour matches the Chat composer

- `/` opens the agent's commands, `@` picks a file, long pastes collapse to `[Pasted text #n]` ([0099](./0099-chat-composer-commands-and-long-pastes.md)); images upload to the computer and attach as paths ([0090](./0090-chat-composer-files-and-images.md)); ↑ in an empty box recalls earlier sends to this pane.

## Rationale

- The phone's best text input is the native text field; the terminal gets whole, correct lines instead of keystroke streams.
- Keeping the key bar live in both ways of typing removes the most common reason to switch at all; automatic switching on the alternate screen covers the rest.
- Answering an agent's question is the most frequent phone action; chips make it one tap.
- One surface with three heights replaces a page jump with a drag and never loses the draft.

## Superseded old decisions

- [0060](./0060-mobile-inbox-density-and-terminal-input.md) "Terminal page input": "tapping the terminal or the keyboard button brings up the system keyboard, and keys go straight into the terminal" is now direct typing, no longer the default; the separate Compose button is gone and Compose is the full height of the message box.
- [0015](./0015-mobile-terminal-input-bar.md) stays superseded: the message box is one row in a surface that switches away, not an always-on reply bar with its own ⏎ button.

## Corresponding check rules

Pending check: no automated check yet; relies on design review. Boards: [`IOSTerminal`](../IOSTerminal.dc.html) states `input=box|keys` × `composer=line|expanded`, [`IOSCompose`](../IOSCompose.dc.html).
