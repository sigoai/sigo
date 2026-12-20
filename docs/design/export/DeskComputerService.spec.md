<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · This computer (DeskComputerService)

- Source: [DeskComputerService.dc.html](../DeskComputerService.dc.html)
- Source hash: `sha256:2b0e522fc5dc14db`
- Page title: Desktop · This computer
- Group: Desktop / Web
- Preview size: 615 × 340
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

`--accent`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-faint`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--radius-capsule`, `--status-attention`, `--status-done`, `--surface-pane`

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
  - label “Start at login”
  - “Starts in the background when you log in, with no window”
  - button role=“switch” aria-checked=“{{loginOn}}” type=“button”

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
- “Start at login”
- “Starts in the background when you log in, with no window”

### Script (default data and state-switched copy)

- “Online”
- “Your other devices can reach it, even after you quit Sigo”
- “Go offline”
- “Online, with problems”
- “Some features need attention. Everything else keeps working”
- “Offline”
- “Your other devices can't reach it until you go online”
- “Go online”
- “Going online”
- “Your other devices can connect once it's ready”
- “Updating”
- “Bringing it up to date with this Desktop”
- “Can't go online”
- “Your other devices can't reach it. Go online to try again”
- “Can't start”
- “Sigo couldn't start on this computer. Go online to try again”
- “Desktop needs an update”
- “This computer runs Sigo 0.5.0, which needs a newer Desktop”
- “Update Desktop”
- “Needs an update”
- “This computer runs Sigo 0.1.0, which is too old for this Desktop”
- “Update this computer”
- “Removed”
- “It no longer runs in the background. Go online to set it up again”
- “Bots”
- “file is not a database”
- “sigo doctor”
- “Connected service”
- “Connector 'Linear' (linear) credential could not be decrypted and needs re-authorization.”
- “Reconnect Linear in Connected services (sigo open)”
