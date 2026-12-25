<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Computer service tray menu (DeskComputerTray)

- Source: [DeskComputerTray.dc.html](../DeskComputerTray.dc.html)
- Source hash: `sha256:aca2221f528f91e9`
- Page title: Desktop · Menu bar
- Group: Desktop / Web
- Preview size: 308 × 380
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | needsYou / calm / offline / starting / updating / attention / signed-out | "needsYou" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=signed-out / offline / starting / attention | desktop | implemented | 1 |
| state=updating | desktop | not-started | 0 |
| state=needsYou / calm | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskComputerTray` into `docs/design/export/DeskComputerTray/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=signed-out | dark | `DeskComputerTray/state-signed-out.dark.png` |
| state=signed-out | light | `DeskComputerTray/state-signed-out.light.png` |
| state=offline | dark | `DeskComputerTray/state-offline.dark.png` |
| state=offline | light | `DeskComputerTray/state-offline.light.png` |
| state=starting | dark | `DeskComputerTray/state-starting.dark.png` |
| state=starting | light | `DeskComputerTray/state-starting.light.png` |
| state=attention | dark | `DeskComputerTray/state-attention.dark.png` |
| state=attention | light | `DeskComputerTray/state-attention.light.png` |
| state=updating | dark | `DeskComputerTray/state-updating.dark.png` |
| state=updating | light | `DeskComputerTray/state-updating.light.png` |
| state=needsYou | dark | `DeskComputerTray/state-needsYou.dark.png` |
| state=needsYou | light | `DeskComputerTray/state-needsYou.light.png` |
| state=calm | dark | `DeskComputerTray/state-calm.dark.png` |
| state=calm | light | `DeskComputerTray/state-calm.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.who}}, size=14)

## Token

`--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-subtle`, `--fill-strong`, `--font-sans`, `--line-overlay`, `--line-overlay-divider`, `--radius-card`, `--radius-inner`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- svg role=“img” aria-label=“Sigo”
- “{{count}}”
- div role=“menu” aria-label=“Sigo”
  - each `{{rows}}` as `r`
    - if `{{r.sep}}`
      - div role=“separator”
    - if `{{r.text}}`
      - button role=“menuitem” type=“button”
        - if `{{r.who}}`
          - component **MarkIcon**
        - “{{r.text}}”
        - “{{r.note}}”

## Copy

### Template

- “Sigo”

### Script (default data and state-switched copy)

- “SIGO-13 wrap-up”
- “Iris”
- “Computer slowdown check”
- “Needs you”
- “Nothing needs you”
- “Sigo is turned off on this computer”
- “Turn on”
- “Starting…”
- “Updating…”
- “Your phone cannot reach it”
- “Reconnect”
- “Sign in to reach it from your phone”
- “Sign in…”
- “Open Sigo”
- “New agent”
- “Turn off on this computer”
- “Quit Sigo”
- “Stays online”
