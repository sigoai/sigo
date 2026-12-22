<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · General settings (DeskSettingsGeneral)

- Source: [DeskSettingsGeneral.dc.html](../DeskSettingsGeneral.dc.html)
- Source hash: `sha256:f85e7c625a33910e`
- Page title: Desktop · General settings
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | default / advanced / updateReady / notificationsOff / attention / degraded / removeConfirm | "default" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=default / updateReady / attention / degraded / removeConfirm | desktop | partial | 1 |
| view=advanced / notificationsOff | desktop | partial | 0 |

State screenshots (run `pnpm design:render DeskSettingsGeneral` into `docs/design/export/DeskSettingsGeneral/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=default | dark | `DeskSettingsGeneral/view-default.dark.png` |
| view=default | light | `DeskSettingsGeneral/view-default.light.png` |
| view=updateReady | dark | `DeskSettingsGeneral/view-updateReady.dark.png` |
| view=updateReady | light | `DeskSettingsGeneral/view-updateReady.light.png` |
| view=attention | dark | `DeskSettingsGeneral/view-attention.dark.png` |
| view=attention | light | `DeskSettingsGeneral/view-attention.light.png` |
| view=degraded | dark | `DeskSettingsGeneral/view-degraded.dark.png` |
| view=degraded | light | `DeskSettingsGeneral/view-degraded.light.png` |
| view=removeConfirm | dark | `DeskSettingsGeneral/view-removeConfirm.dark.png` |
| view=removeConfirm | light | `DeskSettingsGeneral/view-removeConfirm.light.png` |
| view=advanced | dark | `DeskSettingsGeneral/view-advanced.dark.png` |
| view=advanced | light | `DeskSettingsGeneral/view-advanced.light.png` |
| view=notificationsOff | dark | `DeskSettingsGeneral/view-notificationsOff.dark.png` |
| view=notificationsOff | light | `DeskSettingsGeneral/view-notificationsOff.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, computer-notice={{degraded}})
- **DeskSettingsNav** (theme={{theme}}, page=general, computer-notice={{degraded}})
- **DeskComputerService** (theme={{theme}}, state={{service}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-pane`, `--surface-popover`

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
    - h1 “General”
  - main
    - component **DeskComputerService**
    - section
      - h2 “Notify me when an agent”
      - if `{{canNotify}}`
        - label “Needs you”
        - button role=“switch” aria-checked=“true” type=“button”
        - label “Finishes”
        - button role=“switch” aria-checked=“true” type=“button”
      - if `{{noNotify}}`
        - “Notifications are off in macOS”
        - button type=“button” “Open System Settings”
    - section
      - if `{{upToDate}}`
        - “Sigo 0.2.0”
        - button type=“button” “Check for updates”
      - if `{{updateReady}}`
        - “Sigo 0.3.0 is ready”
        - “Your terminals keep running”
        - button type=“button” “Release notes”
        - button type=“button” “Restart”
      - button aria-expanded=“{{advancedOpen}}” type=“button”
        - “Advanced”
        - svg
      - if `{{advanced}}`
        - label “Download updates automatically”
        - button role=“switch” aria-checked=“true” type=“button”
        - if `{{coreOk}}`
          - “Local core”
          - button type=“button” “Change…”
        - if `{{coreDown}}`
          - “Local core”
          - “Not responding”
          - button type=“button” “Choose…”
          - button type=“button” “Find again”
        - “Remove Sigo from this computer”
        - button type=“button” “Remove…”
  - if `{{removing}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Remove Sigo from this computer?”
      - p “It stops running in the background, and your other devices can't reach this computer any more. You can then delete the app.”
      - button type=“button” “Cancel”
      - button type=“button” “Remove Sigo”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “General”
- “Notify me when an agent”
- “Needs you”
- “Finishes”
- “Notifications are off in macOS”
- “Open System Settings”
- “Sigo 0.2.0”
- “Check for updates”
- “Sigo 0.3.0 is ready”
- “Your terminals keep running”
- “Release notes”
- “Restart”
- “Advanced”
- “Download updates automatically”
- “Local core”
- “Change…”
- “Not responding”
- “Choose…”
- “Find again”
- “Remove Sigo from this computer”
- “Remove…”
- “Remove Sigo from this computer?”
- “It stops running in the background, and your other devices can't reach this computer any more. You can then delete the app.”
- “Cancel”
- “Remove Sigo”

### Script (default data and state-switched copy)

The script has no copy.
