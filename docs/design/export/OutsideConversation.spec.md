<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · OutsideConversation what people said with a Bot (OutsideConversation)

- Source: [OutsideConversation.dc.html](../OutsideConversation.dc.html)
- Source hash: `sha256:cd837d2616daa03c`
- Page title: Component · Outside conversation
- Group: Shared components
- Preview size: 332 × 640
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desk / ios / android | "desk" |
| `state` | enum | idle / asked / working / stopped / notStopped / fresh / forgotten / ended / offline / loading / loadingLong / failed / pictures | "idle" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, state=idle / asked / working / stopped / notStopped / fresh / forgotten / ended / offline / loading / loadingLong / failed | desktop | partial | 0 |
| platform=ios, state=idle / asked / working / stopped / notStopped / fresh / forgotten / ended / offline / loading / loadingLong / failed | ios | partial | 0 |
| platform=android, state=idle / asked / working / stopped / notStopped / fresh / forgotten / ended / offline / loading / loadingLong / failed | android | partial | 0 |
| platform=desk, state=pictures | desktop | not-started | 0 |
| platform=ios, state=pictures | ios | not-started | 0 |
| platform=android, state=pictures | android | not-started | 0 |

State screenshots (run `pnpm design:render OutsideConversation` into `docs/design/export/OutsideConversation/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, state=idle | dark | `OutsideConversation/platform-desk__state-idle.dark.png` |
| platform=desk, state=idle | light | `OutsideConversation/platform-desk__state-idle.light.png` |
| platform=desk, state=asked | dark | `OutsideConversation/platform-desk__state-asked.dark.png` |
| platform=desk, state=asked | light | `OutsideConversation/platform-desk__state-asked.light.png` |
| platform=desk, state=working | dark | `OutsideConversation/platform-desk__state-working.dark.png` |
| platform=desk, state=working | light | `OutsideConversation/platform-desk__state-working.light.png` |
| platform=desk, state=stopped | dark | `OutsideConversation/platform-desk__state-stopped.dark.png` |
| platform=desk, state=stopped | light | `OutsideConversation/platform-desk__state-stopped.light.png` |
| platform=desk, state=notStopped | dark | `OutsideConversation/platform-desk__state-notStopped.dark.png` |
| platform=desk, state=notStopped | light | `OutsideConversation/platform-desk__state-notStopped.light.png` |
| platform=desk, state=fresh | dark | `OutsideConversation/platform-desk__state-fresh.dark.png` |
| platform=desk, state=fresh | light | `OutsideConversation/platform-desk__state-fresh.light.png` |
| platform=desk, state=forgotten | dark | `OutsideConversation/platform-desk__state-forgotten.dark.png` |
| platform=desk, state=forgotten | light | `OutsideConversation/platform-desk__state-forgotten.light.png` |
| platform=desk, state=ended | dark | `OutsideConversation/platform-desk__state-ended.dark.png` |
| platform=desk, state=ended | light | `OutsideConversation/platform-desk__state-ended.light.png` |
| platform=desk, state=offline | dark | `OutsideConversation/platform-desk__state-offline.dark.png` |
| platform=desk, state=offline | light | `OutsideConversation/platform-desk__state-offline.light.png` |
| platform=desk, state=loading | dark | `OutsideConversation/platform-desk__state-loading.dark.png` |
| platform=desk, state=loading | light | `OutsideConversation/platform-desk__state-loading.light.png` |
| platform=desk, state=loadingLong | dark | `OutsideConversation/platform-desk__state-loadingLong.dark.png` |
| platform=desk, state=loadingLong | light | `OutsideConversation/platform-desk__state-loadingLong.light.png` |
| platform=desk, state=failed | dark | `OutsideConversation/platform-desk__state-failed.dark.png` |
| platform=desk, state=failed | light | `OutsideConversation/platform-desk__state-failed.light.png` |
| platform=ios, state=idle | dark | `OutsideConversation/platform-ios__state-idle.dark.png` |
| platform=ios, state=idle | light | `OutsideConversation/platform-ios__state-idle.light.png` |
| platform=ios, state=asked | dark | `OutsideConversation/platform-ios__state-asked.dark.png` |
| platform=ios, state=asked | light | `OutsideConversation/platform-ios__state-asked.light.png` |
| platform=ios, state=working | dark | `OutsideConversation/platform-ios__state-working.dark.png` |
| platform=ios, state=working | light | `OutsideConversation/platform-ios__state-working.light.png` |
| platform=ios, state=stopped | dark | `OutsideConversation/platform-ios__state-stopped.dark.png` |
| platform=ios, state=stopped | light | `OutsideConversation/platform-ios__state-stopped.light.png` |
| platform=ios, state=notStopped | dark | `OutsideConversation/platform-ios__state-notStopped.dark.png` |
| platform=ios, state=notStopped | light | `OutsideConversation/platform-ios__state-notStopped.light.png` |
| platform=ios, state=fresh | dark | `OutsideConversation/platform-ios__state-fresh.dark.png` |
| platform=ios, state=fresh | light | `OutsideConversation/platform-ios__state-fresh.light.png` |
| platform=ios, state=forgotten | dark | `OutsideConversation/platform-ios__state-forgotten.dark.png` |
| platform=ios, state=forgotten | light | `OutsideConversation/platform-ios__state-forgotten.light.png` |
| platform=ios, state=ended | dark | `OutsideConversation/platform-ios__state-ended.dark.png` |
| platform=ios, state=ended | light | `OutsideConversation/platform-ios__state-ended.light.png` |
| platform=ios, state=offline | dark | `OutsideConversation/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `OutsideConversation/platform-ios__state-offline.light.png` |
| platform=ios, state=loading | dark | `OutsideConversation/platform-ios__state-loading.dark.png` |
| platform=ios, state=loading | light | `OutsideConversation/platform-ios__state-loading.light.png` |
| platform=ios, state=loadingLong | dark | `OutsideConversation/platform-ios__state-loadingLong.dark.png` |
| platform=ios, state=loadingLong | light | `OutsideConversation/platform-ios__state-loadingLong.light.png` |
| platform=ios, state=failed | dark | `OutsideConversation/platform-ios__state-failed.dark.png` |
| platform=ios, state=failed | light | `OutsideConversation/platform-ios__state-failed.light.png` |
| platform=android, state=idle | dark | `OutsideConversation/platform-android__state-idle.dark.png` |
| platform=android, state=idle | light | `OutsideConversation/platform-android__state-idle.light.png` |
| platform=android, state=asked | dark | `OutsideConversation/platform-android__state-asked.dark.png` |
| platform=android, state=asked | light | `OutsideConversation/platform-android__state-asked.light.png` |
| platform=android, state=working | dark | `OutsideConversation/platform-android__state-working.dark.png` |
| platform=android, state=working | light | `OutsideConversation/platform-android__state-working.light.png` |
| platform=android, state=stopped | dark | `OutsideConversation/platform-android__state-stopped.dark.png` |
| platform=android, state=stopped | light | `OutsideConversation/platform-android__state-stopped.light.png` |
| platform=android, state=notStopped | dark | `OutsideConversation/platform-android__state-notStopped.dark.png` |
| platform=android, state=notStopped | light | `OutsideConversation/platform-android__state-notStopped.light.png` |
| platform=android, state=fresh | dark | `OutsideConversation/platform-android__state-fresh.dark.png` |
| platform=android, state=fresh | light | `OutsideConversation/platform-android__state-fresh.light.png` |
| platform=android, state=forgotten | dark | `OutsideConversation/platform-android__state-forgotten.dark.png` |
| platform=android, state=forgotten | light | `OutsideConversation/platform-android__state-forgotten.light.png` |
| platform=android, state=ended | dark | `OutsideConversation/platform-android__state-ended.dark.png` |
| platform=android, state=ended | light | `OutsideConversation/platform-android__state-ended.light.png` |
| platform=android, state=offline | dark | `OutsideConversation/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `OutsideConversation/platform-android__state-offline.light.png` |
| platform=android, state=loading | dark | `OutsideConversation/platform-android__state-loading.dark.png` |
| platform=android, state=loading | light | `OutsideConversation/platform-android__state-loading.light.png` |
| platform=android, state=loadingLong | dark | `OutsideConversation/platform-android__state-loadingLong.dark.png` |
| platform=android, state=loadingLong | light | `OutsideConversation/platform-android__state-loadingLong.light.png` |
| platform=android, state=failed | dark | `OutsideConversation/platform-android__state-failed.dark.png` |
| platform=android, state=failed | light | `OutsideConversation/platform-android__state-failed.light.png` |
| platform=desk, state=pictures | dark | `OutsideConversation/platform-desk__state-pictures.dark.png` |
| platform=desk, state=pictures | light | `OutsideConversation/platform-desk__state-pictures.light.png` |
| platform=ios, state=pictures | dark | `OutsideConversation/platform-ios__state-pictures.dark.png` |
| platform=ios, state=pictures | light | `OutsideConversation/platform-ios__state-pictures.light.png` |
| platform=android, state=pictures | dark | `OutsideConversation/platform-android__state-pictures.dark.png` |
| platform=android, state=pictures | light | `OutsideConversation/platform-android__state-pictures.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{m.who}}, letter={{m.letter}}, size={{s.mark}})
- **BotAttachments** (theme={{theme}}, platform={{platform}}, bare={{ true }}, state={{m.att}})

## Token

`--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--radius-card`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Conversation in {{source}}”
  - if `{{items}}`
    - if `{{where}}`
      - p “{{where}}”
    - ol
      - each `{{items}}` as `m`
        - li
          - if `{{m.name}}`
            - component **MarkIcon**
            - p
              - “{{m.name}}”
              - “{{m.when}}”
            - if `{{m.read}}`
              - p “{{m.read}}”
            - if `{{m.att}}`
              - component **BotAttachments**
            - if `{{m.text}}`
              - p “{{m.text}}”
            - if `{{m.now}}`
              - p role=“status”
                - “{{m.now}}”
                - “{{m.took}}”
            - if `{{m.stopped}}`
              - p role=“status” “Stopped”
          - if `{{m.line}}`
            - p role=“status” “{{m.line}}”
  - if `{{loading}}`
    - div aria-label=“Loading the conversation”
      - each `{{bones}}` as `b`
  - if `{{page}}`
    - div role=“status”
      - p “{{page.title}}”
      - p “{{page.text}}”
      - button type=“button” “Try again”
  - if `{{foot}}`
    - footer role=“{{foot.role}}”
      - if `{{foot.title}}`
        - p “{{foot.title}}”
      - p “{{foot.text}}”
      - if `{{foot.button}}`
        - button aria-label=“{{foot.label}}” type=“button” “{{foot.button}}”

## Copy

### Template

- “Conversation in {{source}}”
- “Stopped”
- “Loading the conversation”
- “Try again”

### Script (default data and state-switched copy)

- “Checkout beta (Telegram)”
- “#eng (Telegram)”
- “Iris”
- “Mei”
- “Iris, the payout export times out for big merchants. Do you know why?”
- “It builds the whole file before it sends anything. A month with more than 50,000 payouts takes over a minute.”
- “Read 2 Tasks and GitHub”
- “Iris, is it the same for the month report?”
- “No. The month report is made at night, so nobody waits for it.”
- “Reading how the month report is made”
- “The month report is made at night,”
- “You started fresh. Iris no longer knows what is above.”
- “Nobody wrote for 30 days. Iris no longer knows what is above.”
- “Nov 18”
- “Ana”
- “Dec 9”
- “Iris, can we still support Safari 15?”
- “Not with the new pay button. It needs something that came with Safari 16.”
- “Iris, please make the export faster.”
- “I asked my owner. Nothing starts before they decide.”
- “Iris, is November in here complete?”
- “Yes, all 1,204 payouts are there.”
- “To say something, write in”
- “Start fresh…”
- “Start fresh in this conversation”
- “Stop”
- “Stop Iris”
- “Iris was not stopped”
- “The Cloud computer did not reply. Check the connection and try again.”
- “This conversation has ended”
- “Iris no longer answers here. You can still read it.”
- “Computer offline”
- “These are the last messages on this device. Newer ones show when the Cloud computer is back.”
- “Still waiting for the Cloud computer”
- “It was asleep and is starting. This takes up to a minute.”
- “This conversation did not load”
- “The Cloud computer did not reply. Iris may still be working.”
