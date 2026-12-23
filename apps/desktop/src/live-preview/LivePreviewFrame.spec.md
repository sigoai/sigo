---
component: apps/desktop/src/live-preview/LivePreviewFrame.tsx#LivePreviewFrame
ticket: SIGO-1215
---

# LivePreviewFrame

Sigo's frame around the page of a Live Preview, in a window of its own (`DeskLivePreview`, Decision 0172).

## Structure

- 44px title row that moves the window: Back, Forward, title, computer, status, Reload.
- Card, 8px from the sides and the bottom. It holds the page (`sigo.livePreview`), or a message in its place.

## Variants

- With a known terminal, `serverStopped` offers `Open terminal` as the main button; without one, `Try again`.

## States

- `ready`, `reconnecting` and `offline` show the page. It stays mounted and never moves.
- `opening`, `slow` and `waking` wait. The first 300 ms show no words.
- `offlineAtOpen`, `serverStopped`, `expired` and `unavailable` say what happened and offer the way on.

## Props mapping

| Board prop | Component prop    | Notes                                                 |
| ---------- | ----------------- | ----------------------------------------------------- |
| `state`    | `preview().state` | Decided in Rust (`live_preview/machine.rs`)           |
| -          | `page`            | The native view; a plain stand-in in the fixture      |
| -          | `onAction`        | `tryAgain`, `openTerminal` or `openBot` of the button |

## Tokens

- `surface-ground`, `surface-pane`, `surface-popover`, `fill-primary`, `fill-regular`, `fg`, `fg-muted`, `fg-subtle`, `fg-on-popover`, `line`, `line-overlay`, `radius-card`, `radius-capsule`, `text-body`, `text-body-lg`, `text-title-lg`.

## Accessibility

- The window content is a group with the name `Live preview window`; the title and the message title are headings.
- A wait, `Reconnecting…` and the offline notice have the role `status`; a stop has the role `alert`.
- `⌘[`, `⌘]` and `⌘R` work while the page has the keyboard. Buttons that can do nothing are disabled.

## Do not

- Do not show an address, or the raw answer of a computer or the Relay.
- Do not move, resize or unmount the page for a status.
