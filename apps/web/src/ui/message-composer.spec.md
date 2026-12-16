---
component: apps/web/src/ui/message-composer.tsx#MessageComposer
---

# MessageComposer

Composer at the bottom of a Bot conversation, drawn like the session Chat's composer so the two read the same: one row in a floating box with a ghost `+`, the auto-growing input, and a solid circular Send. Shown at the bottom of [DeskBotChat](../../../../docs/design/DeskBotChat.dc.html) (ADR-0055); the box matches [ChatThread](../../../../docs/design/ChatThread.dc.html)'s (decision [0119](../../../../docs/design/decisions/0119-chat-composer-row-menus-live-row-and-edit-diffs.md)), and its classes are shared with [ChatComposer](./chat-composer.tsx) through `lib/composer-look.ts`. Purely presentational: sending, attachments, and the `+` menu are handed to callbacks.

## Structure

- Root: one row, `align-items: flex-end`, gap 4, padding 8, `radius-panel`, `surface-popover` (`surface-float` on Web) on `elevation-composer`, deepening to `elevation-composer-focus` while the field has focus (decision [0148](../../../../docs/design/decisions/0148-chat-quality-pass-light-composer-and-copy-check.md)). `+` and Send stay on the draft's last line as it grows.
- Leading `+` (shown when `actions` or `onAttach` is passed): 28px ghost circle (`radius-capsule`, no fill, `fg-muted` 16px icon, 2px vertical margin), `fill-hover` on hover and while its menu is open.
- Textarea: in a label padded 4; starts at one line, 15 / 24 (`body-xl`), grows up to eight lines, `fg-subtle` placeholder.
- Send button: 32px solid circle, `fill-primary` fill, `fg-on-primary` upward arrow; `fill-faint` with an `fg-subtle` arrow while `sendDisabled`. While the Bot works (`onStop`) and the draft is blank, the slot is Stop: the same circle with a filled square, a spinner while `stopping`.

The Bot chat's bottom stack around it is the reading column: at most 720 wide, padding 10 / 12 / 12, gap 8.

## Variants

None. Pane-level chat uses the built-in composer in [ChatThread](./chat-thread.spec.md).

## States

- `disabled`: true / false

When disabled, textarea and all buttons disable at 50% opacity. Clicking Send or pressing Enter on a blank draft does nothing.

## Props mapping

| Board            | Code           | Notes                                                                        |
| ---------------- | -------------- | ---------------------------------------------------------------------------- |
| Placeholder copy | `placeholder`  | Supplied by caller (e.g. `Message Iris`)                                     |
| `+` menu         | `actions`      | Menu items; `onAttach` instead for a direct attach action; neither hides `+` |
| Send button      | `onSend`       | Receives trimmed draft text                                                  |
| `sendDisabled`   | `sendDisabled` | The model is not ready: the draft stays editable, Send does not send         |

Code also accepts `label` (visually hidden accessible label), controlled `value` / `onValueChange`, and `onStop` / `stopping`.

## Tokens

- `surface-popover`: box fill
- `elevation-composer` / `elevation-composer-focus`: box ring and shadow at rest / while focused
- `radius-panel`: box corners
- `fill-hover`: `+` hover fill
- `fill-primary`: send button fill
- `fg-on-primary`: send arrow color
- `fill-faint` / `fg-subtle`: send button while `sendDisabled`
- `fg`: input text
- `fg-muted`: `+` icon
- `fg-subtle`: placeholder text
- `line-focus`: keyboard focus ring

## Accessibility

Textarea has a visually hidden `label` (`label` prop); buttons declare `aria-label` (`Message actions` or `Add attachment`, `Send`, `Stop`) with `aria-hidden` icons. `⏎` sends, `⇧⏎` inserts a newline, and IME composition `Enter` only commits candidates.

## Do not

- Do not read transcripts or send network requests inside this component.
- Do not fill the send button with `accent` (decision 0055 keeps it neutral solid primary).
- Do not write literal color values.

## Deviations

None.
