<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bots (IOSBotsList)

- Source: [IOSBotsList.dc.html](../IOSBotsList.dc.html)
- Source hash: `sha256:0cb41d7e0dbfcc73`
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
| `w` | data | — | — |
| `h` | data | — | — |
| `top` | data | — | — |
| `open` | data | — | — |
| `tabs` | data | — | — |
| `plus` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=populated / empty / localOffline / quotaExhausted / noConnection / loading / long | ios | not-started | 1 |
| platform=android, state=populated / empty | android | not-started | 1 |
| platform=android, state=localOffline / quotaExhausted / noConnection / loading / long | android | not-started | 0 |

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
| platform=android, state=localOffline | dark | `IOSBotsList/platform-android__state-localOffline.dark.png` |
| platform=android, state=localOffline | light | `IOSBotsList/platform-android__state-localOffline.light.png` |
| platform=android, state=quotaExhausted | dark | `IOSBotsList/platform-android__state-quotaExhausted.dark.png` |
| platform=android, state=quotaExhausted | light | `IOSBotsList/platform-android__state-quotaExhausted.light.png` |
| platform=android, state=noConnection | dark | `IOSBotsList/platform-android__state-noConnection.dark.png` |
| platform=android, state=noConnection | light | `IOSBotsList/platform-android__state-noConnection.light.png` |
| platform=android, state=loading | dark | `IOSBotsList/platform-android__state-loading.dark.png` |
| platform=android, state=loading | light | `IOSBotsList/platform-android__state-loading.light.png` |
| platform=android, state=long | dark | `IOSBotsList/platform-android__state-long.dark.png` |
| platform=android, state=long | light | `IOSBotsList/platform-android__state-long.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, quiet={{r.off}}, size=44)
- **StateMark** (theme={{theme}}, platform={{platform}}, size=16, state=working)
- **EmptyArt** (theme={{theme}}, shape=mark)
- **PhoneTabs** (theme={{theme}}, platform={{platform}}, tab=bots, terminals={{terminals}}, bots={{waiting}})

## Token

`--fg`, `--fg-muted`, `--fg-on-primary`, `--fill-primary`, `--fill-selected`, `--fill-strong`, `--status-attention`, `--surface-canvas`, `--surface-card-plain`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“Bots”
  - if `{{note}}`
    - p role=“status” “{{note}}”
  - if `{{limit}}`
    - section aria-label=“Cloud time”
      - h2 “Today’s cloud time is used up”
      - p “Iris goes on tomorrow. With more cloud time it goes on now.”
      - button type=“button” “See plans”
  - each `{{rows}}` as `r`
    - button aria-label=“{{r.label}}” aria-current=“{{r.current}}” type=“button”
      - component **MarkIcon**
      - if `{{r.needs}}`
      - “{{r.name}}”
      - if `{{r.time}}` “{{r.time}}”
      - if `{{r.runs}}`
        - component **StateMark**
      - “{{r.line}}”
  - if `{{loading}}`
    - each `{{shapes}}` as `b`
- if `{{empty}}`
  - component **EmptyArt**
  - h2 “A Bot watches something for you”
  - p “New errors, pull requests or a nightly check. It does the work and tells you when it needs you.”
  - button type=“button” “New Bot”
- header aria-label=“Bots bar”
  - h1 “Bots”
  - if `{{android}}`
    - button aria-label=“Search” type=“button”
      - svg
  - if `{{canAdd}}`
    - button aria-label=“New Bot” type=“button”
      - svg
- if `{{tabs}}`
  - component **PhoneTabs**

## Copy

### Template

- “Bots”
- “Cloud time”
- “Today’s cloud time is used up”
- “Iris goes on tomorrow. With more cloud time it goes on now.”
- “See plans”
- “A Bot watches something for you”
- “New errors, pull requests or a nightly check. It does the work and tells you when it needs you.”
- “New Bot”
- “Bots bar”
- “Search”

### Script (default data and state-switched copy)

- “needs you”
- “Iris”
- “Paused until tomorrow”
- “Add an index to the orders table?”
- “Sentry on-call”
- “Mac mini is offline · 2 errors wait”
- “Tracing checkout error 8F21”
- “PR acceptance”
- “Nothing to do”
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
