<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · General settings (DeskSettingsGeneral)

- Source: [DeskSettingsGeneral.dc.html](../DeskSettingsGeneral.dc.html)
- Source hash: `sha256:394fd5d2a3835892`
- Page title: Sigo general settings
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `view` | enum | default / updates / updateReady / attention / degraded / removeConfirm | "default" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, view=default / updates / updateReady / attention / degraded / removeConfirm | desktop | partial | 1 |
| platform=web | web | not-started | 1 |

State screenshots (run `pnpm design:render DeskSettingsGeneral` into `docs/design/export/DeskSettingsGeneral/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, view=default | dark | `DeskSettingsGeneral/platform-desktop__view-default.dark.png` |
| platform=desktop, view=default | light | `DeskSettingsGeneral/platform-desktop__view-default.light.png` |
| platform=desktop, view=updates | dark | `DeskSettingsGeneral/platform-desktop__view-updates.dark.png` |
| platform=desktop, view=updates | light | `DeskSettingsGeneral/platform-desktop__view-updates.light.png` |
| platform=desktop, view=updateReady | dark | `DeskSettingsGeneral/platform-desktop__view-updateReady.dark.png` |
| platform=desktop, view=updateReady | light | `DeskSettingsGeneral/platform-desktop__view-updateReady.light.png` |
| platform=desktop, view=attention | dark | `DeskSettingsGeneral/platform-desktop__view-attention.dark.png` |
| platform=desktop, view=attention | light | `DeskSettingsGeneral/platform-desktop__view-attention.light.png` |
| platform=desktop, view=degraded | dark | `DeskSettingsGeneral/platform-desktop__view-degraded.dark.png` |
| platform=desktop, view=degraded | light | `DeskSettingsGeneral/platform-desktop__view-degraded.light.png` |
| platform=desktop, view=removeConfirm | dark | `DeskSettingsGeneral/platform-desktop__view-removeConfirm.dark.png` |
| platform=desktop, view=removeConfirm | light | `DeskSettingsGeneral/platform-desktop__view-removeConfirm.light.png` |
| platform=web | dark | `DeskSettingsGeneral/platform-web.dark.png` |
| platform=web | light | `DeskSettingsGeneral/platform-web.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, computer-notice={{degraded}})
- **DeskSettingsNav** (theme={{theme}}, page={{navPage}}, platform={{navPlatform}}, computer-notice={{degraded}})
- **DeskComputerService** (theme={{theme}}, state=degraded)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line-control`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-card-dim`, `--surface-ground`, `--surface-group`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“region” aria-label=“Sigo workbench window”
  - component **DeskShell**
- if `{{isWeb}}`
- section role=“dialog” aria-label=“Settings” aria-modal=“{{modal}}”
  - if `{{isDesktop}}`
    - header
      - div aria-label=“Window controls”
        - button aria-label=“Close Settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
      - “Settings”
  - aside
    - if `{{isWeb}}`
      - h2 “Settings”
    - component **DeskSettingsNav**
  - header
    - h1 “{{sectionTitle}}”
    - if `{{isWeb}}`
      - button aria-label=“Close settings” type=“button”
        - svg
  - main aria-label=“{{sectionTitle}}”
    - if `{{showStartup}}`
      - section
        - h2 “Startup”
        - label “Start in the background at login”
        - “Keeps this computer online for your phone, with no window open”
        - button role=“switch” aria-checked=“true” type=“button”
    - if `{{showUpdates}}`
      - section
        - if `{{upToDate}}`
          - “Version 0.2.0”
          - “Sigo is up to date.”
          - button type=“button” “Check for updates”
        - if `{{updateReady}}`
          - “Version 0.3.0 is ready”
          - “You have 0.2.0. Running terminals stay untouched.”
          - button type=“button” “Release notes”
          - button type=“button” “Restart to update”
        - label “Download updates automatically”
        - “Verified updates download in the background”
        - button role=“switch” aria-checked=“true” type=“button”
    - if `{{degraded}}`
      - component **DeskComputerService**
    - if `{{plainService}}`
      - section
        - h2 “{{serviceHeading}}”
        - “{{serviceLabel}}”
        - “{{serviceBody}}”
        - button type=“button” “{{serviceAction}}”
    - if `{{showAdvanced}}`
      - section
        - h2 “Advanced”
        - “Local core”
        - “{{coreBody}}”
        - if `{{coreOk}}`
          - button type=“button” “Change...”
        - if `{{coreDown}}`
          - button type=“button” “Choose core”
          - button type=“button” “Find again”
        - if `{{showRemove}}`
          - “Remove Sigo from this computer”
          - “Stops the computer service and removes its system registration”
          - button type=“button” “Remove Sigo...”
  - if `{{removing}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Remove Sigo from this computer?”
      - p “This stops the computer service, removes its system registration, and turns off launch at login. You can then uninstall the app as usual.”
      - button type=“button” “Cancel”
      - button type=“button” “Remove Sigo”

## Copy

### Template

- “Sigo workbench window”
- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Close settings”
- “Startup”
- “Start in the background at login”
- “Keeps this computer online for your phone, with no window open”
- “Version 0.2.0”
- “Sigo is up to date.”
- “Check for updates”
- “Version 0.3.0 is ready”
- “You have 0.2.0. Running terminals stay untouched.”
- “Release notes”
- “Restart to update”
- “Download updates automatically”
- “Verified updates download in the background”
- “Advanced”
- “Local core”
- “Change...”
- “Choose core”
- “Find again”
- “Remove Sigo from this computer”
- “Stops the computer service and removes its system registration”
- “Remove Sigo...”
- “Remove Sigo from this computer?”
- “This stops the computer service, removes its system registration, and turns off launch at login. You can then uninstall the app as usual.”
- “Cancel”
- “Remove Sigo”

### Script (default data and state-switched copy)

- “General”
- “Updates”
- “This computer”
- “Computer service”
- “Computer service needs attention”
- “Computer service is running”
- “Try again to restore access from your other devices.”
- “Sigo stays running on this computer after you quit the app.”
- “Go online”
- “Go offline”
- “herdr-core not responding · start it, or choose another core”
- “Connected to herdr-core · 14 terminals”
