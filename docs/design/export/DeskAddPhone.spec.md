<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Add phone (DeskAddPhone)

- Source: [DeskAddPhone.dc.html](../DeskAddPhone.dc.html)
- Source hash: `sha256:f7c2836ea6c15470`
- Page title: Desktop · Add phone
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | ready / waiting / approval / connected / problem | "waiting" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=ready / waiting / approval / connected / problem | desktop | partial | 2 |

State screenshots (run `pnpm design:render DeskAddPhone` into `docs/design/export/DeskAddPhone/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=ready | dark | `DeskAddPhone/state-ready.dark.png` |
| state=ready | light | `DeskAddPhone/state-ready.light.png` |
| state=waiting | dark | `DeskAddPhone/state-waiting.dark.png` |
| state=waiting | light | `DeskAddPhone/state-waiting.light.png` |
| state=approval | dark | `DeskAddPhone/state-approval.dark.png` |
| state=approval | light | `DeskAddPhone/state-approval.light.png` |
| state=connected | dark | `DeskAddPhone/state-connected.dark.png` |
| state=connected | light | `DeskAddPhone/state-connected.light.png` |
| state=problem | dark | `DeskAddPhone/state-problem.dark.png` |
| state=problem | light | `DeskAddPhone/state-problem.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})
- **DeskSettingsNav** (theme={{theme}}, page=account)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“false”
  - aside
    - div role=“group” aria-label=“Window controls”
      - button aria-label=“Close Settings” type=“button”
      - button aria-label=“Minimize” type=“button”
      - button aria-label=“Zoom” type=“button”
    - component **DeskSettingsNav**
  - header
    - button aria-label=“Back to Devices” type=“button”
      - svg
    - h1 “Add phone”
  - main
    - if `{{isReady}}`
      - h2 “Add a phone to MacBook Pro”
      - p “It signs in as zio-314 on api.sigo.sh”
      - button type=“button” “Create QR code”
    - if `{{isWaiting}}`
      - div role=“img” aria-label=“QR code for adding a phone”
        - each `{{cells}}` as `c`
      - h2 “Scan this with Sigo on your phone”
      - p “Expires in 4:52”
      - p “No Sigo on it yet? Get it from the App Store or Google Play first”
    - if `{{isApproval}}`
      - “ABCD-EFGH”
      - h2 “iPhone 17 Pro wants to connect”
      - p “Its screen should show the same code”
      - button type=“button” “Deny”
      - button type=“button” “Approve”
    - if `{{isDone}}`
      - svg
      - h2 “iPhone 17 Pro is connected”
      - button type=“button” “Add another”
      - button type=“button” “Done”
    - if `{{isProblem}}`
      - h2 “This code expired”
      - button type=“button” “Get a new code”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Back to Devices”
- “Add phone”
- “Add a phone to MacBook Pro”
- “It signs in as zio-314 on api.sigo.sh”
- “Create QR code”
- “QR code for adding a phone”
- “Scan this with Sigo on your phone”
- “Expires in 4:52”
- “No Sigo on it yet? Get it from the App Store or Google Play first”
- “ABCD-EFGH”
- “iPhone 17 Pro wants to connect”
- “Its screen should show the same code”
- “Deny”
- “Approve”
- “iPhone 17 Pro is connected”
- “Add another”
- “Done”
- “This code expired”
- “Get a new code”

### Script (default data and state-switched copy)

The script has no copy.
