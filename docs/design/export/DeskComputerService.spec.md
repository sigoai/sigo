<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · This computer (DeskComputerService)

- Source: [DeskComputerService.dc.html](../DeskComputerService.dc.html)
- Source hash: `sha256:69595754746cf5e4`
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
| `login` | enum | chosen / needsApproval / turnOnFailed / turnOffFailed / legacyItemKept | "chosen" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=running / degraded / offline / starting / updating / attention / startFailed / updateDesktop / updateComputer / removed, login=chosen / needsApproval / turnOnFailed / turnOffFailed / legacyItemKept | desktop | partial | 0 |

State screenshots (run `pnpm design:render DeskComputerService` into `docs/design/export/DeskComputerService/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=running, login=chosen | dark | `DeskComputerService/state-running__login-chosen.dark.png` |
| state=running, login=chosen | light | `DeskComputerService/state-running__login-chosen.light.png` |
| state=running, login=needsApproval | dark | `DeskComputerService/state-running__login-needsApproval.dark.png` |
| state=running, login=needsApproval | light | `DeskComputerService/state-running__login-needsApproval.light.png` |
| state=running, login=turnOnFailed | dark | `DeskComputerService/state-running__login-turnOnFailed.dark.png` |
| state=running, login=turnOnFailed | light | `DeskComputerService/state-running__login-turnOnFailed.light.png` |
| state=running, login=turnOffFailed | dark | `DeskComputerService/state-running__login-turnOffFailed.dark.png` |
| state=running, login=turnOffFailed | light | `DeskComputerService/state-running__login-turnOffFailed.light.png` |
| state=running, login=legacyItemKept | dark | `DeskComputerService/state-running__login-legacyItemKept.dark.png` |
| state=running, login=legacyItemKept | light | `DeskComputerService/state-running__login-legacyItemKept.light.png` |
| state=degraded, login=chosen | dark | `DeskComputerService/state-degraded__login-chosen.dark.png` |
| state=degraded, login=chosen | light | `DeskComputerService/state-degraded__login-chosen.light.png` |
| state=degraded, login=needsApproval | dark | `DeskComputerService/state-degraded__login-needsApproval.dark.png` |
| state=degraded, login=needsApproval | light | `DeskComputerService/state-degraded__login-needsApproval.light.png` |
| state=degraded, login=turnOnFailed | dark | `DeskComputerService/state-degraded__login-turnOnFailed.dark.png` |
| state=degraded, login=turnOnFailed | light | `DeskComputerService/state-degraded__login-turnOnFailed.light.png` |
| state=degraded, login=turnOffFailed | dark | `DeskComputerService/state-degraded__login-turnOffFailed.dark.png` |
| state=degraded, login=turnOffFailed | light | `DeskComputerService/state-degraded__login-turnOffFailed.light.png` |
| state=degraded, login=legacyItemKept | dark | `DeskComputerService/state-degraded__login-legacyItemKept.dark.png` |
| state=degraded, login=legacyItemKept | light | `DeskComputerService/state-degraded__login-legacyItemKept.light.png` |
| state=offline, login=chosen | dark | `DeskComputerService/state-offline__login-chosen.dark.png` |
| state=offline, login=chosen | light | `DeskComputerService/state-offline__login-chosen.light.png` |
| state=offline, login=needsApproval | dark | `DeskComputerService/state-offline__login-needsApproval.dark.png` |
| state=offline, login=needsApproval | light | `DeskComputerService/state-offline__login-needsApproval.light.png` |
| state=offline, login=turnOnFailed | dark | `DeskComputerService/state-offline__login-turnOnFailed.dark.png` |
| state=offline, login=turnOnFailed | light | `DeskComputerService/state-offline__login-turnOnFailed.light.png` |
| state=offline, login=turnOffFailed | dark | `DeskComputerService/state-offline__login-turnOffFailed.dark.png` |
| state=offline, login=turnOffFailed | light | `DeskComputerService/state-offline__login-turnOffFailed.light.png` |
| state=offline, login=legacyItemKept | dark | `DeskComputerService/state-offline__login-legacyItemKept.dark.png` |
| state=offline, login=legacyItemKept | light | `DeskComputerService/state-offline__login-legacyItemKept.light.png` |
| state=starting, login=chosen | dark | `DeskComputerService/state-starting__login-chosen.dark.png` |
| state=starting, login=chosen | light | `DeskComputerService/state-starting__login-chosen.light.png` |
| state=starting, login=needsApproval | dark | `DeskComputerService/state-starting__login-needsApproval.dark.png` |
| state=starting, login=needsApproval | light | `DeskComputerService/state-starting__login-needsApproval.light.png` |
| state=starting, login=turnOnFailed | dark | `DeskComputerService/state-starting__login-turnOnFailed.dark.png` |
| state=starting, login=turnOnFailed | light | `DeskComputerService/state-starting__login-turnOnFailed.light.png` |
| state=starting, login=turnOffFailed | dark | `DeskComputerService/state-starting__login-turnOffFailed.dark.png` |
| state=starting, login=turnOffFailed | light | `DeskComputerService/state-starting__login-turnOffFailed.light.png` |
| state=starting, login=legacyItemKept | dark | `DeskComputerService/state-starting__login-legacyItemKept.dark.png` |
| state=starting, login=legacyItemKept | light | `DeskComputerService/state-starting__login-legacyItemKept.light.png` |
| state=updating, login=chosen | dark | `DeskComputerService/state-updating__login-chosen.dark.png` |
| state=updating, login=chosen | light | `DeskComputerService/state-updating__login-chosen.light.png` |
| state=updating, login=needsApproval | dark | `DeskComputerService/state-updating__login-needsApproval.dark.png` |
| state=updating, login=needsApproval | light | `DeskComputerService/state-updating__login-needsApproval.light.png` |
| state=updating, login=turnOnFailed | dark | `DeskComputerService/state-updating__login-turnOnFailed.dark.png` |
| state=updating, login=turnOnFailed | light | `DeskComputerService/state-updating__login-turnOnFailed.light.png` |
| state=updating, login=turnOffFailed | dark | `DeskComputerService/state-updating__login-turnOffFailed.dark.png` |
| state=updating, login=turnOffFailed | light | `DeskComputerService/state-updating__login-turnOffFailed.light.png` |
| state=updating, login=legacyItemKept | dark | `DeskComputerService/state-updating__login-legacyItemKept.dark.png` |
| state=updating, login=legacyItemKept | light | `DeskComputerService/state-updating__login-legacyItemKept.light.png` |
| state=attention, login=chosen | dark | `DeskComputerService/state-attention__login-chosen.dark.png` |
| state=attention, login=chosen | light | `DeskComputerService/state-attention__login-chosen.light.png` |
| state=attention, login=needsApproval | dark | `DeskComputerService/state-attention__login-needsApproval.dark.png` |
| state=attention, login=needsApproval | light | `DeskComputerService/state-attention__login-needsApproval.light.png` |
| state=attention, login=turnOnFailed | dark | `DeskComputerService/state-attention__login-turnOnFailed.dark.png` |
| state=attention, login=turnOnFailed | light | `DeskComputerService/state-attention__login-turnOnFailed.light.png` |
| state=attention, login=turnOffFailed | dark | `DeskComputerService/state-attention__login-turnOffFailed.dark.png` |
| state=attention, login=turnOffFailed | light | `DeskComputerService/state-attention__login-turnOffFailed.light.png` |
| state=attention, login=legacyItemKept | dark | `DeskComputerService/state-attention__login-legacyItemKept.dark.png` |
| state=attention, login=legacyItemKept | light | `DeskComputerService/state-attention__login-legacyItemKept.light.png` |
| state=startFailed, login=chosen | dark | `DeskComputerService/state-startFailed__login-chosen.dark.png` |
| state=startFailed, login=chosen | light | `DeskComputerService/state-startFailed__login-chosen.light.png` |
| state=startFailed, login=needsApproval | dark | `DeskComputerService/state-startFailed__login-needsApproval.dark.png` |
| state=startFailed, login=needsApproval | light | `DeskComputerService/state-startFailed__login-needsApproval.light.png` |
| state=startFailed, login=turnOnFailed | dark | `DeskComputerService/state-startFailed__login-turnOnFailed.dark.png` |
| state=startFailed, login=turnOnFailed | light | `DeskComputerService/state-startFailed__login-turnOnFailed.light.png` |
| state=startFailed, login=turnOffFailed | dark | `DeskComputerService/state-startFailed__login-turnOffFailed.dark.png` |
| state=startFailed, login=turnOffFailed | light | `DeskComputerService/state-startFailed__login-turnOffFailed.light.png` |
| state=startFailed, login=legacyItemKept | dark | `DeskComputerService/state-startFailed__login-legacyItemKept.dark.png` |
| state=startFailed, login=legacyItemKept | light | `DeskComputerService/state-startFailed__login-legacyItemKept.light.png` |
| state=updateDesktop, login=chosen | dark | `DeskComputerService/state-updateDesktop__login-chosen.dark.png` |
| state=updateDesktop, login=chosen | light | `DeskComputerService/state-updateDesktop__login-chosen.light.png` |
| state=updateDesktop, login=needsApproval | dark | `DeskComputerService/state-updateDesktop__login-needsApproval.dark.png` |
| state=updateDesktop, login=needsApproval | light | `DeskComputerService/state-updateDesktop__login-needsApproval.light.png` |
| state=updateDesktop, login=turnOnFailed | dark | `DeskComputerService/state-updateDesktop__login-turnOnFailed.dark.png` |
| state=updateDesktop, login=turnOnFailed | light | `DeskComputerService/state-updateDesktop__login-turnOnFailed.light.png` |
| state=updateDesktop, login=turnOffFailed | dark | `DeskComputerService/state-updateDesktop__login-turnOffFailed.dark.png` |
| state=updateDesktop, login=turnOffFailed | light | `DeskComputerService/state-updateDesktop__login-turnOffFailed.light.png` |
| state=updateDesktop, login=legacyItemKept | dark | `DeskComputerService/state-updateDesktop__login-legacyItemKept.dark.png` |
| state=updateDesktop, login=legacyItemKept | light | `DeskComputerService/state-updateDesktop__login-legacyItemKept.light.png` |
| state=updateComputer, login=chosen | dark | `DeskComputerService/state-updateComputer__login-chosen.dark.png` |
| state=updateComputer, login=chosen | light | `DeskComputerService/state-updateComputer__login-chosen.light.png` |
| state=updateComputer, login=needsApproval | dark | `DeskComputerService/state-updateComputer__login-needsApproval.dark.png` |
| state=updateComputer, login=needsApproval | light | `DeskComputerService/state-updateComputer__login-needsApproval.light.png` |
| state=updateComputer, login=turnOnFailed | dark | `DeskComputerService/state-updateComputer__login-turnOnFailed.dark.png` |
| state=updateComputer, login=turnOnFailed | light | `DeskComputerService/state-updateComputer__login-turnOnFailed.light.png` |
| state=updateComputer, login=turnOffFailed | dark | `DeskComputerService/state-updateComputer__login-turnOffFailed.dark.png` |
| state=updateComputer, login=turnOffFailed | light | `DeskComputerService/state-updateComputer__login-turnOffFailed.light.png` |
| state=updateComputer, login=legacyItemKept | dark | `DeskComputerService/state-updateComputer__login-legacyItemKept.dark.png` |
| state=updateComputer, login=legacyItemKept | light | `DeskComputerService/state-updateComputer__login-legacyItemKept.light.png` |
| state=removed, login=chosen | dark | `DeskComputerService/state-removed__login-chosen.dark.png` |
| state=removed, login=chosen | light | `DeskComputerService/state-removed__login-chosen.light.png` |
| state=removed, login=needsApproval | dark | `DeskComputerService/state-removed__login-needsApproval.dark.png` |
| state=removed, login=needsApproval | light | `DeskComputerService/state-removed__login-needsApproval.light.png` |
| state=removed, login=turnOnFailed | dark | `DeskComputerService/state-removed__login-turnOnFailed.dark.png` |
| state=removed, login=turnOnFailed | light | `DeskComputerService/state-removed__login-turnOnFailed.light.png` |
| state=removed, login=turnOffFailed | dark | `DeskComputerService/state-removed__login-turnOffFailed.dark.png` |
| state=removed, login=turnOffFailed | light | `DeskComputerService/state-removed__login-turnOffFailed.light.png` |
| state=removed, login=legacyItemKept | dark | `DeskComputerService/state-removed__login-legacyItemKept.dark.png` |
| state=removed, login=legacyItemKept | light | `DeskComputerService/state-removed__login-legacyItemKept.light.png` |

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
  - if `{{loginNote}}` “{{loginNote}}”
  - if `{{loginNote}}`
    - button type=“button” “Open Login Items”
  - button role=“switch” aria-checked=“{{loginOn}}” type=“button”

## Copy

### Template

- “This computer”
- “Copy details”
- “Two things need attention. The rest keeps working”
- “Copy”
- “Available to your other devices”
- “Start at login”
- “Open Login Items”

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
- “set-row two”
- “Allow Sigo in System Settings to use this”
- “macOS couldn't turn this on. Try again, or add Sigo in Login Items”
- “macOS couldn't turn this off. Remove Sigo in Login Items”
- “An older version of Sigo still starts at login. Remove it in Login Items”
- “Going online…”
- “Updating…”
- “Even after you quit Sigo”
