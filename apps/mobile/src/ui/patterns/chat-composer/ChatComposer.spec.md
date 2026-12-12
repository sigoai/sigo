---
component: apps/mobile/src/ui/patterns/chat-composer/ChatComposer.tsx#ChatComposer
---

# ChatComposer

Shared bottom capsule composer on mobile: multiline text input, send/stop toggle, optional attachment chip, attach button, and optional header and footer slots. The terminal message box is this composer with a terminal configuration (decision 0129 section 8): its footer holds the input switch and key bar row. Shared between [ChatThread](../chat-thread/ChatThread.spec.md) and [IOSTerminal](../../../../../../docs/design/IOSTerminal.dc.html); see [TerminalKeyBar](../terminal-key-bar/TerminalKeyBar.spec.md) for terminal usage.

## Structure

- Root: vertical gap 10; `float` (default) adds horizontal `gutter`, top 20, bottom safe area, and an upward fade from `fadeColor`; `inline` renders only the capsule.
- Optional `header`: slot above the capsule (notices on the terminal screen).
- Optional `footer`: slot below the capsule (the terminal page's input switch and `TerminalKeyBar` row).
- Optional attachment chip: 36pt capsule showing filename, size/status, and remove button; red outline on error.
- Input row: capsule (min height 48, radius 24, `surface-float`, horizontal padding 16 / 6) containing optional attach/system action, multiline input, optional inline `statusLabel` (e.g., `Unsent` when disconnected), and send button; when `busy`, the send button yields to a circular stop button outside the capsule.
- Send button: 36pt circle, `fill-primary` with `fg-on-primary` arrow; switches to `fill-strong` + `fg-disabled` when disabled due to empty draft or not ready; `sending` keeps `fill-primary` with a same-sized spinner for contrast.
- The 36pt Send button expands its hit target to 44pt via `hitSlopFor(36)`.

## Variants

- `placement=float / inline`
- `busy`: replaces Send with Stop
- `sending`: displays spinner and blocks duplicate sends

## States

- Empty vs. non-empty draft: Send is disabled on empty drafts unless empty send is allowed.
- `ready=false`: Send is disabled while the input stays editable.
- `locked`: clears input and disables editing.
- `readOnly`: keeps draft visible for review without allowing edits or sends (e.g., when a terminal has ended).
- `statusLabel`: renders subtle inline text inside the capsule immediately left of the send button (e.g., `Unsent` during `IOSStateReconnect`).
- `attachment`: renders chip; `invalid` adds error border.
- `returnSends` (line mode, decision 0128 section 5): the keyboard Return key is labeled `send` and sends like the Send button; IME marked text is committed by the system without a submit, so Return then only commits. The terminal passes it while the draft has no newline.
- `inputHidden`: hides the input row while header and footer stay (terminal direct typing); when given, the row crossfades (`motionDurations.inputSwitch`, instant under Reduce Motion).
- `inputRef` / `onFocus`: let the terminal move focus into the box when switching, so the keyboard stays up.
- `autoCapitalize`, `autoCorrect`, `spellCheck`, `smartPunctuation`: text input settings. The terminal message box passes `none` / `false` for all four (decision 0129 section 3); IME and dictation stay on. `smartPunctuation={false}` also turns off iOS smart insert/delete and auto-correction, because iOS derives smart quotes and dashes from auto-correction.

## Props mapping

| Board (IOSTerminal) | Code                             | Notes                                                                   |
| ------------------- | -------------------------------- | ----------------------------------------------------------------------- |
| Message label       | `placeholder`                    | Also the input's accessibility label                                    |
| `placeholder`       | `placeholder`                    | `Message · sending takes control` while observing, `Message` in control |
| Attach image button | `leadingAction` / `onPickUpload` | Terminal passes system paste control; generic chat uses `onPickUpload`  |
| Input switch + keys | `footer`                         | Terminal passes `TerminalKeyBar` with `inputSwitch` (no keys toggle)    |
| Dictation button    | —                                | Omitted; handled by system keyboard (SIGO-142)                          |
| Send button         | `onSend`                         | Same semantics                                                          |
| Inline status label | `statusLabel`                    | Optional subtle label left of Send (`Unsent` on `IOSStateReconnect`)    |
| `{{keys}}` bar      | `footer`                         | Caller passes `TerminalKeyBar`                                          |
| `send` Return key   | `returnSends`                    | Line mode only                                                          |

## Tokens

- `surface-float`: capsule background
- `surface-card`: attachment chip background
- `fill-primary`: send button fill
- `fill-strong`: disabled send fill
- `fill-regular`: stop and attach button fill
- `fg`: input text
- `fg-muted`: secondary icons
- `fg-subtle`: placeholder and metadata
- `fg-disabled`: disabled send icon
- `fg-on-primary`: send arrow icon
- `danger`: attachment error border and text
- `text-title`: input typography
- `text-body`: secondary typography
- `text-label`: chip metadata typography

## Accessibility

- Input accessibility label defaults to `placeholder`; attach, remove, send, and stop controls are `button` elements with action labels.
- While sending, Send announces `Sending` / `Taking control` and `disabled`.
- Send reports `disabled` when empty, not ready, or sending.

## Do not

- Do not judge send outcomes or write directly to terminals; callers own sending and stopping.
- Do not render no-op attach or dictation buttons on the terminal screen.
- Do not write literal color values; use tokens.

## Deviations

- Uses solid `surface-float` rather than Liquid Glass, matching the `IOSChat` compromise (SIGO-142).
- Terminal screen offers system paste only, delegates dictation to the OS keyboard, and omits `⏎ send` from the placeholder (manifest `IOSTerminal` deviations SIGO-206, SIGO-270).

The terminal host can read native text selection to place the caret after pasting via the dedicated paste control while preserving standard text editing and selection.
