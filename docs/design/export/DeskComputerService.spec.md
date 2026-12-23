<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · This computer (DeskComputerService)

- Source: [DeskComputerService.dc.html](../DeskComputerService.dc.html)
- Source hash: `sha256:e168330173bc8695`
- Page title: This computer
- Group: Desktop / Web
- Preview size: 540 × 240
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | running / starting / offline / attention / degraded / startFailed / updateDesktop | "running" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=running / degraded / offline / starting / attention / startFailed / updateDesktop | desktop | partial | 0 |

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
| state=attention | dark | `DeskComputerService/state-attention.dark.png` |
| state=attention | light | `DeskComputerService/state-attention.light.png` |
| state=startFailed | dark | `DeskComputerService/state-startFailed.dark.png` |
| state=startFailed | light | `DeskComputerService/state-startFailed.light.png` |
| state=updateDesktop | dark | `DeskComputerService/state-updateDesktop.dark.png` |
| state=updateDesktop | light | `DeskComputerService/state-updateDesktop.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“This computer”
  - if `{{problem}}`
    - div role=“status”
      - “{{problem}}”
      - “{{why}}”
      - if `{{second}}`
        - button type=“button” “{{second}}”
      - button type=“button” “{{action}}”
  - if `{{parts}}`
    - div role=“status”
      - each `{{parts}}` as `m`
        - “{{m.name}}”
        - “{{m.text}}”
        - button type=“button” “{{m.action}}”
  - label “Available to your other devices”
  - “{{reachSub}}”
  - button role=“switch” aria-checked=“{{reachOn}}” type=“button”
  - label “Start at login”
  - button role=“switch” aria-checked=“true” type=“button”

## Copy

### Template

- “This computer”
- “Available to your other devices”
- “Start at login”

### Script (default data and state-switched copy)

- “Your other devices cannot reach this computer”
- “The connection was lost 12 minutes ago. Your terminals here are not affected.”
- “Reconnect”
- “Sigo could not start on this computer”
- “It tried four times. Your files are not affected.”
- “Try again”
- “Copy details”
- “Update Sigo to open your terminals”
- “The app is older than what runs your terminals. Your agents keep running.”
- “Update Sigo”
- “Bots cannot open their saved work”
- “Sigo can repair it. Your agents are not affected.”
- “Repair”
- “set-btn main”
- “Linear asks you to sign in again”
- “Until then Bots cannot read your issues.”
- “Sign in”
- “set-btn soft”
- “Starting…”
- “Even after you quit Sigo”
