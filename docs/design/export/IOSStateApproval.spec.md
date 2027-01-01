<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# State · Waiting for approval (IOSStateApproval)

- Source: [IOSStateApproval.dc.html](../IOSStateApproval.dc.html)
- Source hash: `sha256:10f45aa7c14c13ed`
- Page title: iOS · Approve this phone
- Group: iOS states
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | waiting / notSeen / offline / declined / approved | "waiting" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=waiting / notSeen | ios | partial | 2 |
| state=offline / declined / approved | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSStateApproval` into `docs/design/export/IOSStateApproval/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=waiting | dark | `IOSStateApproval/state-waiting.dark.png` |
| state=waiting | light | `IOSStateApproval/state-waiting.light.png` |
| state=notSeen | dark | `IOSStateApproval/state-notSeen.dark.png` |
| state=notSeen | light | `IOSStateApproval/state-notSeen.light.png` |
| state=offline | dark | `IOSStateApproval/state-offline.dark.png` |
| state=offline | light | `IOSStateApproval/state-offline.light.png` |
| state=declined | dark | `IOSStateApproval/state-declined.dark.png` |
| state=declined | light | `IOSStateApproval/state-declined.light.png` |
| state=approved | dark | `IOSStateApproval/state-approved.dark.png` |
| state=approved | light | `IOSStateApproval/state-approved.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform=ios, who=claude, size=30)

## Token

`--elevation-floating`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-selected`, `--fill-strong`, `--line-hair`, `--surface-card`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“{{title}}”
  - if `{{showCode}}`
    - div role=“img” aria-label=“{{picture}}”
      - each `{{bars}}` as `b`
      - if `{{inDialog}}`
        - “iPhone wants to connect”
        - “K7QM-2XFD”
        - “Approve”
      - if `{{inSettings}}`
        - “Devices”
        - “iPhone wants to connect”
        - “K7QM-2XFD”
        - “Approve”
    - span role=“img” aria-label=“Code K 7 Q M, 2 X F D” “K7QM-2XFD”
    - span role=“status”
      - svg
      - “{{status}}”
  - if `{{approved}}`
    - component **MarkIcon**
    - “SIGO-13 wrap-up”
    - “now”
    - “Mark the Android items as unverified and move on to done?”
  - h1 “{{title}}”
  - p “{{text}}”
  - if `{{primary}}`
    - button type=“button” “{{primary}}”
  - button type=“button” “{{quiet}}”

## Copy

### Template

- “iPhone wants to connect”
- “K7QM-2XFD”
- “Approve”
- “Devices”
- “Code K 7 Q M, 2 X F D”
- “SIGO-13 wrap-up”
- “now”
- “Mark the Android items as unverified and move on to done?”

### Script (default data and state-switched copy)

- “Press Approve on MacBook Pro”
- “It shows the same code.”
- “Waiting for MacBook Pro”
- “Cancel”
- “Nothing on MacBook Pro?”
- “Open Sigo there. It also waits in Settings, under Devices.”
- “MacBook Pro is offline”
- “Wake it up. The request is there as soon as it is back.”
- “Trying again”
- “MacBook Pro declined”
- “If that was a mistake, ask again and compare the codes.”
- “Ask again”
- “MacBook Pro is added”
- “Let your phone tell you when an agent needs you.”
- “Turn on notifications”
- “Not now”
- “Settings of Sigo on the computer, open at Devices, with this phone and Approve”
- “The computer, asleep”
- “Sigo on the computer. In the middle: iPhone wants to connect, K7QM-2XFD, Approve”
