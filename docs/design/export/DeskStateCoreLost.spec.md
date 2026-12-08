<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Can't reach core (DeskStateCoreLost)

- Source: [DeskStateCoreLost.dc.html](../DeskStateCoreLost.dc.html)
- Source hash: `sha256:229daf0cc990af78`
- Page title: Sigo · Can’t reach the local core
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| — | desktop | implemented | 5 |

State screenshots (run `pnpm design:render DeskStateCoreLost` into `docs/design/export/DeskStateCoreLost/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `DeskStateCoreLost/default.dark.png` |
| default | light | `DeskStateCoreLost/default.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, dim-main={{ true }}, work-notice={{notice}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Can’t reach local core”
- “~/.local/state/herdr/core.sock is not responding”
- “Retried 3 times, next in 8 s”
- “Below is the view from before the disconnect; input is disabled.”
- “Reconnect now”
- “Use another socket”
- “Terminals run inside the core. If the core process itself has stopped, first check in a terminal with”
- “hc ls”
- “whether the terminal is still running.”
- “View connection log”
