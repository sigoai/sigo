<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · General settings (DeskSettingsGeneral)

- Source: [DeskSettingsGeneral.dc.html](../DeskSettingsGeneral.dc.html)
- Source hash: `sha256:00795d11b6196d3f`
- Page title: Sigo general settings
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | default / updateReady / attention / degraded / removeConfirm | "default" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=default / updateReady / attention / degraded / removeConfirm | desktop | partial | 1 |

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

## Shared components

- **DeskShell** (theme={{theme}}, computer-notice={{degraded}})
- **DeskSettingsNav** (theme={{theme}}, page=general, computer-notice={{degraded}})
- **DeskComputerService** (theme={{theme}}, state=degraded)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-panel`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-pane`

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
    - if `{{degraded}}`
      - component **DeskComputerService**
    - if `{{plainService}}`
      - section
        - h2 “This computer”
        - div role=“status”
          - “{{serviceLabel}}”
          - “{{serviceBody}}”
          - button type=“button” “{{serviceAction}}”
        - label “Start at login”
        - “Starts in the background when you log in, with no window”
        - button role=“switch” aria-checked=“true” type=“button”
    - section
      - h2 “Updates”
      - if `{{upToDate}}`
        - “Sigo 0.2.0”
        - “Up to date”
        - button type=“button” “Check for updates”
      - if `{{updateReady}}`
        - “Sigo 0.3.0 is ready”
        - “You have 0.2.0. Your terminals keep running”
        - button type=“button” “Release notes”
        - button type=“button” “Restart to update”
      - label “Download updates automatically”
      - button role=“switch” aria-checked=“true” type=“button”
    - section
      - h2 “Advanced”
      - “Local core”
      - “{{coreBody}}”
      - if `{{coreOk}}`
        - button type=“button” “Change…”
      - if `{{coreDown}}`
        - button type=“button” “Choose core…”
        - button type=“button” “Find again”
      - “Remove Sigo from this computer”
      - “Stops it running in the background and disconnects your other devices”
      - button type=“button” “Remove…”
  - if `{{removing}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Remove Sigo from this computer?”
      - p “Sigo stops running in the background and won't start at login, so your other devices can no longer reach this computer. You can then uninstall the app as usual.”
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
- “This computer”
- “Start at login”
- “Starts in the background when you log in, with no window”
- “Updates”
- “Sigo 0.2.0”
- “Up to date”
- “Check for updates”
- “Sigo 0.3.0 is ready”
- “You have 0.2.0. Your terminals keep running”
- “Release notes”
- “Restart to update”
- “Download updates automatically”
- “Advanced”
- “Local core”
- “Change…”
- “Choose core…”
- “Find again”
- “Remove Sigo from this computer”
- “Stops it running in the background and disconnects your other devices”
- “Remove…”
- “Remove Sigo from this computer?”
- “Sigo stops running in the background and won't start at login, so your other devices can no longer reach this computer. You can then uninstall the app as usual.”
- “Cancel”
- “Remove Sigo”

### Script (default data and state-switched copy)

- “Can't go online”
- “Online”
- “Your other devices can't reach it. Go online to try again”
- “Your other devices can reach it, even after you quit Sigo”
- “Go online”
- “Go offline”
- “Not responding · start it or choose another core”
- “Connected · 14 terminals”
