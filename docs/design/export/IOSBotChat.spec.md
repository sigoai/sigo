<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Bot session (IOSBotChat)

- Source: [IOSBotChat.dc.html](../IOSBotChat.dc.html)
- Source hash: `sha256:5ae5f5324c5b3ab7`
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
| `model` | enum | ready / noModel / notFound / signIn / limitReached / keyRejected | "ready" |
| `turn` | enum | normal / modelError / interrupted | "normal" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| page=chat, sheet=none / half / full, voice=idle, model=ready, turn=normal | ios | implemented | 0 |
| page=chat, sheet=none, voice=recording / transcribed | ios | partial | 0 |
| page=card | ios | implemented | 0 |
| page=chat, sheet=none, voice=idle, model=noModel / notFound / signIn / limitReached / keyRejected | ios | implemented | 2 |
| page=chat, sheet=settings, voice=idle, model=ready / noModel / signIn / keyRejected | ios | implemented | 0 |
| page=chat, sheet=none, voice=idle, turn=modelError / interrupted | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSBotChat` into `docs/design/export/IOSBotChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| page=chat, sheet=none, voice=idle, model=ready, turn=normal | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__model-ready__turn-normal.dark.png` |
| page=chat, sheet=none, voice=idle, model=ready, turn=normal | light | `IOSBotChat/page-chat__sheet-none__voice-idle__model-ready__turn-normal.light.png` |
| page=chat, sheet=half, voice=idle, model=ready, turn=normal | dark | `IOSBotChat/page-chat__sheet-half__voice-idle__model-ready__turn-normal.dark.png` |
| page=chat, sheet=half, voice=idle, model=ready, turn=normal | light | `IOSBotChat/page-chat__sheet-half__voice-idle__model-ready__turn-normal.light.png` |
| page=chat, sheet=full, voice=idle, model=ready, turn=normal | dark | `IOSBotChat/page-chat__sheet-full__voice-idle__model-ready__turn-normal.dark.png` |
| page=chat, sheet=full, voice=idle, model=ready, turn=normal | light | `IOSBotChat/page-chat__sheet-full__voice-idle__model-ready__turn-normal.light.png` |
| page=chat, sheet=none, voice=recording | dark | `IOSBotChat/page-chat__sheet-none__voice-recording.dark.png` |
| page=chat, sheet=none, voice=recording | light | `IOSBotChat/page-chat__sheet-none__voice-recording.light.png` |
| page=chat, sheet=none, voice=transcribed | dark | `IOSBotChat/page-chat__sheet-none__voice-transcribed.dark.png` |
| page=chat, sheet=none, voice=transcribed | light | `IOSBotChat/page-chat__sheet-none__voice-transcribed.light.png` |
| page=card | dark | `IOSBotChat/page-card.dark.png` |
| page=card | light | `IOSBotChat/page-card.light.png` |
| page=chat, sheet=none, voice=idle, model=noModel | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__model-noModel.dark.png` |
| page=chat, sheet=none, voice=idle, model=noModel | light | `IOSBotChat/page-chat__sheet-none__voice-idle__model-noModel.light.png` |
| page=chat, sheet=none, voice=idle, model=notFound | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__model-notFound.dark.png` |
| page=chat, sheet=none, voice=idle, model=notFound | light | `IOSBotChat/page-chat__sheet-none__voice-idle__model-notFound.light.png` |
| page=chat, sheet=none, voice=idle, model=signIn | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__model-signIn.dark.png` |
| page=chat, sheet=none, voice=idle, model=signIn | light | `IOSBotChat/page-chat__sheet-none__voice-idle__model-signIn.light.png` |
| page=chat, sheet=none, voice=idle, model=limitReached | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__model-limitReached.dark.png` |
| page=chat, sheet=none, voice=idle, model=limitReached | light | `IOSBotChat/page-chat__sheet-none__voice-idle__model-limitReached.light.png` |
| page=chat, sheet=none, voice=idle, model=keyRejected | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__model-keyRejected.dark.png` |
| page=chat, sheet=none, voice=idle, model=keyRejected | light | `IOSBotChat/page-chat__sheet-none__voice-idle__model-keyRejected.light.png` |
| page=chat, sheet=settings, voice=idle, model=ready | dark | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-ready.dark.png` |
| page=chat, sheet=settings, voice=idle, model=ready | light | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-ready.light.png` |
| page=chat, sheet=settings, voice=idle, model=noModel | dark | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-noModel.dark.png` |
| page=chat, sheet=settings, voice=idle, model=noModel | light | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-noModel.light.png` |
| page=chat, sheet=settings, voice=idle, model=signIn | dark | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-signIn.dark.png` |
| page=chat, sheet=settings, voice=idle, model=signIn | light | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-signIn.light.png` |
| page=chat, sheet=settings, voice=idle, model=keyRejected | dark | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-keyRejected.dark.png` |
| page=chat, sheet=settings, voice=idle, model=keyRejected | light | `IOSBotChat/page-chat__sheet-settings__voice-idle__model-keyRejected.light.png` |
| page=chat, sheet=none, voice=idle, turn=modelError | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__turn-modelError.dark.png` |
| page=chat, sheet=none, voice=idle, turn=modelError | light | `IOSBotChat/page-chat__sheet-none__voice-idle__turn-modelError.light.png` |
| page=chat, sheet=none, voice=idle, turn=interrupted | dark | `IOSBotChat/page-chat__sheet-none__voice-idle__turn-interrupted.dark.png` |
| page=chat, sheet=none, voice=idle, turn=interrupted | light | `IOSBotChat/page-chat__sheet-none__voice-idle__turn-interrupted.light.png` |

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
  - header
    - a aria-label=“Back to Bots” → IOSBotsList
      - svg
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
          - div role=“radiogroup” aria-label=“Bot model type”
            - each `{{modes}}` as `m`
              - button role=“radio” aria-checked=“{{m.on}}” type=“button” “{{m.label}}”
          - if `{{hasPlanLead}}`
            - p “No coding plan is ready on the cloud computer yet. Sign in to one below, or use an API key.”
          - if `{{isPlanMode}}`
            - div role=“radiogroup” aria-label=“Coding plan”
              - each `{{plans}}` as `c`
                - span role=“radio” aria-label=“{{c.name}}” aria-checked=“{{c.on}}”
                - “{{c.name}}”
                - “{{c.status}}”
                - if `{{c.hasAction}}`
                  - button type=“button” “{{c.action}}”
          - if `{{isKeyMode}}`
            - “Anthropic”
            - “claude-sonnet-4-5 · sk-ant-…4f2a”
            - “Key rejected”
            - button type=“button” “Replace key”
          - p “Checked on the cloud computer just now. Routines use the same model.”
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
- “Bot model type”
- “No coding plan is ready on the cloud computer yet. Sign in to one below, or use an API key.”
- “Coding plan”
- “Anthropic”
- “claude-sonnet-4-5 · sk-ant-…4f2a”
- “Key rejected”
- “Replace key”
- “Checked on the cloud computer just now. Routines use the same model.”
- “Home”
- “Tasks”
- “Profile”
- “Done 12”
- “Close”
- “Iris · awaiting review”
- “1 more needs you”
- “Open terminal”

### Script (default data and state-switched copy)

- “Ready”
- “No model”
- “Not found”
- “Sign in required”
- “Limit reached”
- “Key rejected”
- “Other model”
- “Iris has no model yet”
- “No coding plan is ready on the cloud computer. Sign in to one, or add an API key.”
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
- “Coding plan”
- “API key”
- “Custom endpoint”
- “Also open a task for the occasional Chrome failure; no rush”
- “Message Iris”
