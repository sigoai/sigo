<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Add phone (DeskAddPhone)

- Source: [DeskAddPhone.dc.html](../DeskAddPhone.dc.html)
- Source hash: `sha256:b9fac121ded9e3a8`
- Page title: Sigo add phone
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | waiting / approval / connected | "waiting" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=waiting / approval / connected | desktop | partial | 5 |

State screenshots (run `pnpm design:render DeskAddPhone` into `docs/design/export/DeskAddPhone/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=waiting | dark | `DeskAddPhone/state-waiting.dark.png` |
| state=waiting | light | `DeskAddPhone/state-waiting.light.png` |
| state=approval | dark | `DeskAddPhone/state-approval.dark.png` |
| state=approval | light | `DeskAddPhone/state-approval.light.png` |
| state=connected | dark | `DeskAddPhone/state-connected.dark.png` |
| state=connected | light | `DeskAddPhone/state-connected.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})

## Token

`--accent`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-done`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-modal=“true”
  - header
    - h2 “Add phone”
    - button aria-label=“Close” type=“button”
      - svg
  - if `{{isWaiting}}`
    - div role=“img” aria-label=“QR code for adding a phone”
      - each `{{cells}}` as `c`
    - “Refreshes in 4:52 · single use”
  - if `{{isApproval}}`
    - “iPhone 17 Pro”
    - “Verification code”
    - “ABCD-EFGH”
  - if `{{isDone}}`
    - svg
    - “iPhone 17 Pro connected”
  - if `{{isApproval}}` “Match this code on your phone before approving. You can also approve this request from Inbox.”
  - if `{{isWaiting}}`
    - ol
      - li
        - “1”
        - “Scan from Add computer in Sigo”
        - “Install Sigo from the App Store on iPhone or Google Play on Android. Then open Sigo and scan a valid QR code.”
      - li
        - “2”
        - “Confirm the account and computer”
        - “Review the account, service and computer on your phone, then connect. If the computer requires approval, verify the matching code.”
  - “A”
  - “alex-chen”
  - “GitHub account · official server”
  - if `{{isWaiting}}`
    - svg
    - “Waiting for phone scan…”
  - if `{{isApproval}}`
    - button type=“button” “Approve phone”
  - if `{{isDone}}`
    - button type=“button” “Add another”
    - button type=“button” “Done”
  - footer “Can't scan? Open Sigo on your phone and sign in with the same GitHub account.”

## Copy

### Template

- “Add phone”
- “Close”
- “QR code for adding a phone”
- “Refreshes in 4:52 · single use”
- “iPhone 17 Pro”
- “Verification code”
- “ABCD-EFGH”
- “iPhone 17 Pro connected”
- “Match this code on your phone before approving. You can also approve this request from Inbox.”
- “1”
- “Scan from Add computer in Sigo”
- “Install Sigo from the App Store on iPhone or Google Play on Android. Then open Sigo and scan a valid QR code.”
- “2”
- “Confirm the account and computer”
- “Review the account, service and computer on your phone, then connect. If the computer requires approval, verify the matching code.”
- “A”
- “alex-chen”
- “GitHub account · official server”
- “Waiting for phone scan…”
- “Approve phone”
- “Add another”
- “Done”
- “Can't scan? Open Sigo on your phone and sign in with the same GitHub account.”

### Script (default data and state-switched copy)

The script has no copy.
