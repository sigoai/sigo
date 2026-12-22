<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New Bot (DeskBotNew)

- Source: [DeskBotNew.dc.html](../DeskBotNew.dc.html)
- Source hash: `sha256:e6df847e1097fdf1`
- Page title: Desktop · New Bot
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `step` | enum | dialog / firstMessage | "dialog" |
| `env` | enum | local / cloudTrial / cloudExhausted | "local" |
| `model` | enum | autoPicked / noModel | "autoPicked" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, step=dialog, env=local / cloudTrial / cloudExhausted | desktop | implemented | 0 |
| platform=desktop, step=firstMessage, env=local / cloudTrial | desktop | implemented | 0 |
| platform=web, step=dialog, env=local | web | implemented | 0 |
| platform=desktop, step=dialog, env=local, model=autoPicked / noModel | desktop | implemented | 1 |
| platform=desktop, step=firstMessage, env=local, model=noModel | desktop | implemented | 0 |

State screenshots (run `pnpm design:render DeskBotNew` into `docs/design/export/DeskBotNew/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, step=dialog, env=local | dark | `DeskBotNew/platform-desktop__step-dialog__env-local.dark.png` |
| platform=desktop, step=dialog, env=local | light | `DeskBotNew/platform-desktop__step-dialog__env-local.light.png` |
| platform=desktop, step=dialog, env=cloudTrial | dark | `DeskBotNew/platform-desktop__step-dialog__env-cloudTrial.dark.png` |
| platform=desktop, step=dialog, env=cloudTrial | light | `DeskBotNew/platform-desktop__step-dialog__env-cloudTrial.light.png` |
| platform=desktop, step=dialog, env=cloudExhausted | dark | `DeskBotNew/platform-desktop__step-dialog__env-cloudExhausted.dark.png` |
| platform=desktop, step=dialog, env=cloudExhausted | light | `DeskBotNew/platform-desktop__step-dialog__env-cloudExhausted.light.png` |
| platform=desktop, step=firstMessage, env=local | dark | `DeskBotNew/platform-desktop__step-firstMessage__env-local.dark.png` |
| platform=desktop, step=firstMessage, env=local | light | `DeskBotNew/platform-desktop__step-firstMessage__env-local.light.png` |
| platform=desktop, step=firstMessage, env=cloudTrial | dark | `DeskBotNew/platform-desktop__step-firstMessage__env-cloudTrial.dark.png` |
| platform=desktop, step=firstMessage, env=cloudTrial | light | `DeskBotNew/platform-desktop__step-firstMessage__env-cloudTrial.light.png` |
| platform=web, step=dialog, env=local | dark | `DeskBotNew/platform-web__step-dialog__env-local.dark.png` |
| platform=web, step=dialog, env=local | light | `DeskBotNew/platform-web__step-dialog__env-local.light.png` |
| platform=desktop, step=dialog, env=local, model=autoPicked | dark | `DeskBotNew/platform-desktop__step-dialog__env-local__model-autoPicked.dark.png` |
| platform=desktop, step=dialog, env=local, model=autoPicked | light | `DeskBotNew/platform-desktop__step-dialog__env-local__model-autoPicked.light.png` |
| platform=desktop, step=dialog, env=local, model=noModel | dark | `DeskBotNew/platform-desktop__step-dialog__env-local__model-noModel.dark.png` |
| platform=desktop, step=dialog, env=local, model=noModel | light | `DeskBotNew/platform-desktop__step-dialog__env-local__model-noModel.light.png` |
| platform=desktop, step=firstMessage, env=local, model=noModel | dark | `DeskBotNew/platform-desktop__step-firstMessage__env-local__model-noModel.dark.png` |
| platform=desktop, step=firstMessage, env=local, model=noModel | light | `DeskBotNew/platform-desktop__step-firstMessage__env-local__model-noModel.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated, bot-add={{botAdd}}, bot-selected={{botSelected}}, offline-machine={{offlineMachine}}, offline-for={{offlineFor}})

## Token

`--accent`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-bot-5`, `--fg-disabled`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line`, `--line-hair`, `--radius-bubble`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-float`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{isDialog}}`
  - section role=“dialog” aria-modal=“true”
    - header
      - h2 “New Bot”
      - button aria-label=“Close” type=“button”
        - svg
    - svg
    - button aria-label=“Change avatar” type=“button” title=“Change avatar”
      - svg
    - label
      - “Name”
      - input
    - “Runs on”
    - div role=“radiogroup” aria-label=“Runs on”
      - each `{{envs}}` as `e`
        - button role=“radio” aria-checked=“{{e.on}}” type=“button”
          - if `{{e.isLocal}}`
            - svg
          - if `{{e.isCloud}}`
            - svg
          - “{{e.name}}”
          - if `{{e.hasUpgrade}}`
            - a → DeskPlans “Upgrade to Pro”
          - “{{e.desc}}”
          - “{{e.note}}”
    - “Bot model”
    - “{{modelName}}”
    - “{{modelNote}}”
    - button type=“button” “{{modelAction}}”
    - footer
      - button type=“button”
        - “Create”
        - kbd “⌘⏎”
- if `{{isFirst}}`
  - main aria-label=“Nova session”
    - header
      - button aria-expanded=“false” type=“button”
        - svg
        - “Nova”
        - “{{pillNote}}”
        - if `{{noModel}}`
          - span role=“status” “No model”
        - svg
    - div role=“separator” aria-label=“New” “{{createdNote}}”
    - p “I am Nova. What should I take on? Pick a starter, or just tell me in your own words.”
    - div role=“group” aria-label=“Starters”
      - each `{{starters}}` as `t`
        - button type=“button” “{{t}}”
    - p
      - svg
      - “Three guardrails are on by default: merging to main needs your approval, stop at login or 2FA, and a single task session lasts at most 2 hours.”
      - a “View”
    - if `{{noModel}}`
      - section role=“status” aria-label=“Nova has no model yet”
        - svg
        - “Nova has no model yet”
        - “No coding plan is ready on MacBook Pro. Sign in to one, or add an API key, and Nova can answer.”
        - button type=“button” “Open model settings”
    - button aria-label=“Message actions” type=“button”
      - svg
    - label
      - “Message Nova”
      - textarea placeholder=“Message Nova”
    - button aria-label=“Hold to talk” type=“button”
      - svg
    - button aria-label=“Send” type=“button”
      - svg

## Copy

### Template

- “New Bot”
- “Close”
- “Change avatar”
- “Name”
- “Runs on”
- “Upgrade to Pro”
- “Bot model”
- “Create”
- “⌘⏎”
- “Nova session”
- “Nova”
- “No model”
- “New”
- “I am Nova. What should I take on? Pick a starter, or just tell me in your own words.”
- “Starters”
- “Three guardrails are on by default: merging to main needs your approval, stop at login or 2FA, and a single task session lasts at most 2 hours.”
- “View”
- “Nova has no model yet”
- “No coding plan is ready on MacBook Pro. Sign in to one, or add an API key, and Nova can answer.”
- “Open model settings”
- “Message actions”
- “Message Nova”
- “Hold to talk”
- “Send”

### Script (default data and state-switched copy)

- “M”
- “Local”
- “Pauses when the computer sleeps”
- “MacBook Pro offline”
- “MacBook Pro online”
- “Cloud computer”
- “Keeps working while the computer sleeps”
- “Keeps working while the computer sleeps · 1 h a day”
- “Not on Free”
- “Pro · 48 min left today”
- “the cloud computer”
- “MacBook Pro”
- “No model ready”
- “Claude Code”
- “Nothing is signed in on”
- “. You can connect one after Create.”
- “Coding plan · Ready · picked automatically”
- “Choose…”
- “Change”
- “Nova”
- “Two things left before starting”
- “just now”
- “offline 2 h”
- “Take issues assigned to me and open PRs with evidence”
- “Watch Sentry and fix new errors on a branch”
- “Review PRs against their checklist”
- “Just created · running on the cloud computer”
- “Just created · running on MacBook Pro”
- “· Claude Code”
