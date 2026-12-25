<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Startup recovery (DeskComputerOffline)

- Source: [DeskComputerOffline.dc.html](../DeskComputerOffline.dc.html)
- Source hash: `sha256:4d91a5bc3f1fb6a4`
- Page title: Desktop · This computer is not running
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | offline / startFailed / updating / updateFailed / blocked / updateDesktop | "offline" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=offline / startFailed / updateDesktop | desktop | partial | 0 |
| state=updating / updateFailed / blocked | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskComputerOffline` into `docs/design/export/DeskComputerOffline/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=offline | dark | `DeskComputerOffline/state-offline.dark.png` |
| state=offline | light | `DeskComputerOffline/state-offline.light.png` |
| state=startFailed | dark | `DeskComputerOffline/state-startFailed.dark.png` |
| state=startFailed | light | `DeskComputerOffline/state-startFailed.light.png` |
| state=updateDesktop | dark | `DeskComputerOffline/state-updateDesktop.dark.png` |
| state=updateDesktop | light | `DeskComputerOffline/state-updateDesktop.light.png` |
| state=updating | dark | `DeskComputerOffline/state-updating.dark.png` |
| state=updating | light | `DeskComputerOffline/state-updating.light.png` |
| state=updateFailed | dark | `DeskComputerOffline/state-updateFailed.dark.png` |
| state=updateFailed | light | `DeskComputerOffline/state-updateFailed.light.png` |
| state=blocked | dark | `DeskComputerOffline/state-blocked.dark.png` |
| state=blocked | light | `DeskComputerOffline/state-blocked.light.png` |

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
- “Turn it on to use your terminals here and on your phone.”
- “Turn on”
- “Sigo could not start on this computer”
- “Your files and saved conversations are not affected.”
- “Try again”
- “Copy details”
- “Updating Sigo on this computer”
- “Your terminals keep running and will be here in a moment.”
- “Sigo could not finish its update”
- “Your terminals keep running, but this app cannot show them yet.”
- “Allow Sigo to run in the background”
- “macOS has turned it off, so your terminals cannot open here.”
- “Open Login Items”
- “Update Sigo to open your terminals”
- “It takes a minute, and your agents keep running.”
- “Update Sigo”
