<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# State · Stale request (IOSStateStale)

- Source: [IOSStateStale.dc.html](../IOSStateStale.dc.html)
- Source hash: `sha256:ede67447a0af03f6`
- Page title: Sigo iOS Stale request
- Group: iOS states
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| — | ios | implemented | 0 |

State screenshots (run `pnpm design:render IOSStateStale` into `docs/design/export/IOSStateStale/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IOSStateStale/default.dark.png` |
| default | light | `IOSStateStale/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-done`, `--status-done-dim`, `--surface-canvas`, `--surface-card`, `--surface-glass`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-done`, `--status-done-dim`, `--surface-canvas`, `--surface-card`, `--surface-glass`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- a aria-label=“Back to Inbox” → IOSInbox
  - svg
- svg
- h1 “Stale request”
- p “Someone replied on MacBook Pro after this notification was sent. To avoid running it twice, replies are no longer offered here.”
- section
  - “Request · 18 min ago”
  - “Mark Android observing, take control and input as unverified, and move to done?”
  - “Replied · MacBook Pro · 6 min ago”
  - “2 Wait for me to finish Android testing”
  - “agent is idle now”
  - “sigo · sigo-13”
- a → IOSTerminal “Open terminal to see latest frame”
- a → IOSInbox “Back to Inbox”

## Copy

### Template

- “Back to Inbox”
- “Stale request”
- “Someone replied on MacBook Pro after this notification was sent. To avoid running it twice, replies are no longer offered here.”
- “Request · 18 min ago”
- “Mark Android observing, take control and input as unverified, and move to done?”
- “Replied · MacBook Pro · 6 min ago”
- “2 Wait for me to finish Android testing”
- “agent is idle now”
- “sigo · sigo-13”
- “Open terminal to see latest frame”

### Script (default data and state-switched copy)

The script has no copy.
