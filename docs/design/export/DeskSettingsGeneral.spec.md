<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · General settings (DeskSettingsGeneral)

- Source: [DeskSettingsGeneral.dc.html](../DeskSettingsGeneral.dc.html)
- Source hash: `sha256:2420511524616e77`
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
| `view` | enum | default / updateReady / attention / degraded / removeConfirm | "default" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, view=default / updateReady / attention / degraded / removeConfirm | desktop | implemented | 0 |
| platform=web, view=default | web | implemented | 1 |

State screenshots (run `pnpm design:render DeskSettingsGeneral` into `docs/design/export/DeskSettingsGeneral/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, view=default | dark | `DeskSettingsGeneral/platform-desktop__view-default.dark.png` |
| platform=desktop, view=default | light | `DeskSettingsGeneral/platform-desktop__view-default.light.png` |
| platform=desktop, view=updateReady | dark | `DeskSettingsGeneral/platform-desktop__view-updateReady.dark.png` |
| platform=desktop, view=updateReady | light | `DeskSettingsGeneral/platform-desktop__view-updateReady.light.png` |
| platform=desktop, view=attention | dark | `DeskSettingsGeneral/platform-desktop__view-attention.dark.png` |
| platform=desktop, view=attention | light | `DeskSettingsGeneral/platform-desktop__view-attention.light.png` |
| platform=desktop, view=degraded | dark | `DeskSettingsGeneral/platform-desktop__view-degraded.dark.png` |
| platform=desktop, view=degraded | light | `DeskSettingsGeneral/platform-desktop__view-degraded.light.png` |
| platform=desktop, view=removeConfirm | dark | `DeskSettingsGeneral/platform-desktop__view-removeConfirm.dark.png` |
| platform=desktop, view=removeConfirm | light | `DeskSettingsGeneral/platform-desktop__view-removeConfirm.light.png` |
| platform=web, view=default | dark | `DeskSettingsGeneral/platform-web__view-default.dark.png` |
| platform=web, view=default | light | `DeskSettingsGeneral/platform-web__view-default.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, computer-notice={{degraded}})
- **DeskSettingsNav** (theme={{theme}}, page=general, platform=desktop, computer-notice={{degraded}})
- **DeskComputerService** (theme={{theme}}, state=degraded)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-card-dim`, `--surface-ground`, `--surface-group`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“true”
  - aside
    - h2 “Settings”
    - component **DeskSettingsNav**
  - header
    - h3 “General”
    - button aria-label=“Close settings” type=“button”
      - svg
  - main
    - if `{{isDesktop}}`
      - section
        - h2 “Startup”
        - label “Start in the background at login”
        - “Keeps this computer online for your phone, with no window open”
        - button role=“switch” aria-checked=“true” type=“button”
      - section
        - h2 “Updates”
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
        - h2 “This computer”
        - “{{serviceLabel}}”
        - “{{serviceBody}}”
        - button type=“button” “{{serviceAction}}”
    - section
      - h2 “Advanced”
      - “Local core”
      - “{{coreBody}}”
      - if `{{coreOk}}`
        - button type=“button” “Change...”
      - if `{{coreDown}}`
        - button type=“button” “Choose core”
        - button type=“button” “Find again”
      - if `{{isDesktop}}`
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

- “Settings”
- “General”
- “Close settings”
- “Startup”
- “Start in the background at login”
- “Keeps this computer online for your phone, with no window open”
- “Updates”
- “Version 0.2.0”
- “Sigo is up to date.”
- “Check for updates”
- “Version 0.3.0 is ready”
- “You have 0.2.0. Running terminals stay untouched.”
- “Release notes”
- “Restart to update”
- “Download updates automatically”
- “Verified updates download in the background”
- “This computer”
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

- “Computer service needs attention”
- “Computer service is running”
- “Try again to restore access from your other devices.”
- “Sigo stays running on this computer after you quit the app.”
- “Go online”
- “Go offline”
- “herdr-core not responding · start it, or choose another core”
- “Connected to herdr-core · 14 terminals”
