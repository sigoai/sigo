<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Scan to connect (IOSPair)

- Source: [IOSPair.dc.html](../IOSPair.dc.html)
- Source hash: `sha256:60c1173ae546933b`
- Page title: iOS · Scan the code
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | scan / otherCode / noCamera / reuse / signedOut / switch / connecting / retry / expired | "scan" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=scan / signedOut / reuse / switch / retry / expired | ios | partial | 1 |
| state=otherCode / noCamera / connecting | ios | not-started | 0 |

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
| state=retry | dark | `IOSPair/state-retry.dark.png` |
| state=retry | light | `IOSPair/state-retry.light.png` |
| state=expired | dark | `IOSPair/state-expired.dark.png` |
| state=expired | light | `IOSPair/state-expired.light.png` |
| state=otherCode | dark | `IOSPair/state-otherCode.dark.png` |
| state=otherCode | light | `IOSPair/state-otherCode.light.png` |
| state=noCamera | dark | `IOSPair/state-noCamera.dark.png` |
| state=noCamera | light | `IOSPair/state-noCamera.light.png` |
| state=connecting | dark | `IOSPair/state-connecting.dark.png` |
| state=connecting | light | `IOSPair/state-connecting.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fill-primary`, `--fill-strong`, `--line-glass`, `--line-glass-highlight`, `--surface-canvas`, `--surface-glass`, `--surface-ground`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Scan the code”
  - if `{{camera}}`
    - div role=“img” aria-label=“Camera”
      - svg
      - if `{{showQr}}`
        - svg
  - if `{{bar}}`
    - header aria-label=“Navigation”
      - button aria-label=“Close” type=“button”
        - svg
      - if `{{camera}}`
        - button aria-label=“Turn on light” type=“button”
          - svg
    - h1 “{{title}}”
    - p “{{text}}”
    - if `{{problem}}`
      - p role=“alert” “{{problem}}”
    - if `{{settings}}`
      - button type=“button” “Open iPhone Settings”
    - if `{{tail}}`
  - if `{{sheet}}`
    - section role=“dialog” aria-label=“{{sheet.title}}” aria-modal=“true”
      - header
        - h1 “{{sheet.title}}”
        - button aria-label=“Close” type=“button”
          - svg
      - p “{{sheet.text}}”
      - if `{{sheet.note}}`
        - p
          - svg
          - “{{sheet.note}}”
      - button type=“button”
        - if `{{busy}}`
          - svg
        - “{{sheet.action}}”

## Copy

### Template

- “Scan the code”
- “Camera”
- “Navigation”
- “Close”
- “Turn on light”
- “Open iPhone Settings”

### Script (default data and state-switched copy)

- “M”
- “Only this phone and MacBook Pro can read what they send each other.”
- “Add MacBook Pro?”
- “It is signed in as zio@example.com, like this phone.”
- “Add computer”
- “You sign in as zio@example.com first, the account it uses.”
- “Sign in”
- “Switch to zio@example.com?”
- “MacBook Pro uses that account. This phone leaves zio@work.example and its computers.”
- “Switch account”
- “Adding…”
- “MacBook Pro did not answer”
- “Check that it is awake and online. The code still works.”
- “Try again”
- “This code has run out”
- “A code works once and for five minutes. Press Get a new code on your computer.”
- “Scan again”
- “Sigo can’t use the camera”
- “Scan the code on your computer”
- “Turn on Camera for Sigo in iPhone Settings, then come back.”
- “In Sigo there, open Settings, then Devices, and press Add phone.”
- “That code is not from Sigo.”
