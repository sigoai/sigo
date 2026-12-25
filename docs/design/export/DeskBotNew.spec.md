<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New Bot (DeskBotNew)

- Source: [DeskBotNew.dc.html](../DeskBotNew.dc.html)
- Source hash: `sha256:ffd5e83e16a8e299`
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
| `state` | enum | ready / cloud / models / noModel / freePlan / offline / creating / failed / opening / unreachable / first / firstNoModel | "ready" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=ready / cloud / freePlan / offline | desktop | implemented | 0 |
| platform=desktop, state=models / noModel | desktop | implemented | 1 |
| platform=desktop, state=first | desktop | implemented | 0 |
| platform=desktop, state=firstNoModel | desktop | implemented | 0 |
| platform=web, state=ready | web | implemented | 0 |
| platform=desktop, state=opening / unreachable | desktop | implemented | 0 |
| platform=desktop, state=creating / failed | desktop | not-started | 0 |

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

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bot-add={{botAdd}}, bot-selected={{botSelected}}, offline-machine={{offlineMachine}})
- **ModelNeededCard** (theme={{theme}}, kind=noModel, bot=Nova)
- **ChatComposer** (theme={{theme}}, bare={{ true }}, who=Nova, state=idle, off={{needsModel}})

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-bot-5`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--font-sans`, `--line`, `--line-focus`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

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
      - svg
      - input
      - “Where it works”
      - div role=“radiogroup”
        - each `{{places}}` as `p`
          - button role=“{{p.role}}” aria-checked=“{{p.on}}” type=“button”
            - svg
            - “{{p.name}}”
            - “{{p.what}}”
            - if `{{p.checked}}`
              - svg
            - if `{{p.more}}`
              - svg
            - if `{{p.plans}}` “See plans”
      - “Thinks with”
      - button aria-expanded=“{{modelOpen}}” type=“button”
        - “{{model.name}}”
        - “{{model.what}}”
        - svg
      - if `{{modelHint}}`
        - p “{{modelHint}}”
      - if `{{menu}}`
        - div role=“menu” aria-label=“Thinks with”
          - each `{{menu}}` as `m`
            - if `{{m.sep}}`
              - div role=“separator”
            - if `{{m.name}}`
              - button role=“{{m.role}}” aria-checked=“{{m.on}}” type=“button”
                - “{{m.name}}”
                - “{{m.note}}”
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
      - svg
      - h1 “Nova”
      - “{{place}}”
      - button aria-label=“Show Bot home” aria-pressed=“false” type=“button” title=“Show Bot home ⌥⌘B”
        - svg
    - svg
    - h2 “What should Nova do?”
    - p “{{promise}}”
    - div role=“group” aria-label=“Ideas”
      - each `{{ideas}}` as `i`
        - button type=“button” “{{i}}”
    - if `{{needsModel}}`
      - component **ModelNeededCard**
    - component **ChatComposer**

## Copy

### Template

- “New Bot”
- “Close”
- “Loading New Bot”
- “Try again”
- “It works on its own and asks you when it needs a decision.”
- “Name”
- “Where it works”
- “See plans”
- “Thinks with”
- “Cancel”
- “Nova”
- “Show Bot home”
- “Show Bot home ⌥⌘B”
- “What should Nova do?”
- “Ideas”

### Script (default data and state-switched copy)

- “Can't load this page”
- “Sigo keeps trying in the background and opens the page when it responds.”
- “M”
- “M5 5h14a1 1 0 0 1 1 1v10H4V6a1 1 0 0 1 1-1zM2 19h20”
- “M17.500 19H9a7 7 0 1 1 6.710-9h1.790a4.500 4.500 0 1 1 0 9z”
- “M4 4h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM4 13h16a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM7 7.500h.01M7 16.500h.01”
- “Codex”
- “Your ChatGPT plan”
- “item on”
- “Anthropic”
- “API key”
- “Claude Code”
- “Sign in…”
- “Add provider…”
- “Nova”
- “MacBook Pro”
- “Offline”
- “Works while that Mac is awake”
- “Works while this Mac is awake”
- “Cloud computer”
- “Always on. Part of Pro.”
- “Always on, even when your Mac sleeps. 36 minutes left today.”
- “Another computer”
- “Mac mini or vps-tokyo”
- “Nothing yet”
- “DeepSeek”
- “Nova cannot answer before it has one. You can choose it later.”
- “Nova was not created. The Cloud computer did not reply. Try again.”
- “Creating…”
- “Create Bot”
- “It works on its own while this Mac is awake, and asks you here when it needs a decision.”
- “Take my Linear issues and open pull requests”
- “Watch Sentry and fix new errors”
- “Check pull requests against their issues”
