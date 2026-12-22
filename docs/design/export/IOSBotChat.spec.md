<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bot session (IOSBotChat)

- Source: [IOSBotChat.dc.html](../IOSBotChat.dc.html)
- Source hash: `sha256:49c3b81a05642049`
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
| `sheet` | enum | none / half / full / settings | "none" |
| `voice` | enum | idle / recording / transcribed | "idle" |
| `model` | enum | ready / keyReady / noModel / notFound / signIn / limitReached / keyRejected | "ready" |
| `turn` | enum | normal / modelError / interrupted | "normal" |
| `scroll` | enum | top / scrolled | "top" |
| `failure` | enum | none / incompatible / invalid / missing / offline / connection | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| page=chat, sheet=none, failure=incompatible / invalid / missing / offline / connection | ios | implemented | 0 |
| page=chat, sheet=none / half / full, voice=idle, model=ready, turn=normal, scroll=top, failure=none | ios | implemented | 2 |
| page=chat, sheet=none, voice=recording / transcribed, scroll=top | ios | partial | 1 |
| page=card, scroll=top | ios | partial | 0 |
| page=chat, sheet=none, voice=idle, model=noModel / notFound / signIn / limitReached / keyRejected, scroll=top | ios | implemented | 0 |
| page=chat, sheet=settings, voice=idle, model=ready / keyReady / noModel / signIn / keyRejected, scroll=top | ios | implemented | 0 |
| page=chat, sheet=none, voice=idle, turn=modelError / interrupted, scroll=top | ios | not-started | 0 |
| page=chat / card, scroll=scrolled | ios | partial | 1 |

State screenshots (run `pnpm design:render IOSBotChat` into `docs/design/export/IOSBotChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| page=chat, sheet=none, failure=incompatible | dark | `IOSBotChat/page-chat__sheet-none__failure-incompatible.dark.png` |
| page=chat, sheet=none, failure=incompatible | light | `IOSBotChat/page-chat__sheet-none__failure-incompatible.light.png` |
| page=chat, sheet=none, failure=invalid | dark | `IOSBotChat/page-chat__sheet-none__failure-invalid.dark.png` |
| page=chat, sheet=none, failure=invalid | light | `IOSBotChat/page-chat__sheet-none__failure-invalid.light.png` |
| page=chat, sheet=none, failure=missing | dark | `IOSBotChat/page-chat__sheet-none__failure-missing.dark.png` |
| page=chat, sheet=none, failure=missing | light | `IOSBotChat/page-chat__sheet-none__failure-missing.light.png` |
| page=chat, sheet=none, failure=offline | dark | `IOSBotChat/page-chat__sheet-none__failure-offline.dark.png` |
| page=chat, sheet=none, failure=offline | light | `IOSBotChat/page-chat__sheet-none__failure-offline.light.png` |
| page=chat, sheet=none, failure=connection | dark | `IOSBotChat/page-chat__sheet-none__failure-connection.dark.png` |
| page=chat, sheet=none, failure=connection | light | `IOSBotChat/page-chat__sheet-none__failure-connection.light.png` |
| page=chat, sheet=none, voice=idle, model=ready, turn=normal, scroll=top, failure=none | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__model-ready__turn-normal__scroll-top__failure-none.dark.png` |
| page=chat, sheet=none, voice=idle, model=ready, turn=normal, scroll=top, failure=none | light | `IOSBotChat/page-chat__sheet-none__voice-idle__model-ready__turn-normal__scroll-top__failure-none.light.png` |
| page=chat, sheet=half, voice=idle, model=ready, turn=normal, scroll=top, failure=none | dark | `IOSBotChat/page-chat__sheet-half__voice-idle__model-ready__turn-normal__scroll-top__failure-none.dark.png` |
| page=chat, sheet=half, voice=idle, model=ready, turn=normal, scroll=top, failure=none | light | `IOSBotChat/page-chat__sheet-half__voice-idle__model-ready__turn-normal__scroll-top__failure-none.light.png` |
| page=chat, sheet=full, voice=idle, model=ready, turn=normal, scroll=top, failure=none | dark | `IOSBotChat/page-chat__sheet-full__voice-idle__model-ready__turn-normal__scroll-top__failure-none.dark.png` |
| page=chat, sheet=full, voice=idle, model=ready, turn=normal, scroll=top, failure=none | light | `IOSBotChat/page-chat__sheet-full__voice-idle__model-ready__turn-normal__scroll-top__failure-none.light.png` |
| page=chat, sheet=none, voice=recording, scroll=top | dark | `IOSBotChat/page-chat__sheet-none__voice-recording__scroll-top.dark.png` |
| page=chat, sheet=none, voice=recording, scroll=top | light | `IOSBotChat/page-chat__sheet-none__voice-recording__scroll-top.light.png` |
| page=chat, sheet=none, voice=transcribed, scroll=top | dark | `IOSBotChat/page-chat__sheet-none__voice-transcribed__scroll-top.dark.png` |
| page=chat, sheet=none, voice=transcribed, scroll=top | light | `IOSBotChat/page-chat__sheet-none__voice-transcribed__scroll-top.light.png` |
| page=card, scroll=top | dark | `IOSBotChat/page-card__scroll-top.dark.png` |
| page=card, scroll=top | light | `IOSBotChat/page-card__scroll-top.light.png` |
| page=chat, sheet=none, voice=idle, model=noModel, scroll=top | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__model-noModel__scroll-top.dark.png` |
| page=chat, sheet=none, voice=idle, model=noModel, scroll=top | light | `IOSBotChat/page-chat__sheet-none__voice-idle__model-noModel__scroll-top.light.png` |
| page=chat, sheet=none, voice=idle, model=notFound, scroll=top | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__model-notFound__scroll-top.dark.png` |
| page=chat, sheet=none, voice=idle, model=notFound, scroll=top | light | `IOSBotChat/page-chat__sheet-none__voice-idle__model-notFound__scroll-top.light.png` |
| page=chat, sheet=none, voice=idle, model=signIn, scroll=top | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__model-signIn__scroll-top.dark.png` |
| page=chat, sheet=none, voice=idle, model=signIn, scroll=top | light | `IOSBotChat/page-chat__sheet-none__voice-idle__model-signIn__scroll-top.light.png` |
| page=chat, sheet=none, voice=idle, model=limitReached, scroll=top | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__model-limitReached__scroll-top.dark.png` |
| page=chat, sheet=none, voice=idle, model=limitReached, scroll=top | light | `IOSBotChat/page-chat__sheet-none__voice-idle__model-limitReached__scroll-top.light.png` |
| page=chat, sheet=none, voice=idle, model=keyRejected, scroll=top | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__model-keyRejected__scroll-top.dark.png` |
| page=chat, sheet=none, voice=idle, model=keyRejected, scroll=top | light | `IOSBotChat/page-chat__sheet-none__voice-idle__model-keyRejected__scroll-top.light.png` |
| page=chat, sheet=settings, voice=idle, model=ready, scroll=top | dark | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-ready__scroll-top.dark.png` |
| page=chat, sheet=settings, voice=idle, model=ready, scroll=top | light | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-ready__scroll-top.light.png` |
| page=chat, sheet=settings, voice=idle, model=keyReady, scroll=top | dark | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-keyReady__scroll-top.dark.png` |
| page=chat, sheet=settings, voice=idle, model=keyReady, scroll=top | light | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-keyReady__scroll-top.light.png` |
| page=chat, sheet=settings, voice=idle, model=noModel, scroll=top | dark | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-noModel__scroll-top.dark.png` |
| page=chat, sheet=settings, voice=idle, model=noModel, scroll=top | light | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-noModel__scroll-top.light.png` |
| page=chat, sheet=settings, voice=idle, model=signIn, scroll=top | dark | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-signIn__scroll-top.dark.png` |
| page=chat, sheet=settings, voice=idle, model=signIn, scroll=top | light | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-signIn__scroll-top.light.png` |
| page=chat, sheet=settings, voice=idle, model=keyRejected, scroll=top | dark | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-keyRejected__scroll-top.dark.png` |
| page=chat, sheet=settings, voice=idle, model=keyRejected, scroll=top | light | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-keyRejected__scroll-top.light.png` |
| page=chat, sheet=none, voice=idle, turn=modelError, scroll=top | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__turn-modelError__scroll-top.dark.png` |
| page=chat, sheet=none, voice=idle, turn=modelError, scroll=top | light | `IOSBotChat/page-chat__sheet-none__voice-idle__turn-modelError__scroll-top.light.png` |
| page=chat, sheet=none, voice=idle, turn=interrupted, scroll=top | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__turn-interrupted__scroll-top.dark.png` |
| page=chat, sheet=none, voice=idle, turn=interrupted, scroll=top | light | `IOSBotChat/page-chat__sheet-none__voice-idle__turn-interrupted__scroll-top.light.png` |
| page=chat, scroll=scrolled | dark | `IOSBotChat/page-chat__scroll-scrolled.dark.png` |
| page=chat, scroll=scrolled | light | `IOSBotChat/page-chat__scroll-scrolled.light.png` |
| page=card, scroll=scrolled | dark | `IOSBotChat/page-card__scroll-scrolled.dark.png` |
| page=card, scroll=scrolled | light | `IOSBotChat/page-card__scroll-scrolled.light.png` |

## Shared components

- **BotDecisionCard** (theme={{theme}}, platform=ios, kind=guardrail, state=open)
- **BotDecisionCard** (theme={{theme}}, platform=ios, kind=failed, state=open, cause=model)
- **BotDecisionCard** (theme={{theme}}, platform=ios, kind=failed, state=open, cause=interrupted)
- **BotDecisionCard** (theme={{theme}}, platform=ios, kind=delivery, state=open, preview=ready)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--fg`, `--fg-bot-1`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fg-terminal`, `--fill-key`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-strong`, `--line-control`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-active`, `--status-attention`, `--status-done`, `--status-idle`, `--surface-card`, `--surface-glass`, `--surface-grouped`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{isChat}}`
  - header aria-label=“Bot navigation bar”
    - a aria-label=“Back to Bots” → IOSBotsList
      - svg
      - “Bots”
    - button aria-expanded=“{{sheetOpen}}” type=“button”
      - svg
      - “Iris”
      - if `{{notReady}}`
        - span role=“status” “{{readinessLabel}}”
      - svg
  - “How is the Safari payment button fix going?”
  - p “Fixed. The delivery card is in the task, waiting on your review.”
  - button aria-expanded=“false” type=“button”
    - svg
    - “Worked 6m”
    - svg
  - if `{{turnNormal}}`
    - p
      - “#43”
      - “index migration needs to touch the production database, your approval required:”
    - component **BotDecisionCard**
  - if `{{turnModelError}}`
    - “Draft the 2.14 release notes from the merged PRs”
    - component **BotDecisionCard**
  - if `{{turnInterrupted}}`
    - component **BotDecisionCard**
  - if `{{hasFix}}`
    - section role=“status” aria-label=“{{fix.title}}”
      - “{{fix.title}}”
      - “{{fix.body}}”
      - if `{{fix.hasCommand}}`
        - “{{fix.command}}”
        - button aria-label=“Copy command” type=“button”
          - svg
      - each `{{fix.actions}}` as `a`
        - button type=“button” “{{a.label}}”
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
  - if `{{scrolled}}`
  - if `{{sheetOpen}}`
    - section role=“dialog” aria-label=“Iris home”
      - svg
      - “Iris”
      - “1 task running · cloud”
      - button aria-label=“Bot settings” type=“button”
        - svg
      - if `{{isSettingsSheet}}`
        - section aria-label=“Bot model”
          - h3 “Bot model”
          - if `{{hasPlanLead}}`
            - p “Nothing on the cloud computer can answer yet. Sign in to a coding plan, or add a provider with your API key.”
          - div role=“radiogroup” aria-label=“Bot model”
            - p “Coding plans”
            - each `{{plans}}` as `c`
              - span role=“radio” aria-label=“{{c.name}}” aria-checked=“{{c.on}}”
              - “{{c.name}}”
              - “{{c.status}}”
              - if `{{c.hasAction}}`
                - button type=“button” “{{c.action}}”
            - p “API keys”
            - each `{{keys}}` as `k`
              - span role=“radio” aria-label=“{{k.name}}” aria-checked=“{{k.on}}”
              - span role=“img” aria-label=“{{k.name}}”
                - svg
              - “{{k.name}}”
              - “{{k.status}}”
              - if `{{k.hasAction}}`
                - button type=“button” “{{k.action}}”
              - if `{{k.showPicker}}`
                - button aria-label=“Model” type=“button”
                  - “Model”
                  - “{{k.model}}”
                  - svg
            - button type=“button”
              - svg
              - “Add provider”
          - p “Coding plans checked on the cloud computer just now. API keys stay on that computer. Routines use the same model.”
      - if `{{isHomeSheet}}`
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
- if `{{hasFailure}}`
  - header aria-label=“Bot navigation bar”
    - a aria-label=“Back to Bots” → IOSBotsList
      - svg
      - “Bots”
  - main aria-label=“{{failureTitle}}”
    - h1 “{{failureTitle}}”
    - p “{{failureDescription}}”
    - if `{{canRetry}}`
      - button type=“button” “Try again”
- if `{{isCard}}`
  - header aria-label=“Bot decision navigation bar”
    - a aria-label=“Back to Inbox” → IOSInbox
      - svg
      - “Inbox”
    - “Iris · awaiting review”
    - “1 more needs you”
    - a aria-label=“Open terminal” → IOSTerminal
      - svg
  - component **BotDecisionCard**
  - if `{{scrolled}}`

## Copy

### Template

- “Bot navigation bar”
- “Back to Bots”
- “Bots”
- “Iris”
- “How is the Safari payment button fix going?”
- “Fixed. The delivery card is in the task, waiting on your review.”
- “Worked 6m”
- “#43”
- “index migration needs to touch the production database, your approval required:”
- “Draft the 2.14 release notes from the merged PRs”
- “Copy command”
- “Dictation result is in the input; review before sending”
- “0:04”
- “Message Iris”
- “Send”
- “Hold to talk”
- “Release to transcribe; not sent automatically · swipe up to cancel”
- “Iris home”
- “1 task running · cloud”
- “Bot settings”
- “Bot model”
- “Nothing on the cloud computer can answer yet. Sign in to a coding plan, or add a provider with your API key.”
- “Coding plans”
- “API keys”
- “Model”
- “Add provider”
- “Coding plans checked on the cloud computer just now. API keys stay on that computer. Routines use the same model.”
- “Home”
- “Tasks”
- “Profile”
- “Done 12”
- “Try again”
- “Bot decision navigation bar”
- “Back to Inbox”
- “Inbox”
- “Iris · awaiting review”
- “1 more needs you”
- “Open terminal”

### Script (default data and state-switched copy)

- “Bot conversation is incompatible”
- “Update Sigo on this device and the Computer that hosts this Bot, then try again.”
- “Could not read the Bot conversation”
- “Sigo received conversation data in an unexpected format.”
- “Bot is no longer available”
- “This Bot could not be found on its Computer.”
- “Offline conversation unavailable”
- “Connect to the Computer that hosts this Bot to load its conversation.”
- “Could not connect to the Bot”
- “Check the connection to the Computer that hosts this Bot and try again.”
- “Ready”
- “No model”
- “Not found”
- “Sign in required”
- “Limit reached”
- “Key rejected”
- “Other model”
- “Iris has no model yet”
- “Nothing on the cloud computer can answer yet. Sign in to a coding plan, or add a provider.”
- “Open model settings”
- “Codex is not installed”
- “Install it on the cloud computer. Sigo notices on its own.”
- “npm install -g @openai/codex”
- “Install guide”
- “Codex needs you to sign in”
- “Sign in opens a terminal on the cloud computer running codex login.”
- “Sign in”
- “Codex limit reached until 14:30”
- “Wait until your plan resets, or switch Iris to another model now.”
- “Choose another model”
- “Anthropic rejected Iris’s API key”
- “The key may have been revoked or expired.”
- “Replace key”
- “Limit reached · resets 14:30”
- “Claude Code”
- “Codex”
- “Antigravity”
- “M-0.00143743 24L9.56656 -1.90735e-06H15.0546L24.6226 24H19.2626L17.3106 18.96H7.29456L5.34256 24H-0.00143743ZM9.02256 14.496H15.5826L12.3026 6.064L9.02256 14.496ZM29.0386 24L19.4706 -1.90735e-06H24.7186L34.2866 24H29.0386Z”
- “Anthropic”
- “Key rejected · ••••4f2a”
- “API key ••••4f2a · verified Dec 12”
- “Claude Sonnet 5.5”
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
