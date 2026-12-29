<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Search (IOSSearch)

- Source: [IOSSearch.dc.html](../IOSSearch.dc.html)
- Source hash: `sha256:eb63269e7e64979a`
- Page title: Phone · Search
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | results / recent / noMatch / offline | "results" |
| `w` | data | — | — |
| `h` | data | — | — |
| `top` | data | — | — |
| `keyboard` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=android, state=recent / results / noMatch | android | not-started | 0 |
| platform=ios, state=recent / results / noMatch / offline | ios | not-started | 0 |
| — | ipad | not-started | 0 |
| platform=android, state=offline | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSSearch` into `docs/design/export/IOSSearch/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=android, state=recent | dark | `IOSSearch/platform-android__state-recent.dark.png` |
| platform=android, state=recent | light | `IOSSearch/platform-android__state-recent.light.png` |
| platform=android, state=results | dark | `IOSSearch/platform-android__state-results.dark.png` |
| platform=android, state=results | light | `IOSSearch/platform-android__state-results.light.png` |
| platform=android, state=noMatch | dark | `IOSSearch/platform-android__state-noMatch.dark.png` |
| platform=android, state=noMatch | light | `IOSSearch/platform-android__state-noMatch.light.png` |
| platform=ios, state=recent | dark | `IOSSearch/platform-ios__state-recent.dark.png` |
| platform=ios, state=recent | light | `IOSSearch/platform-ios__state-recent.light.png` |
| platform=ios, state=results | dark | `IOSSearch/platform-ios__state-results.dark.png` |
| platform=ios, state=results | light | `IOSSearch/platform-ios__state-results.light.png` |
| platform=ios, state=noMatch | dark | `IOSSearch/platform-ios__state-noMatch.dark.png` |
| platform=ios, state=noMatch | light | `IOSSearch/platform-ios__state-noMatch.light.png` |
| platform=ios, state=offline | dark | `IOSSearch/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSSearch/platform-ios__state-offline.light.png` |
| default | dark | `IOSSearch/default.dark.png` |
| default | light | `IOSSearch/default.light.png` |
| platform=android, state=offline | dark | `IOSSearch/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSSearch/platform-android__state-offline.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, letter=, quiet={{r.off}}, size=24)
- **SpaceMark** (theme={{theme}}, platform={{platform}}, space={{r.space}}, size=22)
- **StateMark** (theme={{theme}}, platform={{platform}}, size=16, state=working)

## Token

`--accent`, `--accent-dim`, `--elevation-floating`, `--fg`, `--fg-muted`, `--fg-on-accent-dim`, `--fg-on-primary`, `--fill-key-active`, `--fill-primary`, `--fill-strong`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--surface-grouped`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Search results”
  - if `{{heading}}`
    - h1 “{{heading}}”
  - if `{{rows}}`
    - div role=“listbox” aria-label=“{{listLabel}}”
      - each `{{rows}}` as `r`
        - button role=“option” aria-label=“{{r.label}}” aria-selected=“false” type=“button”
          - if `{{r.who}}`
            - component **MarkIcon**
          - if `{{r.space}}`
            - component **SpaceMark**
          - if `{{r.icon}}`
            - svg
          - each `{{r.parts}}` as `p` “{{p.text}}”
          - “{{r.where}}”
          - if `{{r.needs}}`
          - if `{{r.runs}}`
            - component **StateMark**
  - if `{{foot}}`
    - p role=“status” “{{foot}}”
- if `{{none}}`
  - h1 “Nothing found”
  - p “Nothing has “{{query}}” in its name.”
  - button type=“button” “Start an agent with this”
- if `{{android}}`
  - div role=“search”
    - button aria-label=“Close search” type=“button”
      - svg
    - “{{query}}”
    - “{{placeholder}}”
    - if `{{query}}`
      - button aria-label=“Clear” type=“button”
        - svg
- if `{{ios}}`
  - div role=“search”
    - svg
    - “{{query}}”
    - “{{placeholder}}”
    - if `{{query}}`
      - button aria-label=“Clear” type=“button”
        - svg
    - button aria-label=“Close search” type=“button”
      - svg
- if `{{typed}}`
  - each `{{kb.rows}}` as `r`
    - each `{{r.keys}}` as `k` “{{k.label}}”

## Copy

### Template

- “Search results”
- “Nothing found”
- “Nothing has “{{query}}” in its name.”
- “Start an agent with this”
- “Close search”
- “Clear”

### Script (default data and state-switched copy)

- “M12.220 2h-.440a2 2 0 0 0-2 2v.180a2 2 0 0 1-1 1.730l-.430.250a2 2 0 0 1-2 0l-.150-.080a2 2 0 0 0-2.730.730l-.220.380a2 2 0 0 0 .730 2.730l.150.100a2 2 0 0 1 1 1.720v.510a2 2 0 0 1-1 1.740l-.150.090a2 2 0 0 0-.730 2.730l.220.380a2 2 0 0 0 2.730.730l.150-.080a2 2 0 0 1 2 0l.430.250a2 2 0 0 1 1 1.730V20a2 2 0 0 0 2 2h.440a2 2 0 0 0 2-2v-.180a2 2 0 0 1 1-1.730l.430-.250a2 2 0 0 1 2 0l.150.080a2 2 0 0 0 2.730-.730l.220-.390a2 2 0 0 0-.730-2.730l-.150-.080a2 2 0 0 1-1-1.740v-.500a2 2 0 0 1 1-1.740l.150-.090a2 2 0 0 0 .730-2.730l-.220-.380a2 2 0 0 0-2.730-.730l-.150.080a2 2 0 0 1-2 0l-.430-.250a2 2 0 0 1-1-1.730V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6z”
- “Space”
- “needs you”
- “fix login redirect”
- “Audit terminal shortcuts”
- “MacBook Pro”
- “Iris”
- “Bot”
- “Review MR 769”
- “SIGO-13 wrap-up”
- “Sentry on-call”
- “Computer slowdown check”
- “Text size”
- “Settings”
- “Mac mini”
- “Metrics API”
- “Recent”
- “Results”
- “vps-tokyo is offline, so its newest work may be missing.”
- “Search”
