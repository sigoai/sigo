<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · This computer (DeskComputerService)

- Source: [DeskComputerService.dc.html](../DeskComputerService.dc.html)
- Source hash: `sha256:81fe361e027bec87`
- Page title: This computer
- Group: Desktop / Web
- Preview size: 540 × 320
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
| state=running / degraded / offline / starting / updating / attention / startFailed / updateDesktop / updateComputer / removed | desktop | partial | 0 |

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

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“This computer”
  - if `{{problem}}`
    - div role=“status”
      - “{{problem}}”
      - if `{{why}}` “{{why}}”
      - if `{{hasCopy}}`
        - button type=“button” “Copy details”
      - button type=“button” “{{action}}”
  - if `{{isDegraded}}`
    - div role=“status”
      - p “Two things need attention. The rest keeps working”
      - each `{{modules}}` as `m`
        - “{{m.name}}”
        - “{{m.message}}”
        - “{{m.code}}”
        - if `{{m.command}}`
          - button type=“button”
            - “Copy”
            - “{{m.command}}”
        - if `{{m.link}}`
          - button type=“button” “{{m.link}}”
  - label “Available to your other devices”
  - “{{reachSub}}”
  - button role=“switch” aria-checked=“{{reachOn}}” type=“button”
  - label “Start at login”
  - button role=“switch” aria-checked=“{{loginOn}}” type=“button”

## Copy

### Template

- “This computer”
- “Copy details”
- “Two things need attention. The rest keeps working”
- “Copy”
- “Available to your other devices”
- “Start at login”

### Script (default data and state-switched copy)

- “Your other devices can't reach this computer”
- “Go online”
- “Sigo couldn't start on this computer”
- “Another process is using the database. Failed 4 times, last at 2:02 PM”
- “Try again”
- “Update Sigo to reach this computer”
- “It runs 0.5.0, newer than this app”
- “Update”
- “This computer needs an update”
- “It runs 0.1.0, too old for this app”
- “Bots”
- “file is not a database”
- “sigo doctor”
- “Linear”
- “Sign in again to keep using it”
- “Reconnect”
- “Going online…”
- “Updating…”
- “Even after you quit Sigo”
