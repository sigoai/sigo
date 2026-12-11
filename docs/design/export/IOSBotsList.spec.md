<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bots (IOSBotsList)

- Source: [IOSBotsList.dc.html](../IOSBotsList.dc.html)
- Source hash: `sha256:3e5bc13298288cc0`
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
| `scroll` | enum | top / scrolled | "top" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, bots=empty / populated / localOffline / quotaExhausted, scroll=top | ios | implemented | 0 |
| platform=android, bots=empty / populated, scroll=top | android | implemented | 0 |
| platform=ios, scroll=scrolled | ios | partial | 0 |
| platform=android, scroll=scrolled | android | partial | 0 |

State screenshots (run `pnpm design:render IOSBotsList` into `docs/design/export/IOSBotsList/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, bots=empty, scroll=top | dark | `IOSBotsList/platform-ios__bots-empty__scroll-top.dark.png` |
| platform=ios, bots=empty, scroll=top | light | `IOSBotsList/platform-ios__bots-empty__scroll-top.light.png` |
| platform=ios, bots=populated, scroll=top | dark | `IOSBotsList/platform-ios__bots-populated__scroll-top.dark.png` |
| platform=ios, bots=populated, scroll=top | light | `IOSBotsList/platform-ios__bots-populated__scroll-top.light.png` |
| platform=ios, bots=localOffline, scroll=top | dark | `IOSBotsList/platform-ios__bots-localOffline__scroll-top.dark.png` |
| platform=ios, bots=localOffline, scroll=top | light | `IOSBotsList/platform-ios__bots-localOffline__scroll-top.light.png` |
| platform=ios, bots=quotaExhausted, scroll=top | dark | `IOSBotsList/platform-ios__bots-quotaExhausted__scroll-top.dark.png` |
| platform=ios, bots=quotaExhausted, scroll=top | light | `IOSBotsList/platform-ios__bots-quotaExhausted__scroll-top.light.png` |
| platform=android, bots=empty, scroll=top | dark | `IOSBotsList/platform-android__bots-empty__scroll-top.dark.png` |
| platform=android, bots=empty, scroll=top | light | `IOSBotsList/platform-android__bots-empty__scroll-top.light.png` |
| platform=android, bots=populated, scroll=top | dark | `IOSBotsList/platform-android__bots-populated__scroll-top.dark.png` |
| platform=android, bots=populated, scroll=top | light | `IOSBotsList/platform-android__bots-populated__scroll-top.light.png` |
| platform=ios, scroll=scrolled | dark | `IOSBotsList/platform-ios__scroll-scrolled.dark.png` |
| platform=ios, scroll=scrolled | light | `IOSBotsList/platform-ios__scroll-scrolled.light.png` |
| platform=android, scroll=scrolled | dark | `IOSBotsList/platform-android__scroll-scrolled.dark.png` |
| platform=android, scroll=scrolled | light | `IOSBotsList/platform-android__scroll-scrolled.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-floating`, `--fg`, `--fg-bot-1`, `--fg-bot-2`, `--fg-bot-3`, `--fg-bot-4`, `--fg-bot-5`, `--fg-muted`, `--fg-on-danger`, `--fg-subtle`, `--fill-badge`, `--fill-selected`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--surface-grouped`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{isIos}}`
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
- if `{{edgeOn}}`
- header aria-label=“Bots navigation bar”
  - if `{{barTitle}}` “Bots”
  - button aria-label=“New Bot” type=“button”
    - svg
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

- “Bots”
- “No Bots yet”
- “New Bot”
- “Bot list”
- “Bots navigation bar”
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
