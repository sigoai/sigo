<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Startup recovery (DeskComputerOffline)

- Source: [DeskComputerOffline.dc.html](../DeskComputerOffline.dc.html)
- Source hash: `sha256:ce98949ecf7be551`
- Page title: Desktop · Startup recovery
- Group: Desktop / Web
- Preview size: 1280 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | offline / attention / startFailed / updateDesktop / updateComputer | "offline" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=offline / attention / startFailed / updateDesktop / updateComputer | desktop | partial | 0 |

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

Does not reference shared components.

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“region” aria-label=“Sigo main window”
  - header
    - button type=“button” “Settings”
  - main
    - h1 “{{title}}”
    - p “{{why}}”
    - button type=“button” “{{action}}”
    - if `{{hasCopy}}`
      - button type=“button” “Copy details”

## Copy

### Template

- “Sigo main window”
- “Settings”
- “Copy details”

### Script (default data and state-switched copy)

- “This computer is offline”
- “Your terminals are here once it is back”
- “Go online”
- “Sigo can't reach this computer”
- “Try again”
- “Sigo couldn't start on this computer”
- “Another process is using the database. Failed 4 times, last at 2:02 PM”
- “Update Sigo to continue”
- “This computer runs 0.5.0, newer than this app”
- “Update”
- “This computer needs an update”
- “It runs 0.1.0, too old for this app”
