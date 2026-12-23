<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bots (IOSBotsList)

- Source: [IOSBotsList.dc.html](../IOSBotsList.dc.html)
- Source hash: `sha256:5c2cc0008dcacfb7`
- Page title: Phone · Bots
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | populated / empty / localOffline / quotaExhausted / noConnection / loading / long | "populated" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=populated / empty / localOffline / quotaExhausted / noConnection / loading / long | ios | not-started | 0 |
| platform=android, state=populated / empty | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSBotsList` into `docs/design/export/IOSBotsList/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=populated | dark | `IOSBotsList/platform-ios__state-populated.dark.png` |
| platform=ios, state=populated | light | `IOSBotsList/platform-ios__state-populated.light.png` |
| platform=ios, state=empty | dark | `IOSBotsList/platform-ios__state-empty.dark.png` |
| platform=ios, state=empty | light | `IOSBotsList/platform-ios__state-empty.light.png` |
| platform=ios, state=localOffline | dark | `IOSBotsList/platform-ios__state-localOffline.dark.png` |
| platform=ios, state=localOffline | light | `IOSBotsList/platform-ios__state-localOffline.light.png` |
| platform=ios, state=quotaExhausted | dark | `IOSBotsList/platform-ios__state-quotaExhausted.dark.png` |
| platform=ios, state=quotaExhausted | light | `IOSBotsList/platform-ios__state-quotaExhausted.light.png` |
| platform=ios, state=noConnection | dark | `IOSBotsList/platform-ios__state-noConnection.dark.png` |
| platform=ios, state=noConnection | light | `IOSBotsList/platform-ios__state-noConnection.light.png` |
| platform=ios, state=loading | dark | `IOSBotsList/platform-ios__state-loading.dark.png` |
| platform=ios, state=loading | light | `IOSBotsList/platform-ios__state-loading.light.png` |
| platform=ios, state=long | dark | `IOSBotsList/platform-ios__state-long.dark.png` |
| platform=ios, state=long | light | `IOSBotsList/platform-ios__state-long.light.png` |
| platform=android, state=populated | dark | `IOSBotsList/platform-android__state-populated.dark.png` |
| platform=android, state=populated | light | `IOSBotsList/platform-android__state-populated.light.png` |
| platform=android, state=empty | dark | `IOSBotsList/platform-android__state-empty.dark.png` |
| platform=android, state=empty | light | `IOSBotsList/platform-android__state-empty.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, letter={{r.letter}}, quiet={{r.off}}, size=40)
- **StateMark** (theme={{theme}}, platform={{platform}}, size=16, state=working)
- **PhoneTabs** (theme={{theme}}, platform={{platform}}, tab=bots, badge={{badge}})

## Token

`--fg`, `--fg-muted`, `--fg-on-primary`, `--fill-primary`, `--fill-strong`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--surface-card`, `--surface-glass`, `--surface-grouped`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Bots”
  - h1 “Bots”
  - if `{{note}}`
    - p role=“status” “{{note}}”
  - if `{{limit}}`
    - section aria-label=“Cloud time”
      - h2 “Today’s cloud time is used up”
      - p “Iris goes on tomorrow. With more cloud time it goes on now.”
      - button type=“button” “See plans”
  - if `{{rows}}`
    - each `{{rows}}` as `r`
      - button aria-label=“{{r.label}}” type=“button”
        - if `{{r.who}}`
          - component **MarkIcon**
        - if `{{r.icon}}`
          - svg
        - “{{r.name}}”
        - if `{{r.needs}}`
          - span role=“img” aria-label=“Needs you”
        - if `{{r.runs}}`
          - component **StateMark**
        - if `{{r.time}}` “{{r.time}}”
        - “{{r.line}}”
  - if `{{loading}}`
    - each `{{shapes}}` as `b`
- if `{{empty}}`
  - h2 “A Bot watches something for you”
  - p “New errors, pull requests or a nightly check. It does the work and tells you when it needs you.”
  - button type=“button” “New Bot”
- header aria-label=“Bots bar”
  - “{{inline}}”
  - if `{{android}}`
    - button aria-label=“Search” type=“button”
      - svg
  - if `{{canAdd}}`
    - button aria-label=“New Bot” type=“button”
      - svg
- if `{{scrolled}}`
- component **PhoneTabs**

## Copy

### Template

- “Bots”
- “Cloud time”
- “Today’s cloud time is used up”
- “Iris goes on tomorrow. With more cloud time it goes on now.”
- “See plans”
- “Needs you”
- “A Bot watches something for you”
- “New errors, pull requests or a nightly check. It does the work and tells you when it needs you.”
- “New Bot”
- “Bots bar”
- “Search”

### Script (default data and state-switched copy)

- “Needs you”
- “Working”
- “Done”
- “Iris”
- “Paused until tomorrow”
- “Add an index to the orders table?”
- “Sentry on-call”
- “Mac mini is offline · 2 errors wait”
- “Tracing checkout error 8F21”
- “PR acceptance”
- “Nothing new to check”
- “Nightly dependency updates for every package in the repository”
- “Updated 14 packages, two wait for a new major version”
- “Release notes”
- “The draft for 0.2.0 is ready to read”
- “Docs link check”
- “All 312 links work”
- “Flaky test watch”
- “Running the suite for the fourth time”
- “Weekly summary for Payments”
- “Next one on Friday”
- “No connection. This is from 2 minutes ago.”
