<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bots (IOSBotsList)

- Source: [IOSBotsList.dc.html](../IOSBotsList.dc.html)
- Source hash: `sha256:da28622fa91725ad`
- Page title: iOS · Bots
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `bots` | enum | empty / populated / localOffline / quotaExhausted | "populated" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, bots=empty / populated / localOffline / quotaExhausted | ios | implemented | 0 |
| platform=android, bots=empty / populated | android | implemented | 0 |

State screenshots (run `pnpm design:render IOSBotsList` into `docs/design/export/IOSBotsList/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, bots=empty | dark | `IOSBotsList/platform-ios__bots-empty.dark.png` |
| platform=ios, bots=empty | light | `IOSBotsList/platform-ios__bots-empty.light.png` |
| platform=ios, bots=populated | dark | `IOSBotsList/platform-ios__bots-populated.dark.png` |
| platform=ios, bots=populated | light | `IOSBotsList/platform-ios__bots-populated.light.png` |
| platform=ios, bots=localOffline | dark | `IOSBotsList/platform-ios__bots-localOffline.dark.png` |
| platform=ios, bots=localOffline | light | `IOSBotsList/platform-ios__bots-localOffline.light.png` |
| platform=ios, bots=quotaExhausted | dark | `IOSBotsList/platform-ios__bots-quotaExhausted.dark.png` |
| platform=ios, bots=quotaExhausted | light | `IOSBotsList/platform-ios__bots-quotaExhausted.light.png` |
| platform=android, bots=empty | dark | `IOSBotsList/platform-android__bots-empty.dark.png` |
| platform=android, bots=empty | light | `IOSBotsList/platform-android__bots-empty.light.png` |
| platform=android, bots=populated | dark | `IOSBotsList/platform-android__bots-populated.dark.png` |
| platform=android, bots=populated | light | `IOSBotsList/platform-android__bots-populated.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-floating`, `--fg`, `--fg-bot-1`, `--fg-bot-2`, `--fg-bot-3`, `--fg-bot-4`, `--fg-bot-5`, `--fg-muted`, `--fg-on-danger`, `--fg-subtle`, `--fill-badge`, `--fill-selected`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--surface-grouped`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- button aria-label=“New Bot” type=“button”
  - svg
- h1 “Bots”
- if `{{isEmpty}}`
  - “No Bots yet”
  - a “New Bot”
- if `{{hasList}}`
  - ul aria-label=“Bot list”
    - each `{{bots}}` as `b`
      - li
        - a aria-label=“{{b.label}}” → IOSBotChat
          - svg
          - “{{b.name}}”
          - “{{b.time}}”
          - “{{b.last}}”
          - if `{{b.hasCount}}`
            - span aria-label=“{{b.countLabel}}” “{{b.count}}”
- nav aria-label=“Main navigation”
  - each `{{tabs}}` as `t`
    - a aria-current=“{{t.current}}”
      - if `{{t.isInbox}}`
        - svg
      - if `{{t.isBots}}`
        - svg
      - if `{{t.isSpaces}}`
        - svg
      - if `{{t.hasBadge}}`
        - span aria-label=“{{t.badgeLabel}}” “{{t.badge}}”
      - “{{t.label}}”
  - if `{{isIos}}`
    - button aria-label=“Go to terminal” type=“button”
      - svg

## Copy

### Template

- “New Bot”
- “Bots”
- “No Bots yet”
- “Bot list”
- “Main navigation”
- “Go to terminal”

### Script (default data and state-switched copy)

- “M”
- “items need you”
- “Iris”
- “#43 guardrail awaiting your approval”
- “Sentry on-call”
- “Checking Sentry #88213”
- “PR acceptance”
- “MacBook offline · 2 queued”
- “Dependency sweep”
- “Paused”
- “Yesterday”
- “MacBook offline · 1 queued”
- “Paused · cloud time used up today”
- “PR #10806 verified, all good”
- “Inbox”
- “Bots”
- “Spaces”
