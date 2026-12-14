<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot session (DeskBotChat)

- Source: [DeskBotChat.dc.html](../DeskBotChat.dc.html)
- Source hash: `sha256:0b8f8cf142793de4`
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
| `panel` | enum | closed / tasks / library / settings | "closed" |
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
| platform=desktop, panel=closed / tasks / library, env=online, model=ready, turn=normal, failure=none | desktop | implemented | 2 |
| platform=desktop, panel=closed, env=localOffline / quotaExhausted | desktop | implemented | 0 |
| platform=web, panel=tasks, env=online | web | implemented | 2 |
| platform=desktop, panel=closed, env=online, model=noModel / notFound / signIn / limitReached / keyRejected | desktop | implemented | 0 |
| platform=desktop, panel=settings, env=online, model=ready / keyReady / noModel / notFound / signIn / limitReached / keyRejected | desktop | implemented | 1 |
| platform=desktop, panel=closed, env=online, turn=modelError / interrupted | desktop | not-started | 0 |
| platform=web, panel=settings, env=online, model=signIn | web | implemented | 1 |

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
| platform=desktop, panel=library, env=online, model=ready, turn=normal, failure=none | dark | `DeskBotChat/platform-desktop__panel-library__env-online__model-ready__turn-normal__failure-none.dark.png` |
| platform=desktop, panel=library, env=online, model=ready, turn=normal, failure=none | light | `DeskBotChat/platform-desktop__panel-library__env-online__model-ready__turn-normal__failure-none.light.png` |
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

`--accent`, `--danger`, `--elevation-rest`, `--elevation-sidebar`, `--fg`, `--fg-bot-1`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-segment-on`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-control`, `--line-hair`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-tile`, `--status-active`, `--status-attention`, `--status-done`, `--status-idle`, `--surface-canvas`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-terminal`, `--surface-vibrancy`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{showConversation}}`
  - main aria-label=“Iris session”
    - header
      - button aria-expanded=“{{panelOpen}}” type=“button”
        - svg
        - “Iris”
        - “{{pillNote}}”
        - if `{{notReady}}`
          - span role=“status” “{{readinessLabel}}”
      - button aria-label=“Home” aria-pressed=“{{panelOpen}}” type=“button”
        - svg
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
      - button aria-label=“Hold to talk” type=“button”
        - svg
      - button aria-label=“Send” type=“button”
        - svg
    - if `{{hasPanel}}`
      - aside aria-label=“Iris home”
        - button aria-label=“Bot settings” aria-pressed=“{{settingsPressed}}” type=“button”
          - svg
        - button aria-label=“Collapse home” type=“button”
          - svg
        - if `{{isHome}}`
          - svg
          - h2 “Iris”
          - “{{homeStatus}}”
          - if `{{hasUsageHint}}` “12 min of cloud computer left today”
          - div role=“tablist” aria-label=“Home”
            - each `{{tabs}}` as `t`
              - button role=“tab” aria-selected=“{{t.selected}}” type=“button” “{{t.label}}”
        - if `{{isSettings}}`
          - h2 “Settings”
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
                  - “Model”
                  - button aria-label=“Model” type=“button”
                    - “{{k.model}}”
                    - svg
              - button type=“button”
                - svg
                - “Add provider”
            - p “{{modelFootnote}}”
          - section aria-label=“Runtime environment”
            - h3 “Runtime environment”
            - a
              - “Cloud computer”
              - “Move…”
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
        - if `{{isLibrary}}`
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

- “Iris session”
- “Iris”
- “Home”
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
- “Hold to talk”
- “Send”
- “Iris home”
- “Bot settings”
- “Collapse home”
- “12 min of cloud computer left today”
- “Settings”
- “Bot model”
- “Nothing on the cloud computer can answer yet. Sign in to a coding plan, or add a provider with your API key.”
- “Coding plans”
- “API keys”
- “Model”
- “Add provider”
- “Runtime environment”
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
- “Limit reached · resets 14:30”
- “Claude Code”
- “Codex”
- “Antigravity”
- “M0 24L9.567 0h5.488l9.568 24h-5.36l-1.952-5.04H7.295L5.343 24H0Zm9.023-9.504h6.56L12.303 6.064l-3.28 8.432ZM29.039 24L19.471 0h5.248l9.568 24h-5.248Z”
- “Anthropic”
- “Key rejected · ••••4f2a”
- “API key ••••4f2a · verified Dec 12”
- “Claude Sonnet 5.5”
- “MacBook offline · 2 events queued”
- “Paused · cloud time used up today”
- “Local · offline”
- “Cloud computer · paused”
- “Cloud computer”
- “Tasks”
- “Library”
- “Coding plans checked on the cloud computer just now. API keys stay on that computer. Routines use the same model.”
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
