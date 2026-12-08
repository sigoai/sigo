<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bot session (IOSBotChat)

- Source: [IOSBotChat.dc.html](../IOSBotChat.dc.html)
- Source hash: `sha256:4759d0f4cf627de9`
- Page title: iOS · Bot conversation
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `page` | enum | chat / card | "chat" |
| `sheet` | enum | none / half / full | "none" |
| `voice` | enum | idle / recording / transcribed | "idle" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| page=chat, sheet=none / half / full, voice=idle | ios | implemented | 0 |
| page=chat, sheet=none, voice=recording / transcribed | ios | partial | 1 |
| page=card | ios | implemented | 0 |

State screenshots (run `pnpm design:render IOSBotChat` into `docs/design/export/IOSBotChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| page=chat, sheet=none, voice=idle | dark | `IOSBotChat/page-chat__sheet-none__voice-idle.dark.png` |
| page=chat, sheet=none, voice=idle | light | `IOSBotChat/page-chat__sheet-none__voice-idle.light.png` |
| page=chat, sheet=half, voice=idle | dark | `IOSBotChat/page-chat__sheet-half__voice-idle.dark.png` |
| page=chat, sheet=half, voice=idle | light | `IOSBotChat/page-chat__sheet-half__voice-idle.light.png` |
| page=chat, sheet=full, voice=idle | dark | `IOSBotChat/page-chat__sheet-full__voice-idle.dark.png` |
| page=chat, sheet=full, voice=idle | light | `IOSBotChat/page-chat__sheet-full__voice-idle.light.png` |
| page=chat, sheet=none, voice=recording | dark | `IOSBotChat/page-chat__sheet-none__voice-recording.dark.png` |
| page=chat, sheet=none, voice=recording | light | `IOSBotChat/page-chat__sheet-none__voice-recording.light.png` |
| page=chat, sheet=none, voice=transcribed | dark | `IOSBotChat/page-chat__sheet-none__voice-transcribed.dark.png` |
| page=chat, sheet=none, voice=transcribed | light | `IOSBotChat/page-chat__sheet-none__voice-transcribed.light.png` |
| page=card | dark | `IOSBotChat/page-card.dark.png` |
| page=card | light | `IOSBotChat/page-card.light.png` |

## Shared components

- **BotDecisionCard** (theme={{theme}}, platform=ios, kind=guardrail, state=open)
- **BotDecisionCard** (theme={{theme}}, platform=ios, kind=delivery, state=open, preview=ready)

## Token

`--accent`, `--elevation-modal`, `--fg`, `--fg-bot-1`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-key`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-strong`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-active`, `--status-attention`, `--status-done`, `--status-idle`, `--surface-card`, `--surface-glass`, `--surface-grouped`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{isChat}}`
  - header
    - a aria-label=“Back to Bots” → IOSBotsList
      - svg
    - button aria-expanded=“{{sheetOpen}}” type=“button”
      - svg
      - “Iris”
      - svg
  - “How is the Safari payment button fix going?”
  - p “Fixed. The delivery card is in the task, waiting on your review.”
  - button aria-expanded=“false” type=“button”
    - svg
    - “Worked 6m”
    - svg
  - p
    - “#43”
    - “index migration needs to touch the production database, your approval required:”
  - component **BotDecisionCard**
  - if `{{isTranscribed}}` “Dictation result is in the input; review before sending”
  - if `{{isRecording}}`
    - div role=“status”
      - each `{{wave}}` as `w`
      - “0:04”
  - if `{{notRecording}}`
    - label
      - “Message Iris”
      - “{{field}}”
  - if `{{isTranscribed}}`
    - button aria-label=“Send” type=“button”
      - svg
  - button aria-label=“Hold to talk” type=“button”
    - svg
  - if `{{isRecording}}` “Release to transcribe; not sent automatically · swipe up to cancel”
  - if `{{sheetOpen}}`
    - section role=“dialog” aria-label=“Iris home”
      - svg
      - “Iris”
      - “1 task running · cloud”
      - button aria-label=“Bot settings” type=“button”
        - svg
      - div role=“tablist” aria-label=“Home”
        - button role=“tab” aria-selected=“true” type=“button” “Tasks”
        - button role=“tab” aria-selected=“false” type=“button” “Profile”
      - each `{{taskGroups}}` as `g`
        - section aria-label=“{{g.label}}”
          - h3 “{{g.label}} {{g.count}}”
          - each `{{g.items}}` as `i`
            - a
              - “{{i.id}}”
              - “{{i.title}}”
              - if `{{i.hasTag}}` “{{i.tag}}”
      - if `{{isFull}}`
        - a
          - “Done 12”
          - svg
- if `{{isCard}}`
  - header
    - a aria-label=“Close”
      - svg
    - “Iris · awaiting review”
    - “1 more needs you”
    - a aria-label=“Open terminal” → IOSTerminal
      - svg
  - component **BotDecisionCard**

## Copy

### Template

- “Back to Bots”
- “Iris”
- “How is the Safari payment button fix going?”
- “Fixed. The delivery card is in the task, waiting on your review.”
- “Worked 6m”
- “#43”
- “index migration needs to touch the production database, your approval required:”
- “Dictation result is in the input; review before sending”
- “0:04”
- “Message Iris”
- “Send”
- “Hold to talk”
- “Release to transcribe; not sent automatically · swipe up to cancel”
- “Iris home”
- “1 task running · cloud”
- “Bot settings”
- “Home”
- “Tasks”
- “Profile”
- “Done 12”
- “Close”
- “Iris · awaiting review”
- “1 more needs you”
- “Open terminal”

### Script (default data and state-switched copy)

- “M”
- “Needs you”
- “Safari payment button unresponsive”
- “Awaiting review”
- “Add index to orders table”
- “Guardrail”
- “In progress”
- “Checkout first screen slow, 1.2s”
- “Coupon stacking rules”
- “Waiting on CI”
- “Planned”
- “Retire legacy payment SDK”
- “Also open a task for the occasional Chrome failure; no rush”
- “Message Iris”
