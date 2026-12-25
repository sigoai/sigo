---
id: 0129
title: "Mobile terminal input: how the message box and direct typing behave"
group: Mobile (decided 2026-12-12)
date: 2026-12-12
---

# 0129 Mobile terminal input: how the message box and direct typing behave

> **The input itself is replaced by [0200](./0200-terminal-input-like-herdr.md) (2026-12-25).** 2026-12-12, decided by the owner. Refines [0128](./0128-mobile-terminal-message-box-first.md) for the iOS and Android implementation. Board: [`IOSTerminal`](../IOSTerminal.dc.html) (`keyboard=down`; `overlay=sendMenu`, `history`, `switching`).

## Background

- 0128 defines one input surface with two ways of typing: the [Message box](../../../GLOSSARY.md) (default) and [Direct typing](../../../GLOSSARY.md). At the time of writing, phones had neither: the terminal view was read-only on phones, the reply box sent text without bracketed paste, the key bar hid behind a toggle, and the app did not know when a full-screen program was running.
- The owner's rule for this work: best possible experience, no legacy constraints, large changes accepted.

## Decision

### 1. Both platforms, same behavior

- iOS and Android ship together with the same rules. Only the native text input and IME code differ per platform.

### 2. Direct typing uses the terminal's own native text input

- Direct typing enables the native terminal view's text input (iOS `UITextInput`, Android `InputConnection`). There is no hidden text field acting as a proxy.
- IME composition (marked text) is drawn at the terminal cursor and the candidate window follows the cursor on both platforms. Android gains composing-text support to match iOS.
- Autocorrect, smart punctuation and suggestions are off. Return sends Enter; while IME text is marked, Return commits the candidate.
- The first key while observing takes control ([0012](./0012-implicit-take-control.md)); uncommitted IME composition does not.

### 3. Message box sending

- One draft is sent as one unit, even when it is split across several transport records.
- If the program enabled bracketed paste, the draft is sent wrapped in one bracketed paste, then Enter.
- If not, newlines become carriage returns and the text is sent, then Enter. A single-line draft is the text plus Enter either way. No warning dialog.
- Long-pressing Send offers `Insert without Enter`: the draft goes to the terminal without Enter and the surface switches to direct typing, so the user can finish the line there (completion, editing arguments).
- Text input settings: autocorrect, autocapitalize and smart punctuation off; IME and dictation on.

### 4. The key bar is permanent and literal

- While the keyboard is up, the key bar sits directly above it in both ways of typing, at the same place. The separate keys toggle is removed.
- Key bar keys always go to the terminal immediately, also while the message box holds a draft. Tab and arrows never act on the draft.
- With the keyboard down, the bottom row shows the key bar and the input switch.

### 5. Switching between the two

- Default is the message box, also at a shell prompt. Tab completion and history keep working through the key bar.
- Entering a full-screen program (alternate screen) switches to direct typing; leaving it switches back, unless the user switched by hand while it was open. The screen state comes from the terminal emulator itself, so it is correct even when the device connects while a full-screen program is already running.
- Attaching a hardware keyboard switches to direct typing; detaching switches back, unless the user switched by hand.
- A manual switch is remembered per pane until the pane closes.
- The switch button sits at the leading edge of the bottom row (0128 §1). The keyboard stays up, the two controls crossfade, and a light haptic confirms the switch.

### 6. The terminal yields room without reflowing agent output

- In the normal screen, opening the keyboard does not resize the PTY. The viewport is bottom-aligned so the cursor row and the last lines stay visible above the input rows.
- In a full-screen program, the PTY resizes to the space above the input rows (while this device holds control), so status lines and the bottom of the program stay visible.
- This keeps agent output from re-wrapping on every keyboard toggle and keeps other viewers' terminal size steady.

### 7. Drafts and history

- The draft is kept per pane on the device, survives disconnects, other devices' input and app restarts, and is cleared when it is sent or the pane closes.
- Each pane keeps its last 50 sends on the device. With a hardware keyboard, ↑ in an empty message box recalls them; on the soft keyboard, the expanded toolbar has a History button. The key bar ↑ always goes to the terminal.

### 8. One composer for Chat and terminals

- The message box is the Chat composer with a terminal configuration, not a separate component, so `/` commands, `@` files, long-paste collapsing and images behave the same ([0128 §8](./0128-mobile-terminal-message-box-first.md)). The input switch, `Insert without Enter` and the answer-chip slot are terminal-only additions.

### 9. Not in this round

- **Answer chips** (0128 §4) need detection of each agent's choice prompts and ship separately. This round reserves the slot above the message box.
- **Predictive local echo** for direct typing (as in mosh) ships separately, if latency measurements call for it. It is risky in full-screen programs and at password prompts, which are where direct typing is used most.

## Rationale

- The native text input is the only way to get correct IME composition, candidate placement and deletion behavior; proxy text fields are the main source of CJK bugs in mobile terminals.
- A key bar whose keys always mean the same thing is predictable; the switch and `Insert without Enter` cover the cases where a draft needs the terminal's own line editor.
- Resizing only for full-screen programs gives both: agent transcripts that do not jump, and TUIs that fit the visible space.
- Reading the screen state from the emulator avoids wrong guesses after reconnecting.

## Superseded old decisions

None. 0128 stays in force; this record adds the behavior it left open.

## Corresponding check rules

Pending check: unit tests for the switching rules and the bytes each send produces; device verification on iOS and Android with PTY probe evidence for CJK direct typing, bracketed-paste sends and resize behavior ([acceptance.md](../../agents/acceptance.md)).
