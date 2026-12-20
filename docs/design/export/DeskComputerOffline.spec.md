<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Settings while offline (DeskComputerOffline)

- Source: [DeskComputerOffline.dc.html](../DeskComputerOffline.dc.html)
- Source hash: `sha256:a287f6324d5626d8`
- Page title: Desktop · Settings while offline
- Group: Desktop / Web
- Preview size: 1280 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | offline / attention / startFailed / updateDesktop / updateComputer | "startFailed" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=offline / attention / startFailed / updateDesktop / updateComputer | desktop | implemented | 0 |

State screenshots (run `pnpm design:render DeskComputerOffline` into `docs/design/export/DeskComputerOffline/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=offline | dark | `DeskComputerOffline/state-offline.dark.png` |
| state=offline | light | `DeskComputerOffline/state-offline.light.png` |
| state=attention | dark | `DeskComputerOffline/state-attention.dark.png` |
| state=attention | light | `DeskComputerOffline/state-attention.light.png` |
| state=startFailed | dark | `DeskComputerOffline/state-startFailed.dark.png` |
| state=startFailed | light | `DeskComputerOffline/state-startFailed.light.png` |
| state=updateDesktop | dark | `DeskComputerOffline/state-updateDesktop.dark.png` |
| state=updateDesktop | light | `DeskComputerOffline/state-updateDesktop.light.png` |
| state=updateComputer | dark | `DeskComputerOffline/state-updateComputer.dark.png` |
| state=updateComputer | light | `DeskComputerOffline/state-updateComputer.light.png` |

## Shared components

- **DeskComputerService** (theme={{theme}}, state={{state}})

## Token

`--danger`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fill-faint`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-hair`, `--radius-capsule`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main
  - h1 “Settings”
  - component **DeskComputerService**
  - section
    - h2 “Updates”
    - “Sigo 0.4.0”
    - button type=“button” “Check for updates”
    - label “Download updates automatically”
    - button role=“switch” aria-checked=“true” type=“button”
  - section
    - h2 “Advanced”
    - “Remove Sigo from this computer”
    - “Stops it running in the background and disconnects your other devices”
    - button type=“button” “Remove…”

## Copy

### Template

- “Settings”
- “Updates”
- “Sigo 0.4.0”
- “Check for updates”
- “Download updates automatically”
- “Advanced”
- “Remove Sigo from this computer”
- “Stops it running in the background and disconnects your other devices”
- “Remove…”

### Script (default data and state-switched copy)

The script has no copy.
