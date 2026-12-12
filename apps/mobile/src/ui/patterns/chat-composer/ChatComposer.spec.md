---
component: apps/mobile/src/ui/patterns/chat-composer/ChatComposer.tsx#ChatComposer
---

# ChatComposer

Shared bottom capsule composer on mobile: multiline text input, send/stop toggle, optional attachment chip, attach button, optional top header slot (terminal key bar), and terminal-keys toggle button. Shared between [ChatThread](../chat-thread/ChatThread.spec.md) and [IOSTerminal](../../../../../../docs/design/IOSTerminal.dc.html); see [TerminalKeyBar](../terminal-key-bar/TerminalKeyBar.spec.md) for terminal usage.

## Structure

- Root: vertical gap 10; `float` (default) adds horizontal `gutter`, top 20, bottom safe area, and an upward fade from `fadeColor`; `inline` renders only the capsule.
- Optional `header`: slot above the capsule (hosts `TerminalKeyBar` on the terminal screen).
- Optional attachment chip: 36pt capsule showing filename, size/status, and remove button; red outline on error.
- Input row: capsule (min height 48, radius 24, `surface-float`, horizontal padding 16 / 6) containing optional attach/system action, multiline input, optional terminal-keys toggle, optional inline `statusLabel` (e.g., `Unsent` when disconnected), and send button; when `busy`, the send button yields to a circular stop button outside the capsule.
- Send button: 36pt circle, `fill-primary` with `fg-on-primary` arrow; switches to `fill-strong` + `fg-disabled` when disabled due to empty draft or not ready; `sending` keeps `fill-primary` with a same-sized spinner for contrast.
- Terminal-keys toggle: 36pt circle, `fill-key-active` when expanded and transparent when collapsed. Both 36pt buttons expand hit targets to 44pt via `hitSlopFor(36)`.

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
- `keysExpanded`: controls accessibility expanded state and active background for the terminal-keys toggle.
- `autoCapitalize`, `autoCorrect`, `spellCheck`, `smartPunctuation`: text input settings. The terminal message box passes `none` / `false` for all four (decision 0129 section 3); IME and dictation stay on. `smartPunctuation={false}` also turns off iOS smart insert/delete and auto-correction, because iOS derives smart quotes and dashes from auto-correction.

## Props mapping

| Board (IOSTerminal) | Code                             | Notes                                                                        |
| ------------------- | -------------------------------- | ---------------------------------------------------------------------------- |
| Reply label         | `placeholder`                    | Also used as the input's accessibility label                                 |
| `placeholder`       | `placeholder`                    | Board shows `Reply, ⏎ send`; terminal uses `Reply` because Enter adds lines  |
| Attach image button | `leadingAction` / `onPickUpload` | Terminal passes system paste control; generic chat uses `onPickUpload`       |
| Terminal keys btn   | `onToggleKeys`                   | Passed on terminal screen; expanded state renders `TerminalKeyBar` in header |
| Dictation button    | —                                | Omitted; handled by system keyboard (SIGO-142)                               |
| Send button         | `onSend`                         | Same semantics                                                               |
| Inline status label | `statusLabel`                    | Optional subtle label left of Send (`Unsent` on `IOSStateReconnect`)         |
| `{{keys}}` bar      | `header`                         | Caller passes `TerminalKeyBar`                                               |

## Tokens

- `surface-float`: capsule background
- `surface-card`: attachment chip background
- `fill-primary`: send button fill
- `fill-strong`: disabled send fill
- `fill-regular`: stop and attach button fill
- `fill-key-active`: expanded terminal-keys button fill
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

- Input accessibility label defaults to `placeholder`; attach, remove, terminal-keys, send, and stop controls are `button` elements with action labels.
- Terminal-keys button exposes `expanded`; while sending, Send announces `Sending` / `Taking control` and `disabled`.
- Send reports `disabled` when empty, not ready, or sending.

## Do not

- Do not judge send outcomes or write directly to terminals; callers own sending and stopping.
- Do not render no-op attach or dictation buttons on the terminal screen.
- Do not write literal color values; use tokens.

## Deviations

- Uses solid `surface-float` rather than Liquid Glass, matching the `IOSChat` compromise (SIGO-142).
- Terminal screen offers system paste only, delegates dictation to the OS keyboard, and omits `⏎ send` from the placeholder (manifest `IOSTerminal` deviations SIGO-206, SIGO-270).

The terminal host can read native text selection to place the caret after pasting via the dedicated paste control while preserving standard text editing and selection.
