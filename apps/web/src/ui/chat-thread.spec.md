---
board: ChatThread
component: apps/web/src/ui/chat-thread.tsx#ChatThread
---

# ChatThread (Desktop)

Body of a pane card switched to the `Chat` view: conversation messages, collapsible tool-call rows, request card, and composer. Board [ChatThread](../../../../docs/design/ChatThread.dc.html), mounted `bare` inside [PaneCard](./pane-card.spec.md) via the `chat` slot; design decisions [0028](../../../../docs/design/decisions/0028-chat-shell-unchanged.md)–[0033](../../../../docs/design/decisions/0033-chat-generating.md). Purely presentational: callers map transcript records (ADR-0012) to `entries` and handle sending, keys, and switching back to Terminal via callbacks.

## Structure

- Root: vertical flex filling its parent; adds `surface-card` fill when not `bare`.
- Message list: scrollable, padding 16 / 20, messages aligned to the bottom while remaining scrollable to the top, gap 14, body 13 / 20. `entries` render by `kind`:
  - `separator`: session divider (`role="separator"`, `line-hair` lines on both sides, e.g. `New conversation · 10:12`).
  - `user`: right-aligned bubble on `fill-regular`, radius 24 (`radius-bubble`, capsule on a single line), max width 78%.
  - `agent`: plain unboxed prose; `{ code }` spans use `fill-regular`, `radius-inner`, `accent`, monospace.
  - `tools`: collapsible tool-call row (height 28, `radius-row`): chevron, kind icon (command / file / thinking), name (monospace for commands), truncated `fg-subtle` summary, `status-done` dot; expanding reveals raw `detail`.
  - `checklist`: heading plus list of done dot, 64px monospace ID, and label.
- Request card: pinned above the composer when `request` is provided, horizontal margin 12; see [RequestCard](./request-card.spec.md) (`platform=desk`).
- Composer: margin 10 / 12 / 12, floating capsule styled like [MessageComposer](./message-composer.spec.md) (height 44, full capsule, `surface-float` + `elevation-rest` + 0.5px `line-hair`, decision 0055) without `+` or voice buttons; auto-growing textarea (`Message claude — sending takes control`) and 36px circular `fill-primary` send button (`fg-on-primary` arrow); helper caption below (`⏎ Send · ⇧⏎ New line · Sends to the same terminal`). `⏎` sends, `⇧⏎` inserts a newline, IME composition `Enter` only commits composition, and blank drafts do not send.

## Variants

None. The iOS chat view is `IOSChat`, implemented by mobile [ChatThread](../../../mobile/src/ui/patterns/chat-thread/ChatThread.spec.md).

## States

- `requestMode`: options / terminal

`requestMode` forwards to the request card: `options` when `request.options` is provided, otherwise `terminal`. Omitting `request` hides the request card.

## Props mapping

| Board         | Code              | Notes                                                                                 |
| ------------- | ----------------- | ------------------------------------------------------------------------------------- |
| `requestMode` | `request.options` | Derived from whether `options` is provided; omitting `request` hides the request card |
| `onTerminal`  | `onTerminal`      | Same name: request card `Handle in terminal` action                                   |
| `bare`        | `bare`            | Same name: omits own card background when embedded inside `PaneCard`                  |

Code also takes data hardcoded on the board: `entries`, `request`, `onSend`, and `onKey`.

## Tokens

- `surface-card`: background when not `bare`
- `fill-regular`: user bubble and inline code fill
- `surface-float`: composer capsule background
- `elevation-rest`: composer capsule shadow
- `fill-primary`: send button fill
- `fg-on-primary`: send button icon
- `fill-hover`: tool row hover fill
- `line-hair`: session divider and composer hairline border
- `line-focus`: keyboard focus ring
- `fg`: body text
- `fg-muted`: tool names and secondary list text
- `fg-subtle`: divider label, summaries, composer caption
- `accent`: inline code text
- `status-done`: tool and checklist completion dots
- `radius-row`: tool row corner radius
- `radius-bubble`: user bubble corner radius
- `radius-inner`: inline code corner radius
- `font-mono`: inline code, commands, IDs

## Accessibility

- Session divider uses `role="separator"` with `aria-label` (`New conversation`).
- Tool rows are `button` elements with `aria-expanded`; decorative icons and dots are `aria-hidden` while completion state is included in the accessible name.
- Composer textarea has a visually hidden `label`; send button has `aria-label="Send"`.

## Do not

- Do not create a separate chat shell; Chat lives inside `PaneCard` (decision 0028).
- Input always targets the same terminal and takes control on send—never add a separate Take control button (decision 0012).
- Do not animate character-by-character typing; append message blocks as they arrive (decision 0033).
- Do not read transcript files or call `terminal.send` inside this component.
- Do not write literal color values.

## Deviations

None. `chatAvailable` remains `false` in the live workbench until the ADR-0012 transcript layer lands (see `pane-card.spec.md`).
