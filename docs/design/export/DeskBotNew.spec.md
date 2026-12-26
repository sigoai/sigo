<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New Bot (DeskBotNew)

- Source: [DeskBotNew.dc.html](../DeskBotNew.dc.html)
- Source hash: `sha256:b4eba1e88ebf96b7`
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
| `state` | enum | ready / places / agents / cloud / noAgent / freePlan / offline / creating / failed / opening / unreachable / first / firstTrust / firstNoAgent | "ready" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=ready / cloud / offline | desktop | partial | 0 |
| platform=desktop, state=first / firstNoAgent | desktop | partial | 0 |
| platform=desktop, state=opening / unreachable | desktop | implemented | 0 |
| platform=desktop, state=places / agents / noAgent / freePlan / creating / failed / firstTrust | desktop | not-started | 0 |
| platform=web, state=ready | web | partial | 0 |

State screenshots (run `pnpm design:render DeskBotNew` into `docs/design/export/DeskBotNew/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=ready | dark | `DeskBotNew/platform-desktop__state-ready.dark.png` |
| platform=desktop, state=ready | light | `DeskBotNew/platform-desktop__state-ready.light.png` |
| platform=desktop, state=cloud | dark | `DeskBotNew/platform-desktop__state-cloud.dark.png` |
| platform=desktop, state=cloud | light | `DeskBotNew/platform-desktop__state-cloud.light.png` |
| platform=desktop, state=offline | dark | `DeskBotNew/platform-desktop__state-offline.dark.png` |
| platform=desktop, state=offline | light | `DeskBotNew/platform-desktop__state-offline.light.png` |
| platform=desktop, state=first | dark | `DeskBotNew/platform-desktop__state-first.dark.png` |
| platform=desktop, state=first | light | `DeskBotNew/platform-desktop__state-first.light.png` |
| platform=desktop, state=firstNoAgent | dark | `DeskBotNew/platform-desktop__state-firstNoAgent.dark.png` |
| platform=desktop, state=firstNoAgent | light | `DeskBotNew/platform-desktop__state-firstNoAgent.light.png` |
| platform=desktop, state=opening | dark | `DeskBotNew/platform-desktop__state-opening.dark.png` |
| platform=desktop, state=opening | light | `DeskBotNew/platform-desktop__state-opening.light.png` |
| platform=desktop, state=unreachable | dark | `DeskBotNew/platform-desktop__state-unreachable.dark.png` |
| platform=desktop, state=unreachable | light | `DeskBotNew/platform-desktop__state-unreachable.light.png` |
| platform=desktop, state=places | dark | `DeskBotNew/platform-desktop__state-places.dark.png` |
| platform=desktop, state=places | light | `DeskBotNew/platform-desktop__state-places.light.png` |
| platform=desktop, state=agents | dark | `DeskBotNew/platform-desktop__state-agents.dark.png` |
| platform=desktop, state=agents | light | `DeskBotNew/platform-desktop__state-agents.light.png` |
| platform=desktop, state=noAgent | dark | `DeskBotNew/platform-desktop__state-noAgent.dark.png` |
| platform=desktop, state=noAgent | light | `DeskBotNew/platform-desktop__state-noAgent.light.png` |
| platform=desktop, state=freePlan | dark | `DeskBotNew/platform-desktop__state-freePlan.dark.png` |
| platform=desktop, state=freePlan | light | `DeskBotNew/platform-desktop__state-freePlan.light.png` |
| platform=desktop, state=creating | dark | `DeskBotNew/platform-desktop__state-creating.dark.png` |
| platform=desktop, state=creating | light | `DeskBotNew/platform-desktop__state-creating.light.png` |
| platform=desktop, state=failed | dark | `DeskBotNew/platform-desktop__state-failed.dark.png` |
| platform=desktop, state=failed | light | `DeskBotNew/platform-desktop__state-failed.light.png` |
| platform=desktop, state=firstTrust | dark | `DeskBotNew/platform-desktop__state-firstTrust.dark.png` |
| platform=desktop, state=firstTrust | light | `DeskBotNew/platform-desktop__state-firstTrust.light.png` |
| platform=web, state=ready | dark | `DeskBotNew/platform-web__state-ready.dark.png` |
| platform=web, state=ready | light | `DeskBotNew/platform-web__state-ready.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bot-add={{botAdd}}, bot-selected={{botSelected}}, offline-machine={{offlineMachine}})
- **MarkIcon** (theme={{theme}}, platform=desk, who={{r.who}}, size=16)
- **ModelNeededCard** (theme={{theme}}, kind=noAgent, bot=Nova)
- **RequestCard** (platform=desk, theme={{theme}}, request-mode=options, question={{trust.question}}, about={{trust.about}}, options={{trust.options}})
- **ChatComposer** (theme={{theme}}, bare={{ true }}, part=field, who=Nova, state=idle, off={{needsAgent}})

## Token

`--danger`, `--elevation-composer`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-bot-5`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-sans`, `--line`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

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
      - svg
      - h1 “Nova”
      - “{{place}}”
      - button aria-label=“Show Bot home” aria-pressed=“false” type=“button” title=“Show Bot home ⌥⌘B”
        - svg
    - svg
    - h2 “{{hello}}”
    - p “{{promise}}”
    - if `{{ideas}}`
      - div role=“group” aria-label=“Ideas”
        - each `{{ideas}}` as `i`
          - button type=“button” “{{i}}”
    - if `{{needsAgent}}`
      - component **ModelNeededCard**
    - if `{{trust}}`
      - component **RequestCard**
    - if `{{line}}`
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
- “Show Bot home”
- “Show Bot home ⌥⌘B”
- “Ideas”

### Script (default data and state-switched copy)

- “that Mac”
- “this Mac”
- “Can't load this page”
- “Sigo keeps trying in the background and opens the page when it responds.”
- “M”
- “Works on”
- “MacBook Pro”
- “While”
- “is awake”
- “Cloud computer”
- “Part of Pro”
- “Always on”
- “Mac mini”
- “While it is awake”
- “Offline”
- “Works with”
- “Claude Code”
- “Your Claude plan”
- “Codex”
- “Your ChatGPT plan”
- “Antigravity”
- “Sign in…”
- “Do you trust the files in this folder?”
- “Sigo made this folder for Nova.”
- “Yes, I trust this folder”
- “No, exit”
- “Nova”
- “Choose…”
- “Nova needs an agent before it can start. You can choose it later.”
- “MacBook Pro is offline, so Nova works on the Cloud computer, on your ChatGPT plan.”
- “Works even when your Mac sleeps, on your ChatGPT plan.”
- “Works while”
- “is awake, on your ChatGPT plan.”
- “Nova was not created. The Cloud computer did not reply. Try again.”
- “Creating…”
- “Create Bot”
- “Nova is almost ready”
- “What should Nova do?”
- “Claude Code has one question before it starts.”
- “Tell it here. It works on its own and asks you when it needs a decision.”
- “Take Tasks from Payments and open pull requests”
- “Look for new Sentry errors every morning”
- “Check pull requests against their Tasks”
