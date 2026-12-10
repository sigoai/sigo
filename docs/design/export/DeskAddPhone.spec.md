<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Add phone (DeskAddPhone)

- Source: [DeskAddPhone.dc.html](../DeskAddPhone.dc.html)
- Source hash: `sha256:5128990f426ed554`
- Page title: Sigo add phone
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | waiting / connected | "waiting" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=waiting / connected | desktop | implemented | 0 |

State screenshots (run `pnpm design:render DeskAddPhone` into `docs/design/export/DeskAddPhone/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=waiting | dark | `DeskAddPhone/state-waiting.dark.png` |
| state=waiting | light | `DeskAddPhone/state-waiting.light.png` |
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
  - if `{{isDone}}`
    - svg
    - “iPhone 17 Pro connected”
  - ol
    - li
      - “1”
      - “Scan with your phone camera”
      - “If Sigo is not installed, the App Store or Google Play opens first; setup continues automatically after install.”
    - li
      - “2”
      - “Phone signs in to your account automatically”
      - “No password needed on the phone. This computer and your other computers on the account will appear.”
  - “A”
  - “alex-chen”
  - “GitHub account · official server”
  - if `{{isWaiting}}`
    - svg
    - “Waiting for phone scan…”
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
- “iPhone 17 Pro connected”
- “1”
- “Scan with your phone camera”
- “If Sigo is not installed, the App Store or Google Play opens first; setup continues automatically after install.”
- “2”
- “Phone signs in to your account automatically”
- “No password needed on the phone. This computer and your other computers on the account will appear.”
- “A”
- “alex-chen”
- “GitHub account · official server”
- “Waiting for phone scan…”
- “Add another”
- “Done”
- “Can't scan? Open Sigo on your phone and sign in with the same GitHub account.”

### Script (default data and state-switched copy)

The script has no copy.
