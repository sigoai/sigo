<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Startup recovery (DeskComputerOffline)

- Source: [DeskComputerOffline.dc.html](../DeskComputerOffline.dc.html)
- Source hash: `sha256:48301079a1015edc`
- Page title: Desktop · Startup recovery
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

`--fg`, `--fg-muted`, `--fill-regular`, `--font-sans`, `--line-control`, `--line-hair`, `--radius-capsule`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“region” aria-label=“Sigo main window”
  - header
    - “Sigo”
    - button type=“button” “Settings”
  - main
    - h1 “Workbench unavailable”
    - p “{{recoveryDetail}}”
    - component **DeskComputerService**

## Copy

### Template

- “Sigo main window”
- “Sigo”
- “Settings”
- “Workbench unavailable”

### Script (default data and state-switched copy)

- “The workbench will open once Desktop can connect to this computer.”
- “The workbench will open once the computer service is online.”
