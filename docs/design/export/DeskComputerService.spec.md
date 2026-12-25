<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · This computer (DeskComputerService)

- Source: [DeskComputerService.dc.html](../DeskComputerService.dc.html)
- Source hash: `sha256:3bb7c05ff5b5042f`
- Page title: This computer
- Group: Desktop / Web
- Preview size: 540 × 240
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | running / starting / offline / attention / degraded / startFailed / updating / updateFailed / blocked / updateDesktop | "running" |
| `login` | enum | chosen / needsApproval / turnOnFailed / turnOffFailed / legacyItemKept | "chosen" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=running / degraded / offline / starting / attention / startFailed / updateDesktop, login=chosen / needsApproval / turnOnFailed / turnOffFailed / legacyItemKept | desktop | partial | 0 |
| state=updating / updateFailed / blocked | desktop | not-started | 0 |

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
| state=updating | dark | `DeskComputerService/state-updating.dark.png` |
| state=updating | light | `DeskComputerService/state-updating.light.png` |
| state=updateFailed | dark | `DeskComputerService/state-updateFailed.dark.png` |
| state=updateFailed | light | `DeskComputerService/state-updateFailed.light.png` |
| state=blocked | dark | `DeskComputerService/state-blocked.dark.png` |
| state=blocked | light | `DeskComputerService/state-blocked.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-row`, `--surface-canvas`, `--surface-float`, `--surface-pane`, `--surface-popover`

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
  - if `{{loginNote}}` “{{loginNote}}”
  - if `{{loginNote}}`
    - button type=“button” “Open Login Items”
  - button role=“switch” aria-checked=“{{loginOn}}” type=“button”

## Copy

### Template

- “This computer”
- “Available to your other devices”
- “Start at login”
- “Open Login Items”

### Script (default data and state-switched copy)

- “Allow Sigo in System Settings to use this.”
- “macOS did not turn this on. Try again, or add Sigo in Login Items.”
- “macOS did not turn this off. Remove Sigo in Login Items.”
- “An older version of Sigo still starts at login. Remove it in Login Items.”
- “Your other devices cannot reach this computer”
- “The connection was lost 12 minutes ago. Your terminals here are not affected.”
- “Reconnect”
- “Sigo could not start on this computer”
- “It tried four times. Your files are not affected.”
- “Try again”
- “Copy details”
- “Sigo could not finish its update”
- “The previous version still runs your terminals.”
- “Allow Sigo to run in the background”
- “macOS has turned it off, so your terminals cannot open here.”
- “Open Login Items”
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
- “set-row two”
- “Starting…”
- “Updating…”
- “Even after you quit Sigo”
