<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Computer service tray menu (DeskComputerTray)

- Source: [DeskComputerTray.dc.html](../DeskComputerTray.dc.html)
- Source hash: `sha256:c3abe83295706ebd`
- Page title: Desktop · Computer service tray menu
- Group: Desktop / Web
- Preview size: 242 × 154
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | online / local-only / signed-out / offline / starting / attention / removed | "online" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=online / local-only / signed-out / offline / starting / attention / removed | desktop | implemented | 1 |

State screenshots (run `pnpm design:render DeskComputerTray` into `docs/design/export/DeskComputerTray/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=online | dark | `DeskComputerTray/state-online.dark.png` |
| state=online | light | `DeskComputerTray/state-online.light.png` |
| state=local-only | dark | `DeskComputerTray/state-local-only.dark.png` |
| state=local-only | light | `DeskComputerTray/state-local-only.light.png` |
| state=signed-out | dark | `DeskComputerTray/state-signed-out.dark.png` |
| state=signed-out | light | `DeskComputerTray/state-signed-out.light.png` |
| state=offline | dark | `DeskComputerTray/state-offline.dark.png` |
| state=offline | light | `DeskComputerTray/state-offline.light.png` |
| state=starting | dark | `DeskComputerTray/state-starting.dark.png` |
| state=starting | light | `DeskComputerTray/state-starting.light.png` |
| state=attention | dark | `DeskComputerTray/state-attention.dark.png` |
| state=attention | light | `DeskComputerTray/state-attention.light.png` |
| state=removed | dark | `DeskComputerTray/state-removed.dark.png` |
| state=removed | light | `DeskComputerTray/state-removed.light.png` |

## Shared components

Does not reference shared components.

## Token

`--elevation-modal`, `--fg`, `--fg-subtle`, `--font-sans`, `--line-hair`, `--radius-card`, `--surface-float`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“menu” aria-label=“Sigo”
  - div role=“menuitem” “{{label}}”
  - div role=“menuitem” “Open Sigo”
  - if `{{hasAction}}`
    - div role=“menuitem” “{{action}}”
  - div role=“separator”
  - div role=“menuitem” “Quit Sigo”

## Copy

### Template

- “Sigo”
- “Open Sigo”
- “Quit Sigo”

### Script (default data and state-switched copy)

- “Online”
- “Go offline”
- “Local only”
- “Signed out”
- “Offline”
- “Go online”
- “Starting computer service”
- “Computer service needs attention”
- “Computer service removed”
