<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bots (IOSBotsList)

- Source: [IOSBotsList.dc.html](../IOSBotsList.dc.html)
- Source hash: `sha256:317f79719d9763a7`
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
| `state` | enum | populated / working / empty / localOffline / quotaExhausted / noConnection / loading / long / deleting / deleted | "populated" |
| `w` | data | — | — |
| `h` | data | — | — |
| `top` | data | — | — |
| `open` | data | — | — |
| `tabs` | data | — | — |
| `plus` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=populated / empty / localOffline / quotaExhausted / noConnection / loading / long | ios | partial | 3 |
| platform=ios, state=working | ios | partial | 0 |
| platform=android, state=populated / empty | android | partial | 2 |
| platform=android, state=localOffline / quotaExhausted / noConnection / loading / long | android | partial | 2 |
| platform=android, state=working | android | partial | 0 |
| platform=ios, state=deleting / deleted | ios | implemented | 0 |
| platform=android, state=deleting / deleted | android | implemented | 0 |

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
| platform=ios, state=working | dark | `IOSBotsList/platform-ios__state-working.dark.png` |
| platform=ios, state=working | light | `IOSBotsList/platform-ios__state-working.light.png` |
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
| platform=android, state=working | dark | `IOSBotsList/platform-android__state-working.dark.png` |
| platform=android, state=working | light | `IOSBotsList/platform-android__state-working.light.png` |
| platform=ios, state=deleting | dark | `IOSBotsList/platform-ios__state-deleting.dark.png` |
| platform=ios, state=deleting | light | `IOSBotsList/platform-ios__state-deleting.light.png` |
| platform=ios, state=deleted | dark | `IOSBotsList/platform-ios__state-deleted.dark.png` |
| platform=ios, state=deleted | light | `IOSBotsList/platform-ios__state-deleted.light.png` |
| platform=android, state=deleting | dark | `IOSBotsList/platform-android__state-deleting.dark.png` |
| platform=android, state=deleting | light | `IOSBotsList/platform-android__state-deleting.light.png` |
| platform=android, state=deleted | dark | `IOSBotsList/platform-android__state-deleted.dark.png` |
| platform=android, state=deleted | light | `IOSBotsList/platform-android__state-deleted.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, state={{r.mood}}, quiet={{r.off}}, size=44)
- **StateMark** (theme={{theme}}, platform={{platform}}, size=16, state=working)
- **EmptyArt** (theme={{theme}}, shape=mark)
- **PhoneTabs** (theme={{theme}}, platform={{platform}}, tab=bots, terminals={{terminals}}, bots={{waiting}})

## Token

`--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-selected`, `--fill-strong`, `--line-glass`, `--line-hair`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-card-plain`, `--surface-glass`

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
      - if `{{r.busy}}`
        - svg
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
  - if `{{phone}}`
    - button aria-label=“Spaces and Settings” type=“button”
      - svg
  - h1
    - button aria-label=“Bots, Spaces and Settings” type=“button”
      - “Bots”
      - if `{{wide}}`
        - svg
  - if `{{android}}`
    - button aria-label=“Search” type=“button”
      - svg
  - if `{{canAdd}}`
    - button aria-label=“New Bot” type=“button”
      - svg
- if `{{notice}}`
  - p role=“status” “{{notice}}”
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
- “Spaces and Settings”
- “Bots, Spaces and Settings”
- “Search”

### Script (default data and state-switched copy)

- “needs you”
- “Iris”
- “Paused until tomorrow”
- “Adding the index to the orders table”
- “Add an index to the orders table?”
- “Sentry on-call”
- “Mac mini is offline · 2 errors wait”
- “Tracing checkout error 8F21”
- “PR acceptance”
- “Nothing to do”
- “Nova”
- “Deleting…”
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
- “M4 9h16M4 15.500h10”
- “M4 7h16M4 12h16M4 17h16”
- “No connection. This is from 2 minutes ago.”
- “Nova deleted”
- “px 0”
