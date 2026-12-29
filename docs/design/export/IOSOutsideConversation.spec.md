<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Outside conversation (IOSOutsideConversation)

- Source: [IOSOutsideConversation.dc.html](../IOSOutsideConversation.dc.html)
- Source hash: `sha256:54acca84c3b1b985`
- Page title: iOS · Outside conversation
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | idle / asked / working / stopped / notStopped / fresh / forgotten / ended / offline / loading / loadingLong / failed / pictures / confirm / starting / answering / unconfirmed | "idle" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=idle / asked / working / stopped / notStopped / fresh / forgotten / ended / offline / loading / loadingLong / failed / confirm / starting / answering / unconfirmed | ios | partial | 0 |
| platform=android, state=idle / asked / working / stopped / notStopped / fresh / forgotten / ended / offline / loading / loadingLong / failed / confirm / starting / answering / unconfirmed | android | partial | 0 |
| platform=ios, state=pictures | ios | not-started | 0 |
| platform=android, state=pictures | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSOutsideConversation` into `docs/design/export/IOSOutsideConversation/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=idle | dark | `IOSOutsideConversation/platform-ios__state-idle.dark.png` |
| platform=ios, state=idle | light | `IOSOutsideConversation/platform-ios__state-idle.light.png` |
| platform=ios, state=asked | dark | `IOSOutsideConversation/platform-ios__state-asked.dark.png` |
| platform=ios, state=asked | light | `IOSOutsideConversation/platform-ios__state-asked.light.png` |
| platform=ios, state=working | dark | `IOSOutsideConversation/platform-ios__state-working.dark.png` |
| platform=ios, state=working | light | `IOSOutsideConversation/platform-ios__state-working.light.png` |
| platform=ios, state=stopped | dark | `IOSOutsideConversation/platform-ios__state-stopped.dark.png` |
| platform=ios, state=stopped | light | `IOSOutsideConversation/platform-ios__state-stopped.light.png` |
| platform=ios, state=notStopped | dark | `IOSOutsideConversation/platform-ios__state-notStopped.dark.png` |
| platform=ios, state=notStopped | light | `IOSOutsideConversation/platform-ios__state-notStopped.light.png` |
| platform=ios, state=fresh | dark | `IOSOutsideConversation/platform-ios__state-fresh.dark.png` |
| platform=ios, state=fresh | light | `IOSOutsideConversation/platform-ios__state-fresh.light.png` |
| platform=ios, state=forgotten | dark | `IOSOutsideConversation/platform-ios__state-forgotten.dark.png` |
| platform=ios, state=forgotten | light | `IOSOutsideConversation/platform-ios__state-forgotten.light.png` |
| platform=ios, state=ended | dark | `IOSOutsideConversation/platform-ios__state-ended.dark.png` |
| platform=ios, state=ended | light | `IOSOutsideConversation/platform-ios__state-ended.light.png` |
| platform=ios, state=offline | dark | `IOSOutsideConversation/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSOutsideConversation/platform-ios__state-offline.light.png` |
| platform=ios, state=loading | dark | `IOSOutsideConversation/platform-ios__state-loading.dark.png` |
| platform=ios, state=loading | light | `IOSOutsideConversation/platform-ios__state-loading.light.png` |
| platform=ios, state=loadingLong | dark | `IOSOutsideConversation/platform-ios__state-loadingLong.dark.png` |
| platform=ios, state=loadingLong | light | `IOSOutsideConversation/platform-ios__state-loadingLong.light.png` |
| platform=ios, state=failed | dark | `IOSOutsideConversation/platform-ios__state-failed.dark.png` |
| platform=ios, state=failed | light | `IOSOutsideConversation/platform-ios__state-failed.light.png` |
| platform=ios, state=confirm | dark | `IOSOutsideConversation/platform-ios__state-confirm.dark.png` |
| platform=ios, state=confirm | light | `IOSOutsideConversation/platform-ios__state-confirm.light.png` |
| platform=ios, state=starting | dark | `IOSOutsideConversation/platform-ios__state-starting.dark.png` |
| platform=ios, state=starting | light | `IOSOutsideConversation/platform-ios__state-starting.light.png` |
| platform=ios, state=answering | dark | `IOSOutsideConversation/platform-ios__state-answering.dark.png` |
| platform=ios, state=answering | light | `IOSOutsideConversation/platform-ios__state-answering.light.png` |
| platform=ios, state=unconfirmed | dark | `IOSOutsideConversation/platform-ios__state-unconfirmed.dark.png` |
| platform=ios, state=unconfirmed | light | `IOSOutsideConversation/platform-ios__state-unconfirmed.light.png` |
| platform=android, state=idle | dark | `IOSOutsideConversation/platform-android__state-idle.dark.png` |
| platform=android, state=idle | light | `IOSOutsideConversation/platform-android__state-idle.light.png` |
| platform=android, state=asked | dark | `IOSOutsideConversation/platform-android__state-asked.dark.png` |
| platform=android, state=asked | light | `IOSOutsideConversation/platform-android__state-asked.light.png` |
| platform=android, state=working | dark | `IOSOutsideConversation/platform-android__state-working.dark.png` |
| platform=android, state=working | light | `IOSOutsideConversation/platform-android__state-working.light.png` |
| platform=android, state=stopped | dark | `IOSOutsideConversation/platform-android__state-stopped.dark.png` |
| platform=android, state=stopped | light | `IOSOutsideConversation/platform-android__state-stopped.light.png` |
| platform=android, state=notStopped | dark | `IOSOutsideConversation/platform-android__state-notStopped.dark.png` |
| platform=android, state=notStopped | light | `IOSOutsideConversation/platform-android__state-notStopped.light.png` |
| platform=android, state=fresh | dark | `IOSOutsideConversation/platform-android__state-fresh.dark.png` |
| platform=android, state=fresh | light | `IOSOutsideConversation/platform-android__state-fresh.light.png` |
| platform=android, state=forgotten | dark | `IOSOutsideConversation/platform-android__state-forgotten.dark.png` |
| platform=android, state=forgotten | light | `IOSOutsideConversation/platform-android__state-forgotten.light.png` |
| platform=android, state=ended | dark | `IOSOutsideConversation/platform-android__state-ended.dark.png` |
| platform=android, state=ended | light | `IOSOutsideConversation/platform-android__state-ended.light.png` |
| platform=android, state=offline | dark | `IOSOutsideConversation/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSOutsideConversation/platform-android__state-offline.light.png` |
| platform=android, state=loading | dark | `IOSOutsideConversation/platform-android__state-loading.dark.png` |
| platform=android, state=loading | light | `IOSOutsideConversation/platform-android__state-loading.light.png` |
| platform=android, state=loadingLong | dark | `IOSOutsideConversation/platform-android__state-loadingLong.dark.png` |
| platform=android, state=loadingLong | light | `IOSOutsideConversation/platform-android__state-loadingLong.light.png` |
| platform=android, state=failed | dark | `IOSOutsideConversation/platform-android__state-failed.dark.png` |
| platform=android, state=failed | light | `IOSOutsideConversation/platform-android__state-failed.light.png` |
| platform=android, state=confirm | dark | `IOSOutsideConversation/platform-android__state-confirm.dark.png` |
| platform=android, state=confirm | light | `IOSOutsideConversation/platform-android__state-confirm.light.png` |
| platform=android, state=starting | dark | `IOSOutsideConversation/platform-android__state-starting.dark.png` |
| platform=android, state=starting | light | `IOSOutsideConversation/platform-android__state-starting.light.png` |
| platform=android, state=answering | dark | `IOSOutsideConversation/platform-android__state-answering.dark.png` |
| platform=android, state=answering | light | `IOSOutsideConversation/platform-android__state-answering.light.png` |
| platform=android, state=unconfirmed | dark | `IOSOutsideConversation/platform-android__state-unconfirmed.dark.png` |
| platform=android, state=unconfirmed | light | `IOSOutsideConversation/platform-android__state-unconfirmed.light.png` |
| platform=ios, state=pictures | dark | `IOSOutsideConversation/platform-ios__state-pictures.dark.png` |
| platform=ios, state=pictures | light | `IOSOutsideConversation/platform-ios__state-pictures.light.png` |
| platform=android, state=pictures | dark | `IOSOutsideConversation/platform-android__state-pictures.dark.png` |
| platform=android, state=pictures | light | `IOSOutsideConversation/platform-android__state-pictures.light.png` |

## Shared components

- **OutsideConversation** (theme={{theme}}, platform={{platform}}, state={{talk}})

## Token

`--danger`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fill-primary`, `--fill-scrim`, `--fill-strong`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“{{title}}”
  - component **OutsideConversation**
  - header aria-label=“Navigation bar”
    - a aria-label=“Back” → IOSBotChat
      - if `{{ios}}`
        - svg
      - if `{{android}}`
        - svg
    - h1 “{{title}}”
    - “{{place}}”
  - if `{{sheet}}`
    - section role=“dialog” aria-label=“Start fresh in this conversation?” aria-modal=“true”
      - header
        - h2 “Start fresh in this conversation?”
        - button aria-label=“Close” type=“button”
          - svg
      - p “Iris forgets for good what was said here, but you still see the messages, and nothing changes in the chat app.”
      - if `{{sheet.notice}}`
        - p role=“status” “{{sheet.notice}}”
      - button type=“button” “{{sheet.button}}”

## Copy

### Template

- “Navigation bar”
- “Back”
- “Start fresh in this conversation?”
- “Close”
- “Iris forgets for good what was said here, but you still see the messages, and nothing changes in the chat app.”

### Script (default data and state-switched copy)

- “Can we still support Safari 15?”
- “The payout export times out”
- “Checkout beta (Telegram)”
- “#eng (Telegram)”
- “Iris is still answering. Wait until it is done, or stop it.”
- “The computer that runs Iris did not confirm it. Check the connection and try again.”
- “Starting…”
- “Try again”
- “Start fresh”
