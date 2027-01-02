<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New Bot (DeskBotNew)

- Source: [DeskBotNew.dc.html](../DeskBotNew.dc.html)
- Source hash: `sha256:01db9d566e85617a`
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
| `state` | enum | ready / places / models / thinking / chosen / key / cloud / noModel / freePlan / offline / creating / failed / opening / unreachable / first / firstNoModel | "ready" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=ready / cloud / freePlan / offline | desktop | partial | 0 |
| platform=desktop, state=models / noModel / thinking / chosen / key | desktop | partial | 0 |
| platform=desktop, state=first | desktop | partial | 0 |
| platform=desktop, state=firstNoModel | desktop | partial | 0 |
| platform=web, state=ready | web | partial | 0 |
| platform=desktop, state=opening / unreachable | desktop | implemented | 0 |
| platform=desktop, state=creating / failed | desktop | not-started | 0 |
| platform=desktop, state=places | desktop | partial | 0 |

State screenshots (run `pnpm design:render DeskBotNew` into `docs/design/export/DeskBotNew/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=ready | dark | `DeskBotNew/platform-desktop__state-ready.dark.png` |
| platform=desktop, state=ready | light | `DeskBotNew/platform-desktop__state-ready.light.png` |
| platform=desktop, state=cloud | dark | `DeskBotNew/platform-desktop__state-cloud.dark.png` |
| platform=desktop, state=cloud | light | `DeskBotNew/platform-desktop__state-cloud.light.png` |
| platform=desktop, state=freePlan | dark | `DeskBotNew/platform-desktop__state-freePlan.dark.png` |
| platform=desktop, state=freePlan | light | `DeskBotNew/platform-desktop__state-freePlan.light.png` |
| platform=desktop, state=offline | dark | `DeskBotNew/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=offline | light | `DeskBotNew/platform-desktop__state-offline.light.png` |
| platform=desktop, state=models | dark | `DeskBotNew/platform-desktop__state-models.dark.png` |
| platform=desktop, state=models | light | `DeskBotNew/platform-desktop__state-models.light.png` |
| platform=desktop, state=noModel | dark | `DeskBotNew/platform-desktop__state-noModel.dark.png` |
| platform=desktop, state=noModel | light | `DeskBotNew/platform-desktop__state-noModel.light.png` |
| platform=desktop, state=thinking | dark | `DeskBotNew/platform-desktop__state-thinking.dark.png` |
| platform=desktop, state=thinking | light | `DeskBotNew/platform-desktop__state-thinking.light.png` |
| platform=desktop, state=chosen | dark | `DeskBotNew/platform-desktop__state-chosen.dark.png` |
| platform=desktop, state=chosen | light | `DeskBotNew/platform-desktop__state-chosen.light.png` |
| platform=desktop, state=key | dark | `DeskBotNew/platform-desktop__state-key.dark.png` |
| platform=desktop, state=key | light | `DeskBotNew/platform-desktop__state-key.light.png` |
| platform=desktop, state=first | dark | `DeskBotNew/platform-desktop__state-first.dark.png` |
| platform=desktop, state=first | light | `DeskBotNew/platform-desktop__state-first.light.png` |
| platform=desktop, state=firstNoModel | dark | `DeskBotNew/platform-desktop__state-firstNoModel.dark.png` |
| platform=desktop, state=firstNoModel | light | `DeskBotNew/platform-desktop__state-firstNoModel.light.png` |
| platform=web, state=ready | dark | `DeskBotNew/platform-web__state-ready.dark.png` |
| platform=web, state=ready | light | `DeskBotNew/platform-web__state-ready.light.png` |
| platform=desktop, state=opening | dark | `DeskBotNew/platform-desktop__state-opening.dark.png` |
| platform=desktop, state=opening | light | `DeskBotNew/platform-desktop__state-opening.light.png` |
| platform=desktop, state=unreachable | dark | `DeskBotNew/platform-desktop__state-unreachable.dark.png` |
| platform=desktop, state=unreachable | light | `DeskBotNew/platform-desktop__state-unreachable.light.png` |
| platform=desktop, state=creating | dark | `DeskBotNew/platform-desktop__state-creating.dark.png` |
| platform=desktop, state=creating | light | `DeskBotNew/platform-desktop__state-creating.light.png` |
| platform=desktop, state=failed | dark | `DeskBotNew/platform-desktop__state-failed.dark.png` |
| platform=desktop, state=failed | light | `DeskBotNew/platform-desktop__state-failed.light.png` |
| platform=desktop, state=places | dark | `DeskBotNew/platform-desktop__state-places.dark.png` |
| platform=desktop, state=places | light | `DeskBotNew/platform-desktop__state-places.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bot-add={{botAdd}}, bot-selected={{botSelected}}, offline-machine={{offlineMachine}})
- **MarkIcon** (theme={{theme}}, platform=desk, who=nova, size=20)
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.who}}, size=16)
- **MarkIcon** (theme={{theme}}, platform=desk, who=nova, size=18)
- **MarkIcon** (theme={{theme}}, platform=desk, who=nova, size=52)
- **ModelNeededCard** (theme={{theme}}, kind=noModel, bot=Nova)
- **ChatComposer** (theme={{theme}}, bare={{ true }}, part=field, who=Nova, state=idle, off={{needsModel}})

## Token

`--danger`, `--elevation-composer`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-sans`, `--line`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{dialog}}`
  - if `{{opening}}`
    - section role=“dialog” aria-label=“New Bot” aria-modal=“true”
      - h2 “New Bot”
      - button aria-label=“Close” type=“button”
        - svg
      - if `{{bars}}`
        - div role=“status” aria-label=“Loading New Bot”
          - each `{{bars}}` as `b`
      - if `{{stop}}`
        - div role=“alert”
          - h3 “{{stop.title}}”
          - p “{{stop.text}}”
          - button type=“button” “Try again”
  - if `{{form}}`
    - section role=“dialog” aria-modal=“true”
      - h2 “New Bot”
      - p “It works on its own and asks you when it needs a decision.”
      - label “Name”
      - component **MarkIcon**
      - input
      - each `{{rows}}` as `r`
        - button aria-expanded=“{{r.open}}” type=“button”
          - “{{r.what}}”
          - if `{{r.who}}`
            - component **MarkIcon**
          - “{{r.name}}”
          - svg
      - if `{{menu}}`
        - div role=“menu” aria-label=“{{menu.label}}”
          - each `{{menu.items}}` as `m`
            - button role=“{{m.role}}” aria-checked=“{{m.on}}” type=“button”
              - if `{{m.tick}}`
                - svg
              - “{{m.name}}”
              - “{{m.note}}”
      - p “{{means}}”
      - if `{{problem}}`
        - p role=“alert” “{{problem}}”
      - footer
        - button type=“button” “Cancel”
        - button type=“button”
          - if `{{busy}}`
            - svg
          - “{{go}}”
          - if `{{key}}` “{{key}}”
- if `{{first}}`
  - main aria-label=“Nova”
    - header
      - h1
        - button aria-label=“Nova, Conversations, Tasks, About and Settings” aria-expanded=“false” type=“button”
          - component **MarkIcon**
          - “Nova”
    - component **MarkIcon**
    - h2 “What should Nova do?”
    - p “{{promise}}”
    - div role=“group” aria-label=“Ideas”
      - each `{{ideas}}` as `i`
        - button type=“button”
          - “{{i.text}}”
          - svg
    - if `{{needsModel}}`
      - component **ModelNeededCard**
    - if `{{needsModel}}`
    - component **ChatComposer**

## Copy

### Template

- “New Bot”
- “Close”
- “Loading New Bot”
- “Try again”
- “It works on its own and asks you when it needs a decision.”
- “Name”
- “Cancel”
- “Nova”
- “Nova, Conversations, Tasks, About and Settings”
- “What should Nova do?”
- “Ideas”

### Script (default data and state-switched copy)

- “Can't load this page”
- “Sigo keeps trying in the background and opens the page when it responds.”
- “Computer”
- “MacBook Pro”
- “While it is awake”
- “Cloud computer”
- “Not on Free”
- “Always on”
- “Upgrade to Pro…”
- “Model”
- “Codex”
- “Your plan”
- “Default”
- “Whatever Codex is set to”
- “GPT-6.2-Sol”
- “GPT-6.2-Astra”
- “GPT-6-Luna”
- “DeepSeek”
- “API key”
- “DeepSeek Chat”
- “Recommended”
- “DeepSeek Reasoner”
- “Claude Code”
- “Sign in required”
- “Thinking”
- “Low”
- “Fast, for simple work”
- “Medium”
- “Speed and depth”
- “High”
- “For hard problems”
- “Extra high”
- “For the hardest”
- “Nova”
- “Choose…”
- “Codex · Default”
- “Nova cannot answer before it has one. You can choose it later.”
- “MacBook Pro is offline, so Nova works on the Cloud computer. Pro · 4 h 12 min left today.”
- “Works even when your computer sleeps. Pro · 4 h 12 min left today.”
- “Works while MacBook Pro is awake,”
- “with your DeepSeek key.”
- “on your Codex plan.”
- “Nova was not created. The Cloud computer did not start. Try again.”
- “Creating…”
- “Create Bot”
- “It works on its own and asks you when it needs a decision.”
- “Take my Linear issues and open pull requests”
- “Watch Sentry and fix new errors”
- “Check pull requests against their issues”
