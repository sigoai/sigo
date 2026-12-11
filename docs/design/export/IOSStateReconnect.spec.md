<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# State · Reconnecting (IOSStateReconnect)

- Source: [IOSStateReconnect.dc.html](../IOSStateReconnect.dc.html)
- Source hash: `sha256:19f5c249ba8f9d0a`
- Page title: Sigo iOS Reconnecting
- Group: iOS states
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | ios | implemented | 1 |

State screenshots (run `pnpm design:render IOSStateReconnect` into `docs/design/export/IOSStateReconnect/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IOSStateReconnect/default.dark.png` |
| default | light | `IOSStateReconnect/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-offline`, `--fg-subtle`, `--fg-terminal`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--status-attention`, `--status-attention-dim`, `--surface-glass`, `--surface-terminal`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-offline`, `--fg-on-accent`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--status-attention`, `--status-attention-dim`, `--status-done`, `--surface-glass`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- a aria-label=“Back to Inbox” → IOSInbox
  - svg
- “SIGO-13 wrap-up”
- “sigo · sigo-13”
- div role=“status”
  - svg
  - “Connection lost, reconnecting”
  - “Showing the last frame from 10:42”
  - button type=“button” “Reconnect”
- pre “Ready to tick SIGO-13 in the issue tracker for acceptance. Android only verified to the pairing page, observing / take control / input untested on device. ? Mark them as unverified and move to done? ❯ 1 Mark as unverified, move to done 2 Wait for me to finish Android testing 3 Other reply…”
- p “Draft kept. After reconnecting, check the latest frame before sending. Keys that were not delivered are not replayed automatically.”
- label “Reply draft”
- input type=“text”
- “Unsent”
- button aria-label=“Send, unavailable until connection is restored” type=“button”
  - svg

## Copy

### Template

- “Back to Inbox”
- “SIGO-13 wrap-up”
- “sigo · sigo-13”
- “Connection lost, reconnecting”
- “Showing the last frame from 10:42”
- “Reconnect”
- “Ready to tick SIGO-13 in the issue tracker for acceptance. Android only verified to the pairing page, observing / take control / input untested on device. ? Mark them as unverified and move to done? ❯ 1 Mark as unverified, move to done 2 Wait for me to finish Android testing 3 Other reply…”
- “Draft kept. After reconnecting, check the latest frame before sending. Keys that were not delivered are not replayed automatically.”
- “Reply draft”
- “Unsent”
- “Send, unavailable until connection is restored”

### Script (default data and state-switched copy)

The script has no copy.
