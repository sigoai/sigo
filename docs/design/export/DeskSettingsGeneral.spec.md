<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · General settings (DeskSettingsGeneral)

- Source: [DeskSettingsGeneral.dc.html](../DeskSettingsGeneral.dc.html)
- Source hash: `sha256:c35e15efb1489671`
- Page title: Desktop · General settings
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `view` | enum | default / advanced / updateReady / updateUnsynced / updateCurrent / updateChecking / updateDownloading / updateFailed / notificationsOff / attention / degraded / removeConfirm / neverAsks / commandTaken / commandMissing | "default" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| view=default / updateReady / updateUnsynced / updateCurrent / updateChecking / updateDownloading / updateFailed / attention / degraded / removeConfirm | desktop | partial | 1 |
| view=advanced / notificationsOff / neverAsks / commandTaken / commandMissing | desktop | partial | 0 |

State screenshots (run `pnpm design:render DeskSettingsGeneral` into `docs/design/export/DeskSettingsGeneral/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| view=default | dark | `DeskSettingsGeneral/view-default.dark.png` |
| view=default | light | `DeskSettingsGeneral/view-default.light.png` |
| view=updateReady | dark | `DeskSettingsGeneral/view-updateReady.dark.png` |
| view=updateReady | light | `DeskSettingsGeneral/view-updateReady.light.png` |
| view=updateUnsynced | dark | `DeskSettingsGeneral/view-updateUnsynced.dark.png` |
| view=updateUnsynced | light | `DeskSettingsGeneral/view-updateUnsynced.light.png` |
| view=updateCurrent | dark | `DeskSettingsGeneral/view-updateCurrent.dark.png` |
| view=updateCurrent | light | `DeskSettingsGeneral/view-updateCurrent.light.png` |
| view=updateChecking | dark | `DeskSettingsGeneral/view-updateChecking.dark.png` |
| view=updateChecking | light | `DeskSettingsGeneral/view-updateChecking.light.png` |
| view=updateDownloading | dark | `DeskSettingsGeneral/view-updateDownloading.dark.png` |
| view=updateDownloading | light | `DeskSettingsGeneral/view-updateDownloading.light.png` |
| view=updateFailed | dark | `DeskSettingsGeneral/view-updateFailed.dark.png` |
| view=updateFailed | light | `DeskSettingsGeneral/view-updateFailed.light.png` |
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
| view=neverAsks | dark | `DeskSettingsGeneral/view-neverAsks.dark.png` |
| view=neverAsks | light | `DeskSettingsGeneral/view-neverAsks.light.png` |
| view=commandTaken | dark | `DeskSettingsGeneral/view-commandTaken.dark.png` |
| view=commandTaken | light | `DeskSettingsGeneral/view-commandTaken.light.png` |
| view=commandMissing | dark | `DeskSettingsGeneral/view-commandMissing.dark.png` |
| view=commandMissing | light | `DeskSettingsGeneral/view-commandMissing.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, computer-notice={{degraded}})
- **DeskSettingsNav** (theme={{theme}}, page=general, computer-notice={{degraded}})
- **DeskComputerService** (theme={{theme}}, state={{service}})

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`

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
        - “macOS keeps Sigo quiet”
        - “Allow notifications for Sigo to hear when an agent needs you.”
        - button type=“button” “Open System Settings”
    - section
      - label “Ask before closing an agent at work”
      - button role=“switch” aria-checked=“{{asks}}” type=“button”
      - if `{{upToDate}}`
        - “Sigo 0.2.0”
        - button type=“button” “Check for updates”
      - if `{{updateCurrent}}`
        - “Sigo 0.2.0”
        - “Up to date”
        - button type=“button” “Check for updates”
      - if `{{updateChecking}}`
        - “Sigo 0.2.0”
        - “Checking for updates…”
      - if `{{updateDownloading}}`
        - “Sigo 0.2.0”
        - “Downloading 0.3.0, 40%”
      - if `{{updateFailed}}`
        - “Sigo 0.2.0”
        - “Could not download the update. Check your connection.”
        - button type=“button” “Try again”
      - if `{{updateReady}}`
        - “Sigo 0.3.0 is ready”
        - “Your terminals keep running”
        - button type=“button” “Release notes”
        - button type=“button” “Restart”
      - if `{{updateUnsynced}}`
        - “Sigo 0.3.0 is ready”
        - “Waits until 3 changes are synced”
        - button type=“button” “Release notes”
        - button type=“button” “Install anyway”
      - if `{{commandTaken}}`
        - “The sigo command is not installed”
        - “Another program named sigo is in ~/.local/bin. Move it, then try again.”
        - button type=“button” “Try again”
      - if `{{commandMissing}}`
        - “The sigo command is not installed”
        - “Check that Sigo can write to ~/.local/bin, then try again.”
        - button type=“button” “Try again”
      - button aria-expanded=“{{advancedOpen}}” type=“button”
        - “Advanced”
        - svg
      - if `{{advanced}}`
        - label “Download updates automatically”
        - button role=“switch” aria-checked=“true” type=“button”
        - if `{{coreOk}}`
          - “What runs your terminals”
          - “Built in”
          - button type=“button” “Change…”
        - if `{{coreDown}}`
          - “What runs your terminals”
          - “It does not answer.”
          - “Your agents may still be running.”
          - button type=“button” “Change…”
          - button type=“button” “Reconnect”
        - “Remove Sigo from this computer”
        - button type=“button” “Remove…”
  - if `{{removing}}`
    - div role=“alertdialog” aria-modal=“true”
      - h2 “Remove Sigo from this computer?”
      - p “It stops running in the background, and your other devices can't reach this computer any more. Your projects stay. You can then delete the app.”
      - button type=“button” “Cancel”
      - button type=“button”
        - “Remove Sigo”
        - “⌘⏎”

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
- “macOS keeps Sigo quiet”
- “Allow notifications for Sigo to hear when an agent needs you.”
- “Open System Settings”
- “Ask before closing an agent at work”
- “Sigo 0.2.0”
- “Check for updates”
- “Up to date”
- “Checking for updates…”
- “Downloading 0.3.0, 40%”
- “Could not download the update. Check your connection.”
- “Try again”
- “Sigo 0.3.0 is ready”
- “Your terminals keep running”
- “Release notes”
- “Restart”
- “Waits until 3 changes are synced”
- “Install anyway”
- “The sigo command is not installed”
- “Another program named sigo is in ~/.local/bin. Move it, then try again.”
- “Check that Sigo can write to ~/.local/bin, then try again.”
- “Advanced”
- “Download updates automatically”
- “What runs your terminals”
- “Built in”
- “Change…”
- “It does not answer.”
- “Your agents may still be running.”
- “Reconnect”
- “Remove Sigo from this computer”
- “Remove…”
- “Remove Sigo from this computer?”
- “It stops running in the background, and your other devices can't reach this computer any more. Your projects stay. You can then delete the app.”
- “Cancel”
- “Remove Sigo”
- “⌘⏎”

### Script (default data and state-switched copy)

The script has no copy.
