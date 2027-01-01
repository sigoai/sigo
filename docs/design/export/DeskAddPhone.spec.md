<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Add phone (DeskAddPhone)

- Source: [DeskAddPhone.dc.html](../DeskAddPhone.dc.html)
- Source hash: `sha256:b190aef2dc9e26c5`
- Page title: Desktop · Add phone
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | waiting / approval / connected / problem / denied / offline | "waiting" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=waiting / approval / connected / problem | desktop | partial | 3 |
| state=denied / offline | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskAddPhone` into `docs/design/export/DeskAddPhone/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=waiting | dark | `DeskAddPhone/state-waiting.dark.png` |
| state=waiting | light | `DeskAddPhone/state-waiting.light.png` |
| state=approval | dark | `DeskAddPhone/state-approval.dark.png` |
| state=approval | light | `DeskAddPhone/state-approval.light.png` |
| state=connected | dark | `DeskAddPhone/state-connected.dark.png` |
| state=connected | light | `DeskAddPhone/state-connected.light.png` |
| state=problem | dark | `DeskAddPhone/state-problem.dark.png` |
| state=problem | light | `DeskAddPhone/state-problem.light.png` |
| state=denied | dark | `DeskAddPhone/state-denied.dark.png` |
| state=denied | light | `DeskAddPhone/state-denied.light.png` |
| state=offline | dark | `DeskAddPhone/state-offline.dark.png` |
| state=offline | light | `DeskAddPhone/state-offline.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})
- **DeskSettingsNav** (theme={{theme}}, page=devices)

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--status-done`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`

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
    - if `{{isWaiting}}`
      - div role=“img” aria-label=“QR code for adding a phone”
        - each `{{cells}}` as `c`
      - h2 “Scan this with Sigo on your phone”
      - p “It signs in as zio-314 and connects to MacBook Pro.”
      - p “Works for 4:52 · What you see on the phone is encrypted, so only your devices can read it”
    - if `{{isApproval}}`
      - h2 “iPhone wants to connect”
      - p “Approve only if its screen shows this code.”
      - “K7QM-2XFD”
      - button type=“button” “Deny”
      - button type=“button” “Approve”
      - ol aria-label=“Steps”
        - each `{{steps}}` as `s`
          - li aria-current=“{{s.current}}”
            - “{{s.n}}”
            - if `{{s.done}}`
              - svg
            - “{{s.name}}”
    - if `{{isDone}}`
      - svg
      - h2 “iPhone is connected”
      - p “What needs you now reaches you there too.”
      - button type=“button” “Add another”
      - button type=“button” “Show devices”
    - if `{{problem}}`
      - h2 “{{problem}}”
      - p “{{problemWhy}}”
      - button type=“button” “{{problemFix}}”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Back to Devices”
- “Add phone”
- “QR code for adding a phone”
- “Scan this with Sigo on your phone”
- “It signs in as zio-314 and connects to MacBook Pro.”
- “Works for 4:52 · What you see on the phone is encrypted, so only your devices can read it”
- “iPhone wants to connect”
- “Approve only if its screen shows this code.”
- “K7QM-2XFD”
- “Deny”
- “Approve”
- “Steps”
- “iPhone is connected”
- “What needs you now reaches you there too.”
- “Add another”
- “Show devices”

### Script (default data and state-switched copy)

- “This code no longer works”
- “A code works once, for five minutes.”
- “Get a new code”
- “iPhone was not connected”
- “You pressed Deny. If that was a mistake, scan again.”
- “This computer is offline”
- “A phone can find it as soon as the network is back.”
- “Try again”
- “Signed in”
- “Approve here”
- “Connected”
- “Approved”
