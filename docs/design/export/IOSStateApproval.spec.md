<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# State · Waiting for approval (IOSStateApproval)

- Source: [IOSStateApproval.dc.html](../IOSStateApproval.dc.html)
- Source hash: `sha256:8158b89b1b31119e`
- Page title: Sigo iOS Waiting for approval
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

State screenshots (run `pnpm design:render IOSStateApproval` into `docs/design/export/IOSStateApproval/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IOSStateApproval/default.dark.png` |
| default | light | `IOSStateApproval/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-key`, `--line-hair`, `--status-attention`, `--status-attention-dim`, `--surface-canvas`, `--surface-card`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-key`, `--line-hair`, `--status-attention`, `--status-attention-dim`, `--surface-canvas`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- a aria-label=“Back” → IOSInbox
  - svg
- svg
- h1 “Waiting for studio-linux approval”
- p “This computer has new-device approval on. Check the code below on the computer or any connected device.”
- “Verification code”
- “K7QM-2XFD”
- “Expires in 9 min; a new one is issued when it expires”
- ol
  - li
    - “1”
    - “Sigo on the computer will show "iPhone 17 Pro requests access"”
  - li
    - “2”
    - “If the codes match, tap "Approve". This screen opens automatically.”
- span role=“status”
  - svg
  - “Waiting for approval…”
- button type=“button” “Cancel”

## Copy

### Template

- “Back”
- “Waiting for studio-linux approval”
- “This computer has new-device approval on. Check the code below on the computer or any connected device.”
- “Verification code”
- “K7QM-2XFD”
- “Expires in 9 min; a new one is issued when it expires”
- “1”
- “Sigo on the computer will show "iPhone 17 Pro requests access"”
- “2”
- “If the codes match, tap "Approve". This screen opens automatically.”
- “Waiting for approval…”
- “Cancel”

### Script (default data and state-switched copy)

The script has no copy.
