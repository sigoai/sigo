<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · This computer (DeskComputerService)

- Source: [DeskComputerService.dc.html](../DeskComputerService.dc.html)
- Source hash: `sha256:eea71b5d743ec21c`
- Page title: Desktop · This computer
- Group: Desktop / Web
- Preview size: 615 × 280
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | running / degraded / offline / starting / updating / attention / startFailed / updateDesktop / updateComputer / removed | "running" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=running / degraded / offline / starting / updating / attention / startFailed / updateDesktop / updateComputer / removed | desktop | implemented | 0 |

State screenshots (run `pnpm design:render DeskComputerService` into `docs/design/export/DeskComputerService/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=running | dark | `DeskComputerService/state-running.dark.png` |
| state=running | light | `DeskComputerService/state-running.light.png` |
| state=degraded | dark | `DeskComputerService/state-degraded.dark.png` |
| state=degraded | light | `DeskComputerService/state-degraded.light.png` |
| state=offline | dark | `DeskComputerService/state-offline.dark.png` |
| state=offline | light | `DeskComputerService/state-offline.light.png` |
| state=starting | dark | `DeskComputerService/state-starting.dark.png` |
| state=starting | light | `DeskComputerService/state-starting.light.png` |
| state=updating | dark | `DeskComputerService/state-updating.dark.png` |
| state=updating | light | `DeskComputerService/state-updating.light.png` |
| state=attention | dark | `DeskComputerService/state-attention.dark.png` |
| state=attention | light | `DeskComputerService/state-attention.light.png` |
| state=startFailed | dark | `DeskComputerService/state-startFailed.dark.png` |
| state=startFailed | light | `DeskComputerService/state-startFailed.light.png` |
| state=updateDesktop | dark | `DeskComputerService/state-updateDesktop.dark.png` |
| state=updateDesktop | light | `DeskComputerService/state-updateDesktop.light.png` |
| state=updateComputer | dark | `DeskComputerService/state-updateComputer.dark.png` |
| state=updateComputer | light | `DeskComputerService/state-updateComputer.light.png` |
| state=removed | dark | `DeskComputerService/state-removed.dark.png` |
| state=removed | light | `DeskComputerService/state-removed.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fill-regular`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--status-attention`, `--surface-card`, `--surface-group`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section
  - h2 “This computer”
  - div role=“status”
    - “{{label}}”
    - “{{description}}”
    - if `{{hasAction}}`
      - button type=“button” “{{action}}”
  - if `{{hasFailure}}`
    - “Sigo 0.4.0 failed to start 4 times”
    - “Could not open the database. Another process is using it.”
    - code “database_locked”
    - “Last failure”
    - “Dec 17, 2026, 2:02 PM”
    - button type=“button” “Copy details”
  - if `{{isDegraded}}`
    - div role=“list” aria-label=“Features that need attention”
      - each `{{modules}}` as `m`
        - div role=“listitem” aria-label=“{{m.name}}”
          - “{{m.name}}”
          - “{{m.message}}”
          - code “{{m.code}}”
          - if `{{m.command}}`
            - “Run”
            - code “{{m.command}}”
          - if `{{m.step}}` “{{m.step}}”
          - if `{{m.command}}`
            - button type=“button” “Copy command”

## Copy

### Template

- “This computer”
- “Sigo 0.4.0 failed to start 4 times”
- “Could not open the database. Another process is using it.”
- “database_locked”
- “Last failure”
- “Dec 17, 2026, 2:02 PM”
- “Copy details”
- “Features that need attention”
- “Run”
- “Copy command”

### Script (default data and state-switched copy)

- “Computer service is running”
- “Sigo stays running on this computer after you quit the app.”
- “Go offline”
- “Some features need attention. Everything else keeps working.”
- “Computer offline”
- “Other devices cannot connect until you go online.”
- “Go online”
- “Starting computer service”
- “Other devices can connect once the service is ready.”
- “Updating this computer”
- “Installing the computer service that matches this version of Desktop.”
- “Computer service needs attention”
- “Try again to restore access from your other devices.”
- “Sigo could not start on this computer. Go online to try again.”
- “Desktop needs an update”
- “The computer service is version 0.5.0 and needs a newer Desktop. Update Desktop to connect.”
- “Update Desktop”
- “This computer needs an update”
- “The computer service is version 0.1.0 and is too old for this Desktop.”
- “Update this computer”
- “Computer service removed”
- “The background service and its system registration were removed.”
- “Bots”
- “file is not a database”
- “sigo doctor”
- “Connected service”
- “Connector 'Linear' (linear) credential could not be decrypted and needs re-authorization.”
- “Reconnect Linear in Connected services (sigo open)”
