<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Terminal search (TerminalSearch)

- Source: [TerminalSearch.dc.html](../TerminalSearch.dc.html)
- Source hash: `sha256:9931c9832f2c91f8`
- Page title: Web · Terminal search
- Group: Desktop / Web
- Preview size: 720 × 360
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | empty / loading / matches / caseSensitive / noMatch / error / unavailable / truncated / largeResults / pageLoading / pageError / waitingForScreen / refreshed / refreshError / returned | "matches" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=empty / loading / matches / caseSensitive / noMatch / error / unavailable / truncated / returned | web | partial | 0 |
| state=matches | desktop | partial | 0 |
| state=empty / loading / caseSensitive / noMatch / error / unavailable / truncated / returned | desktop | partial | 0 |
| state=largeResults / pageLoading / pageError | web | partial | 0 |
| state=waitingForScreen / refreshed | web | partial | 0 |
| state=refreshError | web | partial | 0 |
| state=largeResults | desktop | partial | 0 |
| state=pageLoading / pageError / waitingForScreen / refreshed / refreshError | desktop | partial | 0 |

State screenshots (run `pnpm design:render TerminalSearch` into `docs/design/export/TerminalSearch/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=empty | dark | `TerminalSearch/state-empty.dark.png` |
| state=empty | light | `TerminalSearch/state-empty.light.png` |
| state=loading | dark | `TerminalSearch/state-loading.dark.png` |
| state=loading | light | `TerminalSearch/state-loading.light.png` |
| state=matches | dark | `TerminalSearch/state-matches.dark.png` |
| state=matches | light | `TerminalSearch/state-matches.light.png` |
| state=caseSensitive | dark | `TerminalSearch/state-caseSensitive.dark.png` |
| state=caseSensitive | light | `TerminalSearch/state-caseSensitive.light.png` |
| state=noMatch | dark | `TerminalSearch/state-noMatch.dark.png` |
| state=noMatch | light | `TerminalSearch/state-noMatch.light.png` |
| state=error | dark | `TerminalSearch/state-error.dark.png` |
| state=error | light | `TerminalSearch/state-error.light.png` |
| state=unavailable | dark | `TerminalSearch/state-unavailable.dark.png` |
| state=unavailable | light | `TerminalSearch/state-unavailable.light.png` |
| state=truncated | dark | `TerminalSearch/state-truncated.dark.png` |
| state=truncated | light | `TerminalSearch/state-truncated.light.png` |
| state=returned | dark | `TerminalSearch/state-returned.dark.png` |
| state=returned | light | `TerminalSearch/state-returned.light.png` |
| state=largeResults | dark | `TerminalSearch/state-largeResults.dark.png` |
| state=largeResults | light | `TerminalSearch/state-largeResults.light.png` |
| state=pageLoading | dark | `TerminalSearch/state-pageLoading.dark.png` |
| state=pageLoading | light | `TerminalSearch/state-pageLoading.light.png` |
| state=pageError | dark | `TerminalSearch/state-pageError.dark.png` |
| state=pageError | light | `TerminalSearch/state-pageError.light.png` |
| state=waitingForScreen | dark | `TerminalSearch/state-waitingForScreen.dark.png` |
| state=waitingForScreen | light | `TerminalSearch/state-waitingForScreen.light.png` |
| state=refreshed | dark | `TerminalSearch/state-refreshed.dark.png` |
| state=refreshed | light | `TerminalSearch/state-refreshed.light.png` |
| state=refreshError | dark | `TerminalSearch/state-refreshError.dark.png` |
| state=refreshError | light | `TerminalSearch/state-refreshError.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--fg`, `--fg-muted`, `--fg-on-accent-dim`, `--fg-subtle`, `--fg-terminal`, `--fill-regular`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Terminal viewport”
  - if `{{open}}`
    - section role=“search” aria-label=“Search current terminal”
      - input aria-label=“Find terminal content” type=“search” placeholder=“Find terminal content”
      - button aria-pressed=“{{caseSensitive}}” type=“button” “Match case”
      - button type=“button” “Previous match”
      - button type=“button” “Next match”
      - button type=“button” “Close search”
      - p role=“status” “{{status}}”
      - if `{{retry}}`
        - button type=“button” “{{retryLabel}}”
  - div role=“region” aria-label=“Terminal screen”
    - if `{{highlighted}}`
      - if `{{showAllCases}}`
        - p
          - mark “error”
          - “loading settings”
      - if `{{caseSensitive}}`
        - p “error loading settings”
      - p
        - mark aria-current=“true” “ERROR”
        - “unable to open cache”
    - if `{{plain}}`
      - p “error loading settings”
      - p “ERROR unable to open cache”
    - p “$”

## Copy

### Template

- “Terminal viewport”
- “Search current terminal”
- “Find terminal content”
- “Match case”
- “Previous match”
- “Next match”
- “Close search”
- “Terminal screen”
- “error”
- “loading settings”
- “error loading settings”
- “ERROR”
- “unable to open cache”
- “ERROR unable to open cache”
- “$”

### Script (default data and state-switched copy)

- “Search the current terminal’s screen and loaded history”
- “Searching…”
- “Item 1 of 2”
- “Item 1 of 1”
- “No matches”
- “Search failed. Try again.”
- “Search is not supported in the current terminal.”
- “Item 1, can step through 1000 of 1004 items; results truncated.”
- “Item 1 of 1004; 1000 items loaded on the current page.”
- “Loading item 1001… current item 1000 of 1004.”
- “Failed to load item 1001. Current item 1000 of 1004.”
- “Waiting for the terminal screen to update…”
- “Terminal output changed; restarted from item 1. Item 1 of 2”
- “The terminal screen is still changing. Try the search again.”
- “ERROR”
- “Retry loading matches”
- “Retry search”
