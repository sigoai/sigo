<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# State · Reconnecting (IOSStateReconnect)

- Source: [IOSStateReconnect.dc.html](../IOSStateReconnect.dc.html)
- Source hash: `sha256:ae64c4cffda409ba`
- Page title: Sigo iOS Reconnecting
- Group: iOS states
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `phase` | enum | connected / grace / reconnecting / warning | "reconnecting" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| phase=connected / grace / reconnecting / warning | ios | implemented | 1 |

State screenshots (run `pnpm design:render IOSStateReconnect` into `docs/design/export/IOSStateReconnect/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| phase=connected | dark | `IOSStateReconnect/phase-connected.dark.png` |
| phase=connected | light | `IOSStateReconnect/phase-connected.light.png` |
| phase=grace | dark | `IOSStateReconnect/phase-grace.dark.png` |
| phase=grace | light | `IOSStateReconnect/phase-grace.light.png` |
| phase=reconnecting | dark | `IOSStateReconnect/phase-reconnecting.dark.png` |
| phase=reconnecting | light | `IOSStateReconnect/phase-reconnecting.light.png` |
| phase=warning | dark | `IOSStateReconnect/phase-warning.dark.png` |
| phase=warning | light | `IOSStateReconnect/phase-warning.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--danger`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-subtle`, `--fg-terminal`, `--fill-diff-removed`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--surface-card`, `--surface-glass`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- a aria-label=“Back to Inbox” → IOSInbox
  - svg
- “SIGO-13 wrap-up”
- “sigo · sigo-13”
- if `{{reconnecting}}`
  - div role=“status” “Reconnecting…”
- if `{{warning}}`
  - div role=“alert”
    - svg
    - “Could not reconnect”
    - “Showing the last frame from 10:42”
    - button type=“button” “Retry”
- pre “Ready to tick SIGO-13 in the issue tracker for acceptance. Android only verified to the pairing page, observing / take control / input untested on device. ? Mark them as unverified and move to done? ❯ 1 Mark as unverified, move to done 2 Wait for me to finish Android testing 3 Other reply…”
- if `{{warning}}`
  - p “Draft kept. After reconnecting, check the latest frame before sending. Keys that were not delivered are not replayed automatically.”
- label “Reply draft”
- input type=“text”
- if `{{warning}}` “Unsent”
- button aria-label=“Send, unavailable until connection is restored” type=“button”
  - svg

## Copy

### Template

- “Back to Inbox”
- “SIGO-13 wrap-up”
- “sigo · sigo-13”
- “Reconnecting…”
- “Could not reconnect”
- “Showing the last frame from 10:42”
- “Retry”
- “Ready to tick SIGO-13 in the issue tracker for acceptance. Android only verified to the pairing page, observing / take control / input untested on device. ? Mark them as unverified and move to done? ❯ 1 Mark as unverified, move to done 2 Wait for me to finish Android testing 3 Other reply…”
- “Draft kept. After reconnecting, check the latest frame before sending. Keys that were not delivered are not replayed automatically.”
- “Reply draft”
- “Unsent”
- “Send, unavailable until connection is restored”

### Script (default data and state-switched copy)

The script has no copy.
