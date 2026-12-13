<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Can't reach core (DeskStateCoreLost)

- Source: [DeskStateCoreLost.dc.html](../DeskStateCoreLost.dc.html)
- Source hash: `sha256:c36eb2560bf911a4`
- Page title: Sigo workbench connection
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `phase` | enum | connected / grace / reconnecting / warning | "reconnecting" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, phase=connected / grace / reconnecting / warning | desktop | implemented | 1 |
| platform=web, phase=connected / grace / reconnecting / warning | web | implemented | 1 |

State screenshots (run `pnpm design:render DeskStateCoreLost` into `docs/design/export/DeskStateCoreLost/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, phase=connected | dark | `DeskStateCoreLost/platform-desktop__phase-connected.dark.png` |
| platform=desktop, phase=connected | light | `DeskStateCoreLost/platform-desktop__phase-connected.light.png` |
| platform=desktop, phase=grace | dark | `DeskStateCoreLost/platform-desktop__phase-grace.dark.png` |
| platform=desktop, phase=grace | light | `DeskStateCoreLost/platform-desktop__phase-grace.light.png` |
| platform=desktop, phase=reconnecting | dark | `DeskStateCoreLost/platform-desktop__phase-reconnecting.dark.png` |
| platform=desktop, phase=reconnecting | light | `DeskStateCoreLost/platform-desktop__phase-reconnecting.light.png` |
| platform=desktop, phase=warning | dark | `DeskStateCoreLost/platform-desktop__phase-warning.dark.png` |
| platform=desktop, phase=warning | light | `DeskStateCoreLost/platform-desktop__phase-warning.light.png` |
| platform=web, phase=connected | dark | `DeskStateCoreLost/platform-web__phase-connected.dark.png` |
| platform=web, phase=connected | light | `DeskStateCoreLost/platform-web__phase-connected.light.png` |
| platform=web, phase=grace | dark | `DeskStateCoreLost/platform-web__phase-grace.dark.png` |
| platform=web, phase=grace | light | `DeskStateCoreLost/platform-web__phase-grace.light.png` |
| platform=web, phase=reconnecting | dark | `DeskStateCoreLost/platform-web__phase-reconnecting.dark.png` |
| platform=web, phase=reconnecting | light | `DeskStateCoreLost/platform-web__phase-reconnecting.light.png` |
| platform=web, phase=warning | dark | `DeskStateCoreLost/platform-web__phase-warning.dark.png` |
| platform=web, phase=warning | light | `DeskStateCoreLost/platform-web__phase-warning.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, dim-main={{dimPanes}}, work-notice={{notice}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Reconnecting…”
- “Can't reach local core”
- “~/.local/state/herdr/core.sock is not responding”
- “Retried 3 times, next in 8 s”
- “Below is the view from before the disconnect; input is disabled.”
- “Retry”
- “Use another socket”
- “Terminals run inside the core. If the core process itself has stopped, first check in a terminal with”
- “hc ls”
- “whether the terminal is still running.”
- “View connection log”
- “Could not reconnect”
- “Sigo will keep trying to reach this computer.”
