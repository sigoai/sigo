---
component: apps/web/src/ui/message-composer.tsx#MessageComposer
---

# MessageComposer

Floating capsule composer at the bottom of a bot conversation: leading `+` attach button, auto-growing input, trailing voice button, and solid circular send button. Design decision [0055](../../../../docs/design/decisions/0055-desktop-macos-native-style.md), shown at the bottom of [DeskBotChat](../../../../docs/design/DeskBotChat.dc.html) (the pane variant in [ChatThread](../../../../docs/design/ChatThread.dc.html) omits `+` and voice). Purely presentational: sending, attachments, and voice are handed to callbacks.

## Structure

- Root: horizontal flex, min height 48, radius 24 (`radius-bubble`: full capsule on one line, fixed 24px radius when multiline), `surface-popover` (`surface-float` on Web) with `elevation-rest` and 0.5px `line-hair` border; padding 6 / 6 / 6 / 10, item gap 8.
- Leading `+` (shown when `onAttach` is passed): 36px circle, `fill-regular` fill, `fg-muted` icon.
- Textarea: starts at one line, grows up to 160px, `body-lg` size, `fg-subtle` placeholder.
- Voice button (shown when `onVoice` is passed): same geometry and fill as `+`.
- Send button: 36px solid circle, `fill-primary` fill, `fg-on-primary` upward arrow.

## Variants

None. Pane-level chat uses the built-in composer in [ChatThread](./chat-thread.spec.md).

## States

- `disabled`: true / false

When disabled, textarea and all buttons disable at 50% opacity. Clicking Send or pressing Enter on a blank draft does nothing.

## Props mapping

| Board            | Code          | Notes                                    |
| ---------------- | ------------- | ---------------------------------------- |
| Placeholder copy | `placeholder` | Supplied by caller (e.g. `Message Iris`) |
| Attach button    | `onAttach`    | Omitted hides the leading `+` button     |
| Voice button     | `onVoice`     | Omitted hides the microphone button      |
| Send button      | `onSend`      | Receives trimmed draft text              |

Code also accepts `label` (visually hidden accessible label).

## Tokens

- `surface-popover`: capsule fill
- `elevation-rest`: capsule shadow
- `line-hair`: capsule 0.5px hairline border
- `fill-regular`: circular icon button fill
- `fill-strong`: circular icon button hover fill
- `fill-primary`: send button fill
- `fg-on-primary`: send arrow color
- `fg`: input text
- `fg-muted`: icon color
- `fg-subtle`: placeholder text
- `line-focus`: keyboard focus ring

## Accessibility

Textarea has a visually hidden `label` (`label` prop); buttons declare `aria-label` (`Add attachment`, `Hold to speak`, `Send`) with `aria-hidden` icons. `⏎` sends, `⇧⏎` inserts a newline, and IME composition `Enter` only commits candidates.

## Do not

- Do not read transcripts or send network requests inside this component.
- Do not fill the send button with `accent` (decision 0055 keeps it neutral solid primary).
- Do not write literal color values.

## Deviations

The board uses 15px input text; code uses the nearest scale step `body-lg` (14px).
