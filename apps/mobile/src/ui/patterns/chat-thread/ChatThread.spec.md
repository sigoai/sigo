---
board: IOSChat
component: apps/mobile/src/ui/patterns/chat-thread/ChatThread.tsx#ChatThread
---

# ChatThread (iOS)

Mobile Chat view body for an agent terminal: glass `Terminal | Chat` segmented toggle, bottom-anchored messages, request card, and system composer. Board [IOSChat](../../../../../../docs/design/IOSChat.dc.html), design decisions [0028](../../../../../../docs/design/decisions/0028-chat-shell-unchanged.md)–[0034](../../../../../../docs/design/decisions/0034-chat-ios.md). Reuses [ChatSurface](../chat/ChatSurface.tsx) and [ChatComposer](../chat-composer/ChatComposer.tsx). Purely presentational: callers map transcript records to `entries` and handle sending, keys, and switching views via callbacks.

## Structure

- Top toggle: centered glass capsule segmented control (height 34, `GlassBackdrop` + `line-glass`), two 68 × 28 segments (`Terminal` in `fg-muted` invoking `onTerminal`, and active `Chat` on `fill-selected` at weight 600).
- Message list: `ScrollView`, horizontal padding 16, gap 14, 16pt body, bottom-anchored with earlier messages scrolling upward; bottom inset matches measured footer height. `entries` render by `kind`:
  - `separator`: e.g. `New conversation · 10:12` flanked by 0.5pt `line-hair` rules, 12pt `fg-subtle`.
  - `user`: right-aligned bubble on `surface-card-plain`, radius 18, max width 80%.
  - `agent`: plain unboxed prose; `{ code }` renders on `fill-key`, `accent`, 14pt monospace.
  - `tools`: height 40 collapsible row (decision 0034) with chevron, 15pt kind icon, name (monospace for commands), truncated summary, and done dot; tapping expands raw `detail`.
  - `checklist`: title plus list of done dots, monospace IDs, and labels.
- Footer: [RequestCard](../request-card/RequestCard.spec.md) (`platform=ios`, horizontal margin 12) above `ChatComposer` (floating with upward fade and bottom safe area): optional attach-image/paste button, system input (`Message claude`), and send button. No terminal key bar in Chat view.

## Variants

None. Desktop chat is Web [ChatThread](../../../../../web/src/ui/chat-thread.spec.md).

## States

- `requestMode`: options / terminal

`requestMode` forwards to `RequestCard`: `options` when `request.options` is provided, otherwise `terminal`; omitting `request` hides the request card.

## Props mapping

| Board         | Code              | Notes                                                                                |
| ------------- | ----------------- | ------------------------------------------------------------------------------------ |
| `requestMode` | `request.options` | Present selects `options`; omitted selects `terminal`; omitting `request` hides card |

Code also accepts `entries`, `request`, `onSend`, `onKey`, `onTerminal` (for `Terminal` segment and `Handle in terminal`), `onInbox` (`N more`), and optional `onAttach`.

## Tokens

- `surface-glass`: segmented control glass fallback on iOS < 26 via `GlassBackdrop`
- `line-glass`: segmented control hairline border
- `fill-selected`: active segment fill
- `surface-card-plain`: user message bubble
- `fill-key`: inline code fill and pressed tool row fill
- `line-hair`: session separator line
- `fg`: body text
- `fg-muted`: inactive segment, tool icons, checklist text
- `fg-subtle`: separator label and tool summaries
- `accent`: inline code text
- `status-done`: completion dots
- `font-mono`: inline code, commands, IDs

## Accessibility

- Segmented control has `tablist` role (`View`), two `tab` items with `Chat` marked `selected`.
- Session separator announces `New conversation`.
- Tool rows are `button` elements exposing `accessibilityState.expanded`, combining summary and `Done` in their accessible label.
- Input uses its placeholder as accessibility label; Send button announces `Send`.

## Do not

- Do not show the terminal key bar in Chat view; use the system input (decision 0034).
- Do not animate character-by-character typing (decision 0033).
- Do not read transcript records or call `terminal.send` inside this component.
- Do not write literal color values.

## Deviations

Recorded under `IOSChat` in the manifest: the screen header (Back, title, pane dots, pane map, More) belongs to the screen shell so this component starts at the segmented control; the composer reuses `ChatComposer`, omitting the board's dictation button (handled by OS keyboard), using opaque `surface-float` rather than glass, and disabling Send on empty drafts (SIGO-142).
