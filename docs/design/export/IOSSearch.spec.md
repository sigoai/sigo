<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Search (IOSSearch)

- Source: [IOSSearch.dc.html](../IOSSearch.dc.html)
- Source hash: `sha256:7addb17827394761`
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

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=android, state=recent / results / noMatch | android | not-started | 0 |
| platform=ios, state=recent / results / noMatch / offline | ios | not-started | 0 |
| — | ipad | not-started | 0 |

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

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, letter=, quiet={{r.off}}, size=24)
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
          - if `{{r.icon}}`
            - svg
          - each `{{r.parts}}` as `p` “{{p.text}}”
          - if `{{r.needs}}`
            - span role=“img” aria-label=“Needs you”
          - if `{{r.runs}}`
            - component **StateMark**
          - “{{r.line}}”
  - if `{{foot}}`
    - p role=“status” “{{foot}}”
- if `{{none}}`
  - h1 “Nothing found”
  - p “No agent, Space, Bot, Task or setting has “{{query}}” in its name.”
  - button type=“button” “Hand it off”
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
- each `{{kb.rows}}` as `r`
  - each `{{r.keys}}` as `k` “{{k.label}}”

## Copy

### Template

- “Search results”
- “Needs you”
- “Nothing found”
- “No agent, Space, Bot, Task or setting has “{{query}}” in its name.”
- “Hand it off”
- “Close search”
- “Clear”

### Script (default data and state-switched copy)

- “M3 7a2 2 0 0 1 2-2h4l2 2.500h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z”
- “M6 3h8l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM8.500 11h7M8.500 15h7”
- “M12 3.500a8.500 8.500 0 1 0 0 17 8.500 8.500 0 1 0 0-17z”
- “M12.220 2h-.440a2 2 0 0 0-2 2v.180a2 2 0 0 1-1 1.730l-.430.250a2 2 0 0 1-2 0l-.150-.080a2 2 0 0 0-2.730.730l-.220.380a2 2 0 0 0 .730 2.730l.150.100a2 2 0 0 1 1 1.720v.510a2 2 0 0 1-1 1.740l-.150.090a2 2 0 0 0-.730 2.730l.220.380a2 2 0 0 0 2.730.730l.150-.080a2 2 0 0 1 2 0l.430.250a2 2 0 0 1 1 1.730V20a2 2 0 0 0 2 2h.440a2 2 0 0 0 2-2v-.180a2 2 0 0 1 1-1.730l.430-.250a2 2 0 0 1 2 0l.150.080a2 2 0 0 0 2.730-.730l.220-.390a2 2 0 0 0-.730-2.730l-.150-.080a2 2 0 0 1-1-1.740v-.500a2 2 0 0 1 1-1.740l.150-.090a2 2 0 0 0 .730-2.730l-.220-.380a2 2 0 0 0-2.730-.730l-.150.080a2 2 0 0 1-2 0l-.430-.250a2 2 0 0 1-1-1.730V4a2 2 0 0 0-2-2zM12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6z”
- “Needs you”
- “Working”
- “login redirect”
- “Audit terminal shortcuts”
- “Agent · sigo”
- “Space · MacBook Pro”
- “Iris”
- “Bot · Cloud computer”
- “Fix Safari pay click”
- “Task PAY-41 · Payments”
- “SIGO-13 wrap-up”
- “Sentry on-call”
- “Bot · Mac mini”
- “Space · vps-tokyo”
- “What happens when you sign in”
- “Explainer · sigo”
- “Terminal size”
- “Settings · Appearance”
- “Space · Mac mini”
- “Metrics API”
- “Agent · service-api”
- “Recent”
- “Results”
- “vps-tokyo is offline, so its newest work may be missing.”
- “Agents, Tasks, settings”
