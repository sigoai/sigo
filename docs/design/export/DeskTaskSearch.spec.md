<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Task search (DeskTaskSearch)

- Source: [DeskTaskSearch.dc.html](../DeskTaskSearch.dc.html)
- Source hash: `sha256:5be1a080bd94c601`
- Page title: Desktop · Task search
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `platform` | enum | desktop / web | "desktop" |
| `state` | enum | results / noMatch | "results" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=results / noMatch, platform=desktop | desktop | not-started | 0 |
| state=results / noMatch, platform=web | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskTaskSearch` into `docs/design/export/DeskTaskSearch/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=results | dark | `DeskTaskSearch/platform-desktop__state-results.dark.png` |
| platform=desktop, state=results | light | `DeskTaskSearch/platform-desktop__state-results.light.png` |
| platform=desktop, state=noMatch | dark | `DeskTaskSearch/platform-desktop__state-noMatch.dark.png` |
| platform=desktop, state=noMatch | light | `DeskTaskSearch/platform-desktop__state-noMatch.light.png` |
| platform=web, state=results | dark | `DeskTaskSearch/platform-web__state-results.dark.png` |
| platform=web, state=results | light | `DeskTaskSearch/platform-web__state-results.light.png` |
| platform=web, state=noMatch | dark | `DeskTaskSearch/platform-web__state-noMatch.dark.png` |
| platform=web, state=noMatch | light | `DeskTaskSearch/platform-web__state-noMatch.light.png` |

## Shared components

- **DeskTaskList** (theme={{theme}}, platform={{platform}}, state=all)

## Token

`--accent`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-active`, `--status-done`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskTaskList**
- div role=“dialog” aria-label=“Command menu”
  - svg
  - label “Search Tasks, terminals, Spaces or commands”
  - input type=“text”
  - “Payments”
  - if `{{hasResults}}`
    - div role=“listbox” aria-label=“Results”
      - “Tasks”
      - each `{{tasks}}` as `r`
        - div role=“option” aria-label=“{{r.aria}}” aria-selected=“{{r.selected}}”
          - svg
          - “{{r.num}}”
          - each `{{r.title}}` as `s` “{{s.text}}”
          - if `{{r.hasSnippet}}`
            - each `{{r.snippet}}` as `s` “{{s.text}}”
          - “{{r.status}}”
      - “Commands”
      - div role=“option” aria-selected=“false”
        - svg
        - “New Task “{{query}}””
        - kbd “C”
  - if `{{noMatch}}`
    - div role=“listbox” aria-label=“Results”
      - “No Tasks match “{{query}}” in Payments.”
      - div role=“option” aria-selected=“true”
        - svg
        - “New Task “{{query}}””
        - kbd “↵”
  - “↑↓ Select”
  - “↵ Open”
  - “⌘↵ Open in right pane”
  - “esc Close”

## Copy

### Template

- “Command menu”
- “Search Tasks, terminals, Spaces or commands”
- “Payments”
- “Results”
- “Tasks”
- “Commands”
- “New Task “{{query}}””
- “C”
- “No Tasks match “{{query}}” in Payments.”
- “↵”
- “↑↓ Select”
- “↵ Open”
- “⌘↵ Open in right pane”
- “esc Close”

### Script (default data and state-switched copy)

- “safari click”
- “refund webhook retries”
- “M1 8a7 7 0 1 0 14 0a7 7 0 1 0 -14 0Z”
- “M8 8L8 4.5A3.5 3.5 0”
- “Z”
- “In review”
- “In progress”
- “Planned”
- “Accepted”
- “PAY-41”
- “Fix”
- “Safari”
- “PAY-45”
- “…the sheet opens on the second”
- “only…”
- “PAY-40”
- “checkout fixes”
- “…every”
- “-path bug on”
- “PAY-37”
- “Checkout button redesign”
- “…double”
- “guard kept for”
