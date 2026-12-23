<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Can't reach core (DeskStateCoreLost)

- Source: [DeskStateCoreLost.dc.html](../DeskStateCoreLost.dc.html)
- Source hash: `sha256:0be5a9a3c7b59a47`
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
| `log` | enum | closed / entries / loading / empty / failed | "closed" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, phase=connected / grace / reconnecting | desktop | partial | 0 |
| platform=desktop, phase=warning, log=closed / entries / loading / empty / failed | desktop | partial | 3 |
| platform=web | web | not-started | 1 |

State screenshots (run `pnpm design:render DeskStateCoreLost` into `docs/design/export/DeskStateCoreLost/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, phase=connected | dark | `DeskStateCoreLost/platform-desktop__phase-connected.dark.png` |
| platform=desktop, phase=connected | light | `DeskStateCoreLost/platform-desktop__phase-connected.light.png` |
| platform=desktop, phase=grace | dark | `DeskStateCoreLost/platform-desktop__phase-grace.dark.png` |
| platform=desktop, phase=grace | light | `DeskStateCoreLost/platform-desktop__phase-grace.light.png` |
| platform=desktop, phase=reconnecting | dark | `DeskStateCoreLost/platform-desktop__phase-reconnecting.dark.png` |
| platform=desktop, phase=reconnecting | light | `DeskStateCoreLost/platform-desktop__phase-reconnecting.light.png` |
| platform=desktop, phase=warning, log=closed | dark | `DeskStateCoreLost/platform-desktop__phase-warning__log-closed.dark.png` |
| platform=desktop, phase=warning, log=closed | light | `DeskStateCoreLost/platform-desktop__phase-warning__log-closed.light.png` |
| platform=desktop, phase=warning, log=entries | dark | `DeskStateCoreLost/platform-desktop__phase-warning__log-entries.dark.png` |
| platform=desktop, phase=warning, log=entries | light | `DeskStateCoreLost/platform-desktop__phase-warning__log-entries.light.png` |
| platform=desktop, phase=warning, log=loading | dark | `DeskStateCoreLost/platform-desktop__phase-warning__log-loading.dark.png` |
| platform=desktop, phase=warning, log=loading | light | `DeskStateCoreLost/platform-desktop__phase-warning__log-loading.light.png` |
| platform=desktop, phase=warning, log=empty | dark | `DeskStateCoreLost/platform-desktop__phase-warning__log-empty.dark.png` |
| platform=desktop, phase=warning, log=empty | light | `DeskStateCoreLost/platform-desktop__phase-warning__log-empty.light.png` |
| platform=desktop, phase=warning, log=failed | dark | `DeskStateCoreLost/platform-desktop__phase-warning__log-failed.dark.png` |
| platform=desktop, phase=warning, log=failed | light | `DeskStateCoreLost/platform-desktop__phase-warning__log-failed.light.png` |
| platform=web | dark | `DeskStateCoreLost/platform-web.dark.png` |
| platform=web | light | `DeskStateCoreLost/platform-web.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, dim-main={{dimPanes}}, work-notice={{notice}})

## Token

`--elevation-modal`, `--fg`, `--fg-muted`, `--fill-regular`, `--fill-scrim`, `--font-mono`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-inner`, `--radius-panel`, `--surface-card`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{logOpen}}`
  - section role=“dialog” aria-modal=“true”
    - h2 “Connection log”
    - p “Connection diagnostics for the local core, computer connection, and Terminal Host (newest first).”
    - if `{{logLoading}}`
      - div role=“status” aria-label=“Reading connection log”
        - each `{{logBars}}` as `b`
    - if `{{logFailed}}`
      - div role=“alert”
        - “Could not read connection log.”
        - button type=“button” “Try again”
    - if `{{logEmpty}}`
      - p “No entries yet.”
    - if `{{hasLogEntries}}`
      - ol aria-label=“Connection entries”
        - each `{{logEntries}}` as `e`
          - li
            - “{{e.time}}”
            - “{{e.text}}”
    - button type=“button” “Close”

## Copy

### Template

- “Connection log”
- “Connection diagnostics for the local core, computer connection, and Terminal Host (newest first).”
- “Reading connection log”
- “Could not read connection log.”
- “Try again”
- “No entries yet.”
- “Connection entries”
- “Close”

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
- “Local core · Connect · Connection failed · Failed · 2 ms”
- “Local core · Connect · Connection failed · Failed · 3 ms”
- “Terminal Host · Close · Terminal Host disconnected · Reconnecting · Retry #1”
- “Local core · Heartbeat · Timed out · Failed · 5000 ms”
- “Computer connection · Connect · Recovered”
- “Local core · RPC · OK”
