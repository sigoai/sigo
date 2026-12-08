<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Scan to sign in (IOSPair)

- Source: [IOSPair.dc.html](../IOSPair.dc.html)
- Source hash: `sha256:28b982d5cc2afe37`
- Page title: Sigo iOS scan to sign in
- Group: iOS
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

State screenshots (run `pnpm design:render IOSPair` into `docs/design/export/IOSPair/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IOSPair/default.dark.png` |
| default | light | `IOSPair/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-avatar`, `--fill-grabber`, `--surface-card`, `--surface-modal`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-avatar`, `--fill-grabber`, `--line-hair`, `--status-done`, `--surface-card`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“img” aria-label=“Camera view: QR code in the computer's “Add phone” window” “[QR code on computer]”
- button aria-label=“Close” type=“button”
  - svg
- “Scan to sign in”
- button aria-label=“Turn on flashlight” type=“button”
  - svg
- p “Open “Add phone” in Sigo on your computer”
- section aria-label=“Account found by scan”
  - “A”
  - “alex-chen”
  - “GitHub account · from MacBook Pro”
  - svg
  - “After signing in you'll see the 3 computers on this account”
  - button type=“button” “Sign in and connect”
  - p “The QR code works once. If it is not your computer, close this.”

## Copy

### Template

- “Camera view: QR code in the computer's “Add phone” window”
- “[QR code on computer]”
- “Close”
- “Scan to sign in”
- “Turn on flashlight”
- “Open “Add phone” in Sigo on your computer”
- “Account found by scan”
- “A”
- “alex-chen”
- “GitHub account · from MacBook Pro”
- “After signing in you'll see the 3 computers on this account”
- “Sign in and connect”
- “The QR code works once. If it is not your computer, close this.”

### Script (default data and state-switched copy)

The script has no copy.
