<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Can't reach core (DeskStateCoreLost)

- Source: [DeskStateCoreLost.dc.html](../DeskStateCoreLost.dc.html)
- Source hash: `sha256:95412a587da8c1fd`
- Page title: Sigo workbench connection
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `phase` | enum | reconnecting / warning | "reconnecting" |
| `log` | enum | closed / entries / loading / empty / failed | "closed" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| phase=reconnecting | desktop | partial | 1 |
| phase=warning, log=closed / entries / loading / empty / failed | desktop | partial | 1 |

State screenshots (run `pnpm design:render DeskStateCoreLost` into `docs/design/export/DeskStateCoreLost/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| phase=reconnecting | dark | `DeskStateCoreLost/phase-reconnecting.dark.png` |
| phase=reconnecting | light | `DeskStateCoreLost/phase-reconnecting.light.png` |
| phase=warning, log=closed | dark | `DeskStateCoreLost/phase-warning__log-closed.dark.png` |
| phase=warning, log=closed | light | `DeskStateCoreLost/phase-warning__log-closed.light.png` |
| phase=warning, log=entries | dark | `DeskStateCoreLost/phase-warning__log-entries.dark.png` |
| phase=warning, log=entries | light | `DeskStateCoreLost/phase-warning__log-entries.light.png` |
| phase=warning, log=loading | dark | `DeskStateCoreLost/phase-warning__log-loading.dark.png` |
| phase=warning, log=loading | light | `DeskStateCoreLost/phase-warning__log-loading.light.png` |
| phase=warning, log=empty | dark | `DeskStateCoreLost/phase-warning__log-empty.dark.png` |
| phase=warning, log=empty | light | `DeskStateCoreLost/phase-warning__log-empty.light.png` |
| phase=warning, log=failed | dark | `DeskStateCoreLost/phase-warning__log-failed.dark.png` |
| phase=warning, log=failed | light | `DeskStateCoreLost/phase-warning__log-failed.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, dim-main={{dimPanes}}, work-notice={{notice}})

## Token

`--elevation-modal`, `--fg`, `--fg-muted`, `--fill-regular`, `--fill-scrim`, `--font-mono`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-panel`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{logOpen}}`
  - section role=“dialog” aria-modal=“true”
    - h2 “Connection log”
    - p “What the connections of this computer reported, newest first.”
    - button aria-label=“Close” type=“button”
      - svg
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

## Copy

### Template

- “Connection log”
- “What the connections of this computer reported, newest first.”
- “Close”
- “Reading connection log”
- “Could not read connection log.”
- “Try again”
- “No entries yet.”
- “Connection entries”

### Script (default data and state-switched copy)

- “Reconnecting to your terminals…”
- “Your terminals do not answer”
- “Your agents may still be running. What you see is from a minute ago.”
- “Reconnect”
- “View connection log”
- “Local core · Connect · Connection failed · Failed · 2 ms”
- “Local core · Connect · Connection failed · Failed · 3 ms”
- “Terminal Host · Close · Terminal Host disconnected · Reconnecting · Retry #1”
- “Local core · Heartbeat · Timed out · Failed · 5000 ms”
- “Computer connection · Connect · Recovered”
- “Local core · RPC · OK”
