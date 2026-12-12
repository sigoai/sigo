<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · This computer (DeskComputerService)

- Source: [DeskComputerService.dc.html](../DeskComputerService.dc.html)
- Source hash: `sha256:7b130bc1a4926d72`
- Page title: Desktop · This computer
- Group: Desktop / Web
- Preview size: 615 × 141
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | running / offline / starting / attention / removed | "running" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=running / offline / starting / attention / removed | desktop | implemented | 0 |

State screenshots (run `pnpm design:render DeskComputerService` into `docs/design/export/DeskComputerService/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=running | dark | `DeskComputerService/state-running.dark.png` |
| state=running | light | `DeskComputerService/state-running.light.png` |
| state=offline | dark | `DeskComputerService/state-offline.dark.png` |
| state=offline | light | `DeskComputerService/state-offline.light.png` |
| state=starting | dark | `DeskComputerService/state-starting.dark.png` |
| state=starting | light | `DeskComputerService/state-starting.light.png` |
| state=attention | dark | `DeskComputerService/state-attention.dark.png` |
| state=attention | light | `DeskComputerService/state-attention.light.png` |
| state=removed | dark | `DeskComputerService/state-removed.dark.png` |
| state=removed | light | `DeskComputerService/state-removed.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg`, `--fg-muted`, `--fg-subtle`, `--fill-regular`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section
  - h2 “This computer”
  - “{{label}}”
  - “{{description}}”
  - if `{{hasAction}}`
    - button type=“button” “{{action}}”
  - if `{{canRemove}}`
    - “Remove Sigo from this computer”
    - “Stops the computer service and removes its system registration.”
    - button type=“button” “Remove Sigo...”

## Copy

### Template

- “This computer”
- “Remove Sigo from this computer”
- “Stops the computer service and removes its system registration.”
- “Remove Sigo...”

### Script (default data and state-switched copy)

- “Computer service is running”
- “Sigo stays running on this computer after you quit the app.”
- “Go offline”
- “Computer offline”
- “Other devices cannot connect until you go online.”
- “Go online”
- “Starting computer service”
- “Other devices can connect once the service is ready.”
- “Computer service needs attention”
- “Try again to restore access from your other devices.”
- “Computer service removed”
- “The background service and its system registration were removed.”
