<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Startup recovery (DeskComputerOffline)

- Source: [DeskComputerOffline.dc.html](../DeskComputerOffline.dc.html)
- Source hash: `sha256:b1c05304cf6fb737`
- Page title: Desktop · This computer is not running
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | offline / startFailed / updateDesktop | "offline" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=offline / startFailed / updateDesktop | desktop | partial | 0 |

State screenshots (run `pnpm design:render DeskComputerOffline` into `docs/design/export/DeskComputerOffline/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=offline | dark | `DeskComputerOffline/state-offline.dark.png` |
| state=offline | light | `DeskComputerOffline/state-offline.light.png` |
| state=startFailed | dark | `DeskComputerOffline/state-startFailed.dark.png` |
| state=startFailed | light | `DeskComputerOffline/state-startFailed.light.png` |
| state=updateDesktop | dark | `DeskComputerOffline/state-updateDesktop.dark.png` |
| state=updateDesktop | light | `DeskComputerOffline/state-updateDesktop.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=none, panes={{panes}}, work-empty={{workEmpty}})

## Token

`--fg`, `--font-sans`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Sigo is turned off on this computer”
- “Turn it on to open your terminals here and to reach them from your phone.”
- “Turn on”
- “Sigo could not start on this computer”
- “It tried four times. Your files are not affected, and saved conversations can go on.”
- “Try again”
- “Copy details”
- “Update Sigo to open your terminals”
- “The app is older than what runs your terminals. The update takes a minute, and your agents keep running.”
- “Update Sigo”
