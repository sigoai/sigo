<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Terminal search (TerminalSearch)

- Source: [TerminalSearch.dc.html](../TerminalSearch.dc.html)
- Source hash: `sha256:e282e36ccf709eb5`
- Page title: Desktop · Search in a terminal
- Group: Desktop / Web
- Preview size: 720 × 360
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | empty / matches / caseSensitive / noMatch / largeResults / loading / error | "matches" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=matches / noMatch / caseSensitive | web | partial | 0 |
| state=empty / loading / error / largeResults | web | partial | 0 |
| state=matches | desktop | partial | 0 |
| state=empty / loading / caseSensitive / noMatch / error | desktop | partial | 0 |
| state=largeResults | desktop | partial | 0 |

State screenshots (run `pnpm design:render TerminalSearch` into `docs/design/export/TerminalSearch/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=matches | dark | `TerminalSearch/state-matches.dark.png` |
| state=matches | light | `TerminalSearch/state-matches.light.png` |
| state=noMatch | dark | `TerminalSearch/state-noMatch.dark.png` |
| state=noMatch | light | `TerminalSearch/state-noMatch.light.png` |
| state=caseSensitive | dark | `TerminalSearch/state-caseSensitive.dark.png` |
| state=caseSensitive | light | `TerminalSearch/state-caseSensitive.light.png` |
| state=empty | dark | `TerminalSearch/state-empty.dark.png` |
| state=empty | light | `TerminalSearch/state-empty.light.png` |
| state=loading | dark | `TerminalSearch/state-loading.dark.png` |
| state=loading | light | `TerminalSearch/state-loading.light.png` |
| state=error | dark | `TerminalSearch/state-error.dark.png` |
| state=error | light | `TerminalSearch/state-error.light.png` |
| state=largeResults | dark | `TerminalSearch/state-largeResults.dark.png` |
| state=largeResults | light | `TerminalSearch/state-largeResults.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-popover`, `--fg-subtle`, `--fg-terminal`, `--fill-hover`, `--fill-regular`, `--fill-selected`, `--font-mono`, `--font-sans`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-row`, `--surface-popover`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Terminal”
  - pre role=“region” aria-label=“Terminal screen”
    - each `{{lines}}` as `l`
      - each `{{l}}` as `s` “{{s.text}}”
  - div role=“search”
    - input aria-label=“Search this terminal” placeholder=“Search this terminal”
    - span role=“status” “{{status}}”
    - if `{{retry}}`
      - button type=“button” “Try again”
    - if `{{canMove}}`
      - button aria-label=“Match case” aria-pressed=“{{matchCase}}” type=“button” title=“Match case” “Aa”
      - button aria-label=“Previous” type=“button” title=“Previous ⇧⏎”
        - svg
      - button aria-label=“Next” type=“button” title=“Next ⏎”
        - svg
    - button aria-label=“Close” type=“button” title=“Close Esc”
      - svg

## Copy

### Template

- “Terminal”
- “Terminal screen”
- “Search this terminal”
- “Try again”
- “Match case”
- “Aa”
- “Previous”
- “Previous ⇧⏎”
- “Next”
- “Next ⏎”
- “Close”
- “Close Esc”

### Script (default data and state-switched copy)

- “➜ sigo git:(feat/sigo-13) pnpm dev:web”
- “VITE v7.1.3 ready in 412 ms”
- “➜ Local: http://127.0.0.1:5173/”
- “No results”
- “Searching…”
- “The search stopped”
