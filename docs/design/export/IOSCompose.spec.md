<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · New (IOSCompose)

- Source: [IOSCompose.dc.html](../IOSCompose.dc.html)
- Source hash: `sha256:db62c1465d94da85`
- Page title: Phone · New
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | empty / written / agents / models / effort / loadingModels / spaces / noAgent / dictating / starting / offline / noConnection / notSent | "empty" |
| `w` | data | — | — |
| `h` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=empty / written / agents / models / effort / loadingModels / spaces / noAgent / dictating / starting / offline / noConnection / notSent | ios | partial | 1 |
| platform=android, state=empty / written / agents / models / effort / loadingModels / spaces / noAgent / dictating / starting / offline / noConnection / notSent | android | partial | 1 |

State screenshots (run `pnpm design:render IOSCompose` into `docs/design/export/IOSCompose/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=empty | dark | `IOSCompose/platform-ios__state-empty.dark.png` |
| platform=ios, state=empty | light | `IOSCompose/platform-ios__state-empty.light.png` |
| platform=ios, state=written | dark | `IOSCompose/platform-ios__state-written.dark.png` |
| platform=ios, state=written | light | `IOSCompose/platform-ios__state-written.light.png` |
| platform=ios, state=agents | dark | `IOSCompose/platform-ios__state-agents.dark.png` |
| platform=ios, state=agents | light | `IOSCompose/platform-ios__state-agents.light.png` |
| platform=ios, state=models | dark | `IOSCompose/platform-ios__state-models.dark.png` |
| platform=ios, state=models | light | `IOSCompose/platform-ios__state-models.light.png` |
| platform=ios, state=effort | dark | `IOSCompose/platform-ios__state-effort.dark.png` |
| platform=ios, state=effort | light | `IOSCompose/platform-ios__state-effort.light.png` |
| platform=ios, state=loadingModels | dark | `IOSCompose/platform-ios__state-loadingModels.dark.png` |
| platform=ios, state=loadingModels | light | `IOSCompose/platform-ios__state-loadingModels.light.png` |
| platform=ios, state=spaces | dark | `IOSCompose/platform-ios__state-spaces.dark.png` |
| platform=ios, state=spaces | light | `IOSCompose/platform-ios__state-spaces.light.png` |
| platform=ios, state=noAgent | dark | `IOSCompose/platform-ios__state-noAgent.dark.png` |
| platform=ios, state=noAgent | light | `IOSCompose/platform-ios__state-noAgent.light.png` |
| platform=ios, state=dictating | dark | `IOSCompose/platform-ios__state-dictating.dark.png` |
| platform=ios, state=dictating | light | `IOSCompose/platform-ios__state-dictating.light.png` |
| platform=ios, state=starting | dark | `IOSCompose/platform-ios__state-starting.dark.png` |
| platform=ios, state=starting | light | `IOSCompose/platform-ios__state-starting.light.png` |
| platform=ios, state=offline | dark | `IOSCompose/platform-ios__state-offline.dark.png` |
| platform=ios, state=offline | light | `IOSCompose/platform-ios__state-offline.light.png` |
| platform=ios, state=noConnection | dark | `IOSCompose/platform-ios__state-noConnection.dark.png` |
| platform=ios, state=noConnection | light | `IOSCompose/platform-ios__state-noConnection.light.png` |
| platform=ios, state=notSent | dark | `IOSCompose/platform-ios__state-notSent.dark.png` |
| platform=ios, state=notSent | light | `IOSCompose/platform-ios__state-notSent.light.png` |
| platform=android, state=empty | dark | `IOSCompose/platform-android__state-empty.dark.png` |
| platform=android, state=empty | light | `IOSCompose/platform-android__state-empty.light.png` |
| platform=android, state=written | dark | `IOSCompose/platform-android__state-written.dark.png` |
| platform=android, state=written | light | `IOSCompose/platform-android__state-written.light.png` |
| platform=android, state=agents | dark | `IOSCompose/platform-android__state-agents.dark.png` |
| platform=android, state=agents | light | `IOSCompose/platform-android__state-agents.light.png` |
| platform=android, state=models | dark | `IOSCompose/platform-android__state-models.dark.png` |
| platform=android, state=models | light | `IOSCompose/platform-android__state-models.light.png` |
| platform=android, state=effort | dark | `IOSCompose/platform-android__state-effort.dark.png` |
| platform=android, state=effort | light | `IOSCompose/platform-android__state-effort.light.png` |
| platform=android, state=loadingModels | dark | `IOSCompose/platform-android__state-loadingModels.dark.png` |
| platform=android, state=loadingModels | light | `IOSCompose/platform-android__state-loadingModels.light.png` |
| platform=android, state=spaces | dark | `IOSCompose/platform-android__state-spaces.dark.png` |
| platform=android, state=spaces | light | `IOSCompose/platform-android__state-spaces.light.png` |
| platform=android, state=noAgent | dark | `IOSCompose/platform-android__state-noAgent.dark.png` |
| platform=android, state=noAgent | light | `IOSCompose/platform-android__state-noAgent.light.png` |
| platform=android, state=dictating | dark | `IOSCompose/platform-android__state-dictating.dark.png` |
| platform=android, state=dictating | light | `IOSCompose/platform-android__state-dictating.light.png` |
| platform=android, state=starting | dark | `IOSCompose/platform-android__state-starting.dark.png` |
| platform=android, state=starting | light | `IOSCompose/platform-android__state-starting.light.png` |
| platform=android, state=offline | dark | `IOSCompose/platform-android__state-offline.dark.png` |
| platform=android, state=offline | light | `IOSCompose/platform-android__state-offline.light.png` |
| platform=android, state=noConnection | dark | `IOSCompose/platform-android__state-noConnection.dark.png` |
| platform=android, state=noConnection | light | `IOSCompose/platform-android__state-noConnection.light.png` |
| platform=android, state=notSent | dark | `IOSCompose/platform-android__state-notSent.dark.png` |
| platform=android, state=notSent | light | `IOSCompose/platform-android__state-notSent.light.png` |

## Shared components

- **PhoneTerminals** (h=844, theme={{theme}}, platform={{platform}}, state={{under}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{agent.who}}, size=20)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{a.who}}, size=20)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{m.who}}, size=22)
- **SpaceMark** (theme={{theme}}, platform={{platform}}, space={{m.space}}, size=20)

## Token

`--accent`, `--accent-dim`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-accent-dim`, `--fg-on-primary`, `--fg-subtle`, `--fill-key-active`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--line`, `--line-hair`, `--surface-canvas`, `--surface-card`, `--surface-grouped`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{phone}}`
  - component **PhoneTerminals**
- section role=“dialog” aria-label=“New” aria-modal=“true”
  - if `{{bare}}`
    - h1 “An empty terminal”
    - p “It opens in sigo on MacBook Pro.”
  - if `{{writes}}`
    - if `{{photo}}`
      - span role=“img” aria-label=“Screenshot”
        - button aria-label=“Remove screenshot” type=“button”
          - svg
    - label
      - “What to do”
      - “{{text}}”
      - “{{heard}}”
      - “{{placeholder}}”
    - if `{{problem}}`
      - div role=“status”
        - “{{problem.text}}”
        - if `{{problem.button}}`
          - button type=“button” “{{problem.button}}”
  - if `{{hears}}`
    - span role=“status” aria-label=“Listening, 14 seconds”
      - “0:14”
      - each `{{wave}}` as `w`
    - button type=“button” “Done”
  - if `{{tools}}`
    - button aria-label=“{{agent.name}}, choose who does it” aria-expanded=“{{agent.open}}” type=“button”
      - component **MarkIcon**
      - if `{{agent.shown}}` “{{agent.shown}}”
      - svg
    - button aria-label=“{{space}}, choose where” aria-expanded=“{{spacesOpen}}” type=“button”
      - “{{space}}”
      - svg
    - if `{{writes}}`
      - button aria-label=“Add photo or file” type=“button”
        - svg
      - button aria-label=“Dictate” type=“button”
        - svg
    - button aria-label=“{{send}}” type=“button”
      - if `{{busy}}` “⠹”
      - if `{{ready}}`
        - svg
  - if `{{agentPanel}}`
    - div role=“dialog” aria-label=“Who does it”
      - div role=“radiogroup” aria-label=“Agent”
        - each `{{agentPanel.agents}}` as `a`
          - button role=“radio” aria-checked=“{{a.checked}}” type=“button”
            - component **MarkIcon**
            - “{{a.name}}”
      - div role=“group” aria-label=“Model and effort”
        - each `{{agentPanel.rows}}` as `r`
          - button aria-expanded=“{{r.open}}” type=“button”
            - “{{r.name}}”
            - if `{{r.bone}}`
            - if `{{r.value}}`
              - “{{r.value}}”
              - svg
      - if `{{subMenu}}`
        - div role=“menu” aria-label=“{{subMenu.label}}”
          - each `{{subMenu.items}}` as `m`
            - button role=“menuitemradio” aria-checked=“{{m.checked}}” type=“button”
              - “{{m.name}}”
              - if `{{m.on}}`
                - svg
  - if `{{menu}}`
    - div role=“menu” aria-label=“{{menuLabel}}”
      - each `{{menu}}` as `m`
        - if `{{m.head}}`
          - h2 “{{m.head}}”
        - if `{{m.line}}`
          - div role=“separator”
        - if `{{m.name}}`
          - button role=“menuitemradio” aria-checked=“{{m.checked}}” type=“button”
            - if `{{m.who}}`
              - component **MarkIcon**
            - if `{{m.space}}`
              - component **SpaceMark**
            - “{{m.name}}”
            - if `{{m.on}}`
              - svg
- if `{{writes}}`
  - each `{{kb.rows}}` as `r`
    - each `{{r.keys}}` as `k` “{{k.label}}”

## Copy

### Template

- “New”
- “An empty terminal”
- “It opens in sigo on MacBook Pro.”
- “Screenshot”
- “Remove screenshot”
- “What to do”
- “Listening, 14 seconds”
- “0:14”
- “Done”
- “{{agent.name}}, choose who does it”
- “{{space}}, choose where”
- “Add photo or file”
- “Dictate”
- “⠹”
- “Who does it”
- “Agent”
- “Model and effort”

### Script (default data and state-switched copy)

- “Claude Code”
- “Codex”
- “OpenCode”
- “Antigravity”
- “Pi”
- “No agent”
- “Model”
- “Opus 5.6”
- “Default”
- “Effort”
- “Fable 5.2”
- “Sonnet 5.6”
- “Haiku 5.5”
- “Low”
- “Medium”
- “High”
- “Extra high”
- “Max”
- “The login button does nothing”
- “The login button does nothing in Safari. Find out why and fix it.”
- “in Safari”
- “What should Claude do?”
- “Claude”
- “vps-tokyo is offline.”
- “Use MacBook Pro”
- “No connection. What you wrote is saved.”
- “Not sent. MacBook Pro did not reply.”
- “Try again”
- “Open terminal”
- “Starting”
- “Start”
- “Where it runs”
- “MacBook Pro”
- “Mac mini”
