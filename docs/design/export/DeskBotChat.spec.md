<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot session (DeskBotChat)

- Source: [DeskBotChat.dc.html](../DeskBotChat.dc.html)
- Source hash: `sha256:b0c62094a5d2d9ba`
- Page title: Desktop · Bot session
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `panel` | enum | closed / tasks / materials / settings | "closed" |
| `env` | enum | online / localOffline / quotaExhausted | "online" |
| `model` | enum | ready / keyReady / noModel / notFound / signIn / limitReached / keyRejected | "ready" |
| `turn` | enum | normal / modelError / interrupted | "normal" |
| `failure` | enum | none / incompatible / invalid / missing / offline / connection | "none" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, panel=closed, failure=incompatible / invalid / missing / connection | desktop | implemented | 0 |
| platform=desktop, panel=closed, failure=offline | desktop | implemented | 0 |
| platform=web, panel=closed, failure=incompatible / invalid / missing / offline / connection | web | implemented | 0 |
| platform=desktop, panel=closed / tasks / materials, env=online, model=ready, turn=normal, failure=none | desktop | implemented | 2 |
| platform=desktop, panel=closed, env=localOffline / quotaExhausted | desktop | implemented | 0 |
| platform=web, panel=tasks, env=online | web | implemented | 2 |
| platform=desktop, panel=closed, env=online, model=noModel / notFound / signIn / limitReached / keyRejected | desktop | implemented | 0 |
| platform=desktop, panel=settings, env=online, model=ready / keyReady / noModel / notFound / signIn / limitReached / keyRejected | desktop | implemented | 3 |
| platform=desktop, panel=closed, env=online, turn=modelError / interrupted | desktop | not-started | 0 |
| platform=web, panel=settings, env=online, model=signIn | web | implemented | 3 |

State screenshots (run `pnpm design:render DeskBotChat` into `docs/design/export/DeskBotChat/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, panel=closed, failure=incompatible | dark | `DeskBotChat/platform-desktop__panel-closed__failure-incompatible.dark.png` |
| platform=desktop, panel=closed, failure=incompatible | light | `DeskBotChat/platform-desktop__panel-closed__failure-incompatible.light.png` |
| platform=desktop, panel=closed, failure=invalid | dark | `DeskBotChat/platform-desktop__panel-closed__failure-invalid.dark.png` |
| platform=desktop, panel=closed, failure=invalid | light | `DeskBotChat/platform-desktop__panel-closed__failure-invalid.light.png` |
| platform=desktop, panel=closed, failure=missing | dark | `DeskBotChat/platform-desktop__panel-closed__failure-missing.dark.png` |
| platform=desktop, panel=closed, failure=missing | light | `DeskBotChat/platform-desktop__panel-closed__failure-missing.light.png` |
| platform=desktop, panel=closed, failure=connection | dark | `DeskBotChat/platform-desktop__panel-closed__failure-connection.dark.png` |
| platform=desktop, panel=closed, failure=connection | light | `DeskBotChat/platform-desktop__panel-closed__failure-connection.light.png` |
| platform=desktop, panel=closed, failure=offline | dark | `DeskBotChat/platform-desktop__panel-closed__failure-offline.dark.png` |
| platform=desktop, panel=closed, failure=offline | light | `DeskBotChat/platform-desktop__panel-closed__failure-offline.light.png` |
| platform=web, panel=closed, failure=incompatible | dark | `DeskBotChat/platform-web__panel-closed__failure-incompatible.dark.png` |
| platform=web, panel=closed, failure=incompatible | light | `DeskBotChat/platform-web__panel-closed__failure-incompatible.light.png` |
| platform=web, panel=closed, failure=invalid | dark | `DeskBotChat/platform-web__panel-closed__failure-invalid.dark.png` |
| platform=web, panel=closed, failure=invalid | light | `DeskBotChat/platform-web__panel-closed__failure-invalid.light.png` |
| platform=web, panel=closed, failure=missing | dark | `DeskBotChat/platform-web__panel-closed__failure-missing.dark.png` |
| platform=web, panel=closed, failure=missing | light | `DeskBotChat/platform-web__panel-closed__failure-missing.light.png` |
| platform=web, panel=closed, failure=offline | dark | `DeskBotChat/platform-web__panel-closed__failure-offline.dark.png` |
| platform=web, panel=closed, failure=offline | light | `DeskBotChat/platform-web__panel-closed__failure-offline.light.png` |
| platform=web, panel=closed, failure=connection | dark | `DeskBotChat/platform-web__panel-closed__failure-connection.dark.png` |
| platform=web, panel=closed, failure=connection | light | `DeskBotChat/platform-web__panel-closed__failure-connection.light.png` |
| platform=desktop, panel=closed, env=online, model=ready, turn=normal, failure=none | dark | `DeskBotChat/platform-desktop__panel-closed__env-online__model-ready__turn-normal__failure-none.dark.png` |
| platform=desktop, panel=closed, env=online, model=ready, turn=normal, failure=none | light | `DeskBotChat/platform-desktop__panel-closed__env-online__model-ready__turn-normal__failure-none.light.png` |
| platform=desktop, panel=tasks, env=online, model=ready, turn=normal, failure=none | dark | `DeskBotChat/platform-desktop__panel-tasks__env-online__model-ready__turn-normal__failure-none.dark.png` |
| platform=desktop, panel=tasks, env=online, model=ready, turn=normal, failure=none | light | `DeskBotChat/platform-desktop__panel-tasks__env-online__model-ready__turn-normal__failure-none.light.png` |
| platform=desktop, panel=materials, env=online, model=ready, turn=normal, failure=none | dark | `DeskBotChat/platform-desktop__panel-materials__env-online__model-ready__turn-normal__failure-none.dark.png` |
| platform=desktop, panel=materials, env=online, model=ready, turn=normal, failure=none | light | `DeskBotChat/platform-desktop__panel-materials__env-online__model-ready__turn-normal__failure-none.light.png` |
| platform=desktop, panel=closed, env=localOffline | dark | `DeskBotChat/platform-desktop__panel-closed__env-localOffline.dark.png` |
| platform=desktop, panel=closed, env=localOffline | light | `DeskBotChat/platform-desktop__panel-closed__env-localOffline.light.png` |
| platform=desktop, panel=closed, env=quotaExhausted | dark | `DeskBotChat/platform-desktop__panel-closed__env-quotaExhausted.dark.png` |
| platform=desktop, panel=closed, env=quotaExhausted | light | `DeskBotChat/platform-desktop__panel-closed__env-quotaExhausted.light.png` |
| platform=web, panel=tasks, env=online | dark | `DeskBotChat/platform-web__panel-tasks__env-online.dark.png` |
| platform=web, panel=tasks, env=online | light | `DeskBotChat/platform-web__panel-tasks__env-online.light.png` |
| platform=desktop, panel=closed, env=online, model=noModel | dark | `DeskBotChat/platform-desktop__panel-closed__env-online__model-noModel.dark.png` |
| platform=desktop, panel=closed, env=online, model=noModel | light | `DeskBotChat/platform-desktop__panel-closed__env-online__model-noModel.light.png` |
| platform=desktop, panel=closed, env=online, model=notFound | dark | `DeskBotChat/platform-desktop__panel-closed__env-online__model-notFound.dark.png` |
| platform=desktop, panel=closed, env=online, model=notFound | light | `DeskBotChat/platform-desktop__panel-closed__env-online__model-notFound.light.png` |
| platform=desktop, panel=closed, env=online, model=signIn | dark | `DeskBotChat/platform-desktop__panel-closed__env-online__model-signIn.dark.png` |
| platform=desktop, panel=closed, env=online, model=signIn | light | `DeskBotChat/platform-desktop__panel-closed__env-online__model-signIn.light.png` |
| platform=desktop, panel=closed, env=online, model=limitReached | dark | `DeskBotChat/platform-desktop__panel-closed__env-online__model-limitReached.dark.png` |
| platform=desktop, panel=closed, env=online, model=limitReached | light | `DeskBotChat/platform-desktop__panel-closed__env-online__model-limitReached.light.png` |
| platform=desktop, panel=closed, env=online, model=keyRejected | dark | `DeskBotChat/platform-desktop__panel-closed__env-online__model-keyRejected.dark.png` |
| platform=desktop, panel=closed, env=online, model=keyRejected | light | `DeskBotChat/platform-desktop__panel-closed__env-online__model-keyRejected.light.png` |
| platform=desktop, panel=settings, env=online, model=ready | dark | `DeskBotChat/platform-desktop__panel-settings__env-online__model-ready.dark.png` |
| platform=desktop, panel=settings, env=online, model=ready | light | `DeskBotChat/platform-desktop__panel-settings__env-online__model-ready.light.png` |
| platform=desktop, panel=settings, env=online, model=keyReady | dark | `DeskBotChat/platform-desktop__panel-settings__env-online__model-keyReady.dark.png` |
| platform=desktop, panel=settings, env=online, model=keyReady | light | `DeskBotChat/platform-desktop__panel-settings__env-online__model-keyReady.light.png` |
| platform=desktop, panel=settings, env=online, model=noModel | dark | `DeskBotChat/platform-desktop__panel-settings__env-online__model-noModel.dark.png` |
| platform=desktop, panel=settings, env=online, model=noModel | light | `DeskBotChat/platform-desktop__panel-settings__env-online__model-noModel.light.png` |
| platform=desktop, panel=settings, env=online, model=notFound | dark | `DeskBotChat/platform-desktop__panel-settings__env-online__model-notFound.dark.png` |
| platform=desktop, panel=settings, env=online, model=notFound | light | `DeskBotChat/platform-desktop__panel-settings__env-online__model-notFound.light.png` |
| platform=desktop, panel=settings, env=online, model=signIn | dark | `DeskBotChat/platform-desktop__panel-settings__env-online__model-signIn.dark.png` |
| platform=desktop, panel=settings, env=online, model=signIn | light | `DeskBotChat/platform-desktop__panel-settings__env-online__model-signIn.light.png` |
| platform=desktop, panel=settings, env=online, model=limitReached | dark | `DeskBotChat/platform-desktop__panel-settings__env-online__model-limitReached.dark.png` |
| platform=desktop, panel=settings, env=online, model=limitReached | light | `DeskBotChat/platform-desktop__panel-settings__env-online__model-limitReached.light.png` |
| platform=desktop, panel=settings, env=online, model=keyRejected | dark | `DeskBotChat/platform-desktop__panel-settings__env-online__model-keyRejected.dark.png` |
| platform=desktop, panel=settings, env=online, model=keyRejected | light | `DeskBotChat/platform-desktop__panel-settings__env-online__model-keyRejected.light.png` |
| platform=desktop, panel=closed, env=online, turn=modelError | dark | `DeskBotChat/platform-desktop__panel-closed__env-online__turn-modelError.dark.png` |
| platform=desktop, panel=closed, env=online, turn=modelError | light | `DeskBotChat/platform-desktop__panel-closed__env-online__turn-modelError.light.png` |
| platform=desktop, panel=closed, env=online, turn=interrupted | dark | `DeskBotChat/platform-desktop__panel-closed__env-online__turn-interrupted.dark.png` |
| platform=desktop, panel=closed, env=online, turn=interrupted | light | `DeskBotChat/platform-desktop__panel-closed__env-online__turn-interrupted.light.png` |
| platform=web, panel=settings, env=online, model=signIn | dark | `DeskBotChat/platform-web__panel-settings__env-online__model-signIn.dark.png` |
| platform=web, panel=settings, env=online, model=signIn | light | `DeskBotChat/platform-web__panel-settings__env-online__model-signIn.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots={{shellBots}}, bot-selected=Iris)
- **BotDecisionCard** (theme={{theme}}, platform=desk, kind=delivery, state=open, preview=ready, task-id=ZIO-41)
- **BotDecisionCard** (theme={{theme}}, platform=desk, kind=guardrail, state=open)
- **BotDecisionCard** (theme={{theme}}, platform=desk, kind=failed, state=open, cause=model)
- **BotDecisionCard** (theme={{theme}}, platform=desk, kind=failed, state=open, cause=interrupted)

## Token

`--accent`, `--danger`, `--elevation-rest`, `--fg`, `--fg-bot-1`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--status-active`, `--status-attention`, `--status-done`, `--status-idle`, `--surface-canvas`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-group`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{showConversation}}`
  - button aria-label=“{{rightRailToggleLabel}}” aria-pressed=“{{panelOpen}}” type=“button” title=“Bot home ⌥⌘B”
    - svg
  - main aria-label=“Iris session”
    - header
      - button aria-expanded=“{{panelOpen}}” type=“button”
        - svg
        - “Iris”
        - “{{pillNote}}”
        - if `{{notReady}}`
          - span role=“status” “{{readinessLabel}}”
    - “Linear ENG-212: the pay button in Safari does nothing when clicked; please fix.”
    - p
      - “Got it, created task”
      - “ZIO-41”
      - “. Reproducing first, then fixing, and I will send the evidence with the fix.”
    - p “Fixed. Root cause: Safari click delay; switched to pointerup. The VoiceOver check has no automation, so please take a look.”
    - component **BotDecisionCard**
    - button aria-expanded=“false” type=“button”
      - “Worked 6m”
      - svg
    - if `{{turnNormal}}`
      - p
        - “Also,”
        - “ZIO-43”
        - “index migration touches the production database, so your approval is needed under the guardrail:”
      - component **BotDecisionCard**
    - if `{{turnModelError}}`
      - “Draft the 2.14 release notes from the merged PRs”
      - component **BotDecisionCard**
    - if `{{turnInterrupted}}`
      - component **BotDecisionCard**
    - if `{{isOffline}}`
      - div role=“status”
        - “MacBook offline · 2 events queued; resumes when back online”
        - button type=“button” “Move to cloud”
    - if `{{isLocked}}`
      - section aria-label=“Iris paused”
        - svg
        - “Today’s cloud computer time is used up; Iris paused”
        - “New events are queued and resume at 8:00, or move Iris to this Mac now. History, tasks, delivery evidence and terminals stay viewable.”
        - button type=“button” “View plan”
        - button type=“button” “Move back to local”
    - if `{{hasFix}}`
      - section role=“status” aria-label=“{{fix.title}}”
        - svg
        - “{{fix.title}}”
        - “{{fix.body}}”
        - if `{{fix.hasCommand}}`
          - “{{fix.command}}”
          - button aria-label=“Copy command” type=“button”
            - svg
        - if `{{fix.hasNote}}` “{{fix.note}}”
        - each `{{fix.actions}}` as `a`
          - button type=“button” “{{a.label}}”
    - if `{{hasInput}}`
      - button aria-label=“Message actions” type=“button”
        - svg
      - label
        - “Message Iris”
        - textarea placeholder=“Assign work, ask a follow-up, or say a settings change”
      - button aria-label=“Send” type=“button”
        - svg
  - if `{{hasPanel}}`
    - aside aria-label=“Iris home”
      - if `{{isHome}}`
        - button aria-label=“Bot settings” type=“button”
          - svg
      - if `{{isSettings}}`
        - button aria-label=“Back to Home” type=“button”
          - svg
        - h2 “Settings”
        - button aria-label=“More actions for Iris” type=“button”
          - svg
      - if `{{isHome}}`
        - svg
        - p “Iris”
        - “{{homeStatus}}”
        - if `{{hasUsageHint}}` “12 min of cloud computer left today”
        - div role=“tablist” aria-label=“Home”
          - each `{{tabs}}` as `t`
            - button role=“tab” aria-selected=“{{t.selected}}” type=“button” “{{t.label}}”
      - if `{{isSettings}}`
        - section aria-label=“Model”
          - h3 “Model”
          - if `{{hasPlanLead}}`
            - p “Nothing on the cloud computer can answer yet. Choose a provider: sign in to a coding plan or add an API key.”
          - “Provider”
          - “{{prov.sub}}”
          - if `{{prov.hasAction}}`
            - button type=“button” “{{prov.action}}”
          - button aria-label=“Provider: {{prov.name}}” type=“button”
            - if `{{prov.hasMark}}`
              - svg
            - “{{prov.name}}”
            - svg
          - “Model”
          - “{{prov.modelSub}}”
          - button aria-label=“Model: {{prov.model}}” type=“button”
            - “{{prov.model}}”
            - svg
          - “Thinking”
          - “{{prov.thinkingSub}}”
          - button aria-label=“Thinking: {{prov.thinking}}” type=“button”
            - “{{prov.thinking}}”
            - svg
          - p “{{modelFootnote}}”
        - section aria-label=“Autonomy”
          - h3 “Autonomy”
          - “Delegated answers”
          - button aria-label=“Delegated-answer level” type=“button”
            - “Routine questions”
            - svg
          - p “Answers routine engineering prompts for you; asks you on product choices.”
          - a
            - “Guardrails”
            - “Always need your approval”
            - “4 active”
            - svg
        - section aria-label=“Triggers and automations”
          - h3 “Triggers and automations”
          - button type=“button” “Add routine”
          - p “Wake Iris on a schedule, condition, or webhook.”
          - “Check Sentry for new errors”
          - “Weekdays at 09:00”
          - button aria-label=“More actions for Check Sentry for new errors” type=“button”
            - svg
          - button role=“switch” aria-label=“Check Sentry for new errors” aria-checked=“true” type=“button”
          - “Mute routine notifications”
          - “Results still appear in the conversation”
          - button role=“switch” aria-label=“Mute routine notifications” aria-checked=“false” type=“button”
        - section aria-label=“Connected services”
          - h3 “Connected services”
          - p “Stored encrypted on the cloud computer.”
          - each `{{services}}` as `s`
            - span role=“img” aria-label=“{{s.name}}”
              - svg
            - “{{s.name}}”
            - if `{{s.connected}}`
            - “{{s.sub}}”
            - if `{{s.connected}}`
              - svg
            - if `{{s.offer}}`
              - button type=“button” “Connect”
        - section aria-label=“Advanced”
          - h3 “Advanced”
          - “Remote MCP servers”
          - “None yet”
          - button type=“button” “Add server”
          - “Runs on”
          - “Cloud computer”
          - button type=“button” “Move…”
      - if `{{isTasks}}`
        - each `{{taskGroups}}` as `g`
          - section aria-label=“{{g.label}}”
            - h3
              - “{{g.label}}”
              - “{{g.count}}”
            - each `{{g.items}}` as `i`
              - a
                - if `{{i.needs}}`
                  - svg
                - if `{{i.work}}`
                - if `{{i.wait}}`
                  - svg
                - if `{{i.plan}}`
                  - svg
                - “{{i.id}}”
                - “{{i.title}}”
                - if `{{i.hasTag}}` “{{i.tag}}”
        - a
          - svg
          - “Done 12”
          - svg
      - if `{{isMaterials}}`
        - section aria-label=“Delivery evidence”
          - h3 “Delivery evidence”
          - each `{{deliverables}}` as `d`
            - a
              - if `{{d.isPr}}`
                - svg
              - if `{{d.isShot}}`
                - svg
              - if `{{d.isPreview}}`
                - svg
              - “{{d.title}}”
              - “{{d.meta}}”
        - section aria-label=“Rules and memory”
          - h3 “Rules and memory”
          - each `{{docs}}` as `f`
            - a
              - svg
              - “{{f.name}}”
              - “{{f.meta}}”
- if `{{hasFailure}}`
  - main aria-label=“{{failureTitle}}”
    - h1 “{{failureTitle}}”
    - p “{{failureDescription}}”
    - if `{{canRetry}}`
      - button type=“button” “Try again”
    - a → DeskShell “Back to workbench”

## Copy

### Template

- “Bot home ⌥⌘B”
- “Iris session”
- “Iris”
- “Linear ENG-212: the pay button in Safari does nothing when clicked; please fix.”
- “Got it, created task”
- “ZIO-41”
- “. Reproducing first, then fixing, and I will send the evidence with the fix.”
- “Fixed. Root cause: Safari click delay; switched to pointerup. The VoiceOver check has no automation, so please take a look.”
- “Worked 6m”
- “Also,”
- “ZIO-43”
- “index migration touches the production database, so your approval is needed under the guardrail:”
- “Draft the 2.14 release notes from the merged PRs”
- “MacBook offline · 2 events queued; resumes when back online”
- “Move to cloud”
- “Iris paused”
- “Today’s cloud computer time is used up; Iris paused”
- “New events are queued and resume at 8:00, or move Iris to this Mac now. History, tasks, delivery evidence and terminals stay viewable.”
- “View plan”
- “Move back to local”
- “Copy command”
- “Message actions”
- “Message Iris”
- “Assign work, ask a follow-up, or say a settings change”
- “Send”
- “Iris home”
- “Bot settings”
- “Back to Home”
- “Settings”
- “More actions for Iris”
- “12 min of cloud computer left today”
- “Home”
- “Model”
- “Nothing on the cloud computer can answer yet. Choose a provider: sign in to a coding plan or add an API key.”
- “Provider”
- “Provider: {{prov.name}}”
- “Model: {{prov.model}}”
- “Thinking”
- “Thinking: {{prov.thinking}}”
- “Autonomy”
- “Delegated answers”
- “Delegated-answer level”
- “Routine questions”
- “Answers routine engineering prompts for you; asks you on product choices.”
- “Guardrails”
- “Always need your approval”
- “4 active”
- “Triggers and automations”
- “Add routine”
- “Wake Iris on a schedule, condition, or webhook.”
- “Check Sentry for new errors”
- “Weekdays at 09:00”
- “More actions for Check Sentry for new errors”
- “Mute routine notifications”
- “Results still appear in the conversation”
- “Connected services”
- “Stored encrypted on the cloud computer.”
- “Connect”
- “Advanced”
- “Remote MCP servers”
- “None yet”
- “Add server”
- “Runs on”
- “Cloud computer”
- “Move…”
- “Done 12”
- “Delivery evidence”
- “Rules and memory”
- “Try again”
- “Back to workbench”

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
- “M”
- “Ready”
- “No model”
- “Not found”
- “Sign in required”
- “Limit reached”
- “Key rejected”
- “Choose another model”
- “Iris has no model yet”
- “Nothing on the cloud computer can answer yet. Sign in to a coding plan, or add a provider with your API key, and Iris can answer.”
- “Open model settings”
- “Codex is not installed on the cloud computer”
- “Install it, then come back. Sigo notices on its own; there is nothing to rescan.”
- “npm install -g @openai/codex”
- “Install guide”
- “Codex needs you to sign in”
- “Sign in opens a terminal on the cloud computer running codex login. Iris is ready as soon as it finishes.”
- “Sign in”
- “Codex limit reached until 14:30”
- “Your Codex plan resets at 14:30. Wait until then, or switch Iris to another model now.”
- “Resets at 14:30”
- “Anthropic rejected Iris’s API key”
- “The key may have been revoked or expired. Replace it to keep going.”
- “Replace key”
- “M0 24L9.567 0h5.488l9.568 24h-5.36l-1.952-5.04H7.295L5.343 24H0Zm9.023-9.504h6.56L12.303 6.064l-3.28 8.432ZM29.039 24L19.471 0h5.248l9.568 24h-5.248Z”
- “M75.91 73.628V62.232c0-.96.36-1.68 1.199-2.16l22.912-13.194c3.119-1.8 6.838-2.639 10.676-2.639 14.394 0 23.511 11.157 23.511 23.032 0 .839 0 1.799-.12 2.758l-23.752-13.914c-1.439-.84-2.879-.84-4.318 0L75.91 73.627Zm53.499 44.383v-27.23c0-1.68-.72-2.88-2.159-3.719L97.142 69.55l9.836-5.638c.839-.48 1.559-.48 2.399 0l22.912 13.195c6.598 3.839 11.035 11.995 11.035 19.912 0 9.116-5.397 17.513-13.915 20.992v.001Zm-60.577-23.99-9.836-5.758c-.84-.48-1.2-1.2-1.2-2.16v-26.39c0-12.834 9.837-22.55 23.152-22.55 5.039 0 9.716 1.679 13.676 4.678L70.993 55.516c-1.44.84-2.16 2.039-2.16 3.719v34.787-.002Zm21.173 12.234L75.91 98.339V81.546l14.095-7.917 14.094 7.917v16.793l-14.094 7.916Zm9.056 36.467c-5.038 0-9.716-1.68-13.675-4.678l23.631-13.676c1.439-.839 2.159-2.038 2.159-3.718V85.863l9.956 5.757c.84.48 1.2 1.2 1.2 2.16v26.389c0 12.835-9.957 22.552-23.27 22.552v.001Zm-28.43-26.75L47.72 102.778c-6.599-3.84-11.036-11.996-11.036-19.913 0-9.236 5.518-17.513 14.034-20.992v27.35c0 1.68.72 2.879 2.16 3.718l29.989 17.393-9.837 5.638c-.84.48-1.56.48-2.399 0Zm-1.318 19.673c-13.555 0-23.512-10.196-23.512-22.792 0-.959.12-1.919.24-2.879l23.63 13.675c1.44.84 2.88.84 4.32 0l30.108-17.392v11.395c0 .96-.361 1.68-1.2 2.16l-22.912 13.194c-3.119 1.8-6.837 2.639-10.675 2.639Zm29.748 14.274c14.515 0 26.63-10.316 29.39-23.991 13.434-3.479 22.071-16.074 22.071-28.91 0-8.396-3.598-16.553-10.076-22.43.6-2.52.96-5.039.96-7.557 0-17.153-13.915-29.99-29.989-29.99-3.239 0-6.358.48-9.477 1.56-5.398-5.278-12.835-8.637-20.992-8.637-14.515 0-26.63 10.316-29.39 23.991-13.434 3.48-22.07 16.074-22.07 28.91 0 8.396 3.598 16.553 10.075 22.431-.6 2.519-.96 5.038-.96 7.556 0 17.154 13.915 29.989 29.99 29.989 3.238 0 6.357-.479 9.476-1.559 5.397 5.278 12.835 8.637 20.992 8.637Z”
- “Choose…”
- “Anthropic”
- “Codex”
- “Coding plan · Ready”
- “API key ••••4f2a · Ready”
- “Not found on the cloud computer”
- “Limit reached · resets 14:30”
- “Claude Sonnet 5.5”
- “Default”
- “Choose a ready provider first”
- “Recommended”
- “Whatever Codex is set to”
- “Medium”
- “Balanced speed and care”
- “M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12”
- “M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z”
- “M13.91 2.505c-.873-1.448-2.972-1.448-3.844 0L6.904 7.92a15.478 15.478 0 0 1 8.53 12.811h-2.221A13.301 13.301 0 0 0 5.784 9.814l-2.926 5.06a7.65 7.65 0 0 1 4.435 5.848H2.194a.365.365 0 0 1-.298-.534l1.413-2.402a5.16 5.16 0 0 0-1.614-.913L.296 19.275a2.182 2.182 0 0 0 .812 2.999 2.24 2.24 0 0 0 1.086.288h6.983a9.322 9.322 0 0 0-3.845-8.318l1.11-1.922a11.47 11.47 0 0 1 4.95 10.24h5.915a17.242 17.242 0 0 0-7.885-15.28l2.244-3.845a.37.37 0 0 1 .504-.13c.255.14 9.75 16.708 9.928 16.9a.365.365 0 0 1-.327.543h-2.287c.029.612.029 1.223 0 1.831h2.297a2.206 2.206 0 0 0 1.922-3.31Z”
- “M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52Zm1.271 0a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313ZM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834Zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312Zm10.122 2.521a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834Zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312Zm-2.523 10.122a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52Zm0-1.268a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.527 2.527 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313Z”
- “GitHub”
- “Linear”
- “Zio”
- “Sentry”
- “Slack”
- “· Read and write”
- “Not connected”
- “MacBook offline · 2 events queued”
- “Paused · cloud time used up today”
- “Hide Bot home”
- “Show Bot home”
- “Local · offline”
- “Cloud computer · paused”
- “Cloud computer”
- “Tasks”
- “Materials”
- “Routines use the same model.”
- “Needs you”
- “ZIO-41”
- “Fix Safari pay click”
- “To review”
- “ZIO-43”
- “Add index to orders table”
- “Guardrail”
- “In progress”
- “ZIO-45”
- “Checkout page first paint slow, 1.2s”
- “ZIO-40”
- “Coupon stacking rules”
- “Waiting CI”
- “Planned”
- “ZIO-46”
- “Retire legacy payment SDK”
- “PR #10812 fixes Safari pay click”
- “ZIO-41 · 18 min ago”
- “Live preview zio-41”
- “ZIO-41 · cloud computer”
- “QA screenshots (3), recording (1)”
- “PR #10806 coupon stacking”
- “ZIO-40 · yesterday”
- “SOUL.md”
- “Role and rules · you edited 3 days ago”
- “MEMORY.md”
- “Memory · Iris saved 2 notes today”
