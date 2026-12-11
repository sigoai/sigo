<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# State · Computer offline (IOSStateOffline)

- Source: [IOSStateOffline.dc.html](../IOSStateOffline.dc.html)
- Source hash: `sha256:dd8ff4c80a6cca08`
- Page title: Sigo iOS Computer offline
- Group: iOS states
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | ios | implemented | 0 |
| — | ios | partial | 1 |

State screenshots (run `pnpm design:render IOSStateOffline` into `docs/design/export/IOSStateOffline/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IOSStateOffline/default.dark.png` |
| default | light | `IOSStateOffline/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-offline`, `--fg-on-tile-1`, `--fg-on-tile-4`, `--fg-subtle`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--tile-1`, `--tile-4`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-offline`, `--fg-on-tile-1`, `--fg-on-tile-4`, `--fg-subtle`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--tile-1`, `--tile-4`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- h1 “Inbox”
- div role=“status”
  - “vps-tokyo unreachable”
  - “Last online 3 min ago. Inbox updates automatically once reconnected.”
  - button type=“button” “Retry”
- section
  - “Needs you”
  - “1”
  - a → IOSTerminal
    - “H”
    - “SIGO-13 wrap-up”
    - “4m”
    - “Mark Android observing, take control and input as unverified, and move to done?”
    - “sigo · sigo-13 · MacBook Pro”
- section
  - “vps-tokyo · last known state”
  - each `{{offline}}` as `a`
    - “S”
    - “{{a.title}}”
    - “{{a.meta}}”
  - p “Open the terminal and take action once reconnected.”
- nav aria-label=“Main navigation”
  - a aria-current=“page”
    - svg
    - “Inbox”
  - a → IOSSpaces
    - svg
    - “Spaces”

## Copy

### Template

- “Inbox”
- “vps-tokyo unreachable”
- “Last online 3 min ago. Inbox updates automatically once reconnected.”
- “Retry”
- “Needs you”
- “1”
- “H”
- “SIGO-13 wrap-up”
- “4m”
- “Mark Android observing, take control and input as unverified, and move to done?”
- “sigo · sigo-13 · MacBook Pro”
- “vps-tokyo · last known state”
- “S”
- “Open the terminal and take action once reconnected.”
- “Main navigation”
- “Spaces”

### Script (default data and state-switched copy)

- “Metrics API”
- “running · service-api · metrics”
- “Log rotation script”
- “idle · ops-scripts”
