<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Scan to connect (IOSPair)

- Source: [IOSPair.dc.html](../IOSPair.dc.html)
- Source hash: `sha256:f5f3ea664b83ed7e`
- Page title: Sigo iOS scan to connect
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | scan / signedOut / reuse / switch / waiting / retry / expired | "signedOut" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=scan / signedOut / reuse / switch / waiting / retry / expired | ios | implemented | 0 |

State screenshots (run `pnpm design:render IOSPair` into `docs/design/export/IOSPair/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=scan | dark | `IOSPair/state-scan.dark.png` |
| state=scan | light | `IOSPair/state-scan.light.png` |
| state=signedOut | dark | `IOSPair/state-signedOut.dark.png` |
| state=signedOut | light | `IOSPair/state-signedOut.light.png` |
| state=reuse | dark | `IOSPair/state-reuse.dark.png` |
| state=reuse | light | `IOSPair/state-reuse.light.png` |
| state=switch | dark | `IOSPair/state-switch.dark.png` |
| state=switch | light | `IOSPair/state-switch.light.png` |
| state=waiting | dark | `IOSPair/state-waiting.dark.png` |
| state=waiting | light | `IOSPair/state-waiting.light.png` |
| state=retry | dark | `IOSPair/state-retry.dark.png` |
| state=retry | light | `IOSPair/state-retry.light.png` |
| state=expired | dark | `IOSPair/state-expired.dark.png` |
| state=expired | light | `IOSPair/state-expired.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fill-grabber`, `--surface-card`, `--surface-modal`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-avatar`, `--fill-grabber`, `--line-hair`, `--status-done`, `--surface-card`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“img” aria-label=“Camera view: QR code in the computer's “Add phone” window”
  - if `{{scanning}}` “[QR code on computer]”
- button aria-label=“Close” type=“button”
  - svg
- “Scan to connect”
- if `{{scanning}}`
  - button aria-label=“Turn on flashlight” type=“button”
    - svg
- p “Open “Add phone” in Sigo on your computer”
- if `{{showSheet}}`
  - section aria-label=“Confirm phone connection”
    - h1 “{{heading}}”
    - svg
    - “MacBook Pro”
    - “alex-chen · api.sigo.sh”
    - if `{{switching}}`
      - p “Currently signed in as Riley · sigo.example.com”
    - if `{{waiting}}`
      - p “On MacBook Pro, approve Alex's iPhone with this verification code.”
      - strong aria-label=“Verification code 428-531” “428-531”
    - if `{{problem}}`
      - p role=“alert” “{{message}}”
    - button type=“button” “{{action}}”

## Copy

### Template

- “Camera view: QR code in the computer's “Add phone” window”
- “[QR code on computer]”
- “Close”
- “Scan to connect”
- “Turn on flashlight”
- “Open “Add phone” in Sigo on your computer”
- “Confirm phone connection”
- “MacBook Pro”
- “alex-chen · api.sigo.sh”
- “Currently signed in as Riley · sigo.example.com”
- “On MacBook Pro, approve Alex's iPhone with this verification code.”
- “Verification code 428-531”
- “428-531”

### Script (default data and state-switched copy)

- “Sign in and connect”
- “Connect”
- “Switch account and connect”
- “Cancel request”
- “Try again”
- “Scan a new QR code”
- “Approve this phone”
- “Connect to computer”
- “This QR code was used, expired or cancelled. Open "Add phone" on your computer and scan a new QR code.”
- “Could not reach the computer or service. Try again.”
