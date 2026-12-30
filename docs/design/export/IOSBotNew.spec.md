<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · New Bot (IOSBotNew)

- Source: [IOSBotNew.dc.html](../IOSBotNew.dc.html)
- Source hash: `sha256:8fce8a8422d23c7a`
- Page title: iOS · New Bot
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | ios / android | "ios" |
| `state` | enum | ready / places / models / thinking / chosen / key / cloud / noModel | "ready" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=ios, state=ready / places / models / thinking / chosen / key / cloud / noModel | ios | partial | 0 |
| platform=android, state=ready / places / models / thinking / chosen / key / cloud / noModel | android | not-started | 0 |

State screenshots (run `pnpm design:render IOSBotNew` into `docs/design/export/IOSBotNew/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=ios, state=ready | dark | `IOSBotNew/platform-ios__state-ready.dark.png` |
| platform=ios, state=ready | light | `IOSBotNew/platform-ios__state-ready.light.png` |
| platform=ios, state=places | dark | `IOSBotNew/platform-ios__state-places.dark.png` |
| platform=ios, state=places | light | `IOSBotNew/platform-ios__state-places.light.png` |
| platform=ios, state=models | dark | `IOSBotNew/platform-ios__state-models.dark.png` |
| platform=ios, state=models | light | `IOSBotNew/platform-ios__state-models.light.png` |
| platform=ios, state=thinking | dark | `IOSBotNew/platform-ios__state-thinking.dark.png` |
| platform=ios, state=thinking | light | `IOSBotNew/platform-ios__state-thinking.light.png` |
| platform=ios, state=chosen | dark | `IOSBotNew/platform-ios__state-chosen.dark.png` |
| platform=ios, state=chosen | light | `IOSBotNew/platform-ios__state-chosen.light.png` |
| platform=ios, state=key | dark | `IOSBotNew/platform-ios__state-key.dark.png` |
| platform=ios, state=key | light | `IOSBotNew/platform-ios__state-key.light.png` |
| platform=ios, state=cloud | dark | `IOSBotNew/platform-ios__state-cloud.dark.png` |
| platform=ios, state=cloud | light | `IOSBotNew/platform-ios__state-cloud.light.png` |
| platform=ios, state=noModel | dark | `IOSBotNew/platform-ios__state-noModel.dark.png` |
| platform=ios, state=noModel | light | `IOSBotNew/platform-ios__state-noModel.light.png` |
| platform=android, state=ready | dark | `IOSBotNew/platform-android__state-ready.dark.png` |
| platform=android, state=ready | light | `IOSBotNew/platform-android__state-ready.light.png` |
| platform=android, state=places | dark | `IOSBotNew/platform-android__state-places.dark.png` |
| platform=android, state=places | light | `IOSBotNew/platform-android__state-places.light.png` |
| platform=android, state=models | dark | `IOSBotNew/platform-android__state-models.dark.png` |
| platform=android, state=models | light | `IOSBotNew/platform-android__state-models.light.png` |
| platform=android, state=thinking | dark | `IOSBotNew/platform-android__state-thinking.dark.png` |
| platform=android, state=thinking | light | `IOSBotNew/platform-android__state-thinking.light.png` |
| platform=android, state=chosen | dark | `IOSBotNew/platform-android__state-chosen.dark.png` |
| platform=android, state=chosen | light | `IOSBotNew/platform-android__state-chosen.light.png` |
| platform=android, state=key | dark | `IOSBotNew/platform-android__state-key.dark.png` |
| platform=android, state=key | light | `IOSBotNew/platform-android__state-key.light.png` |
| platform=android, state=cloud | dark | `IOSBotNew/platform-android__state-cloud.dark.png` |
| platform=android, state=cloud | light | `IOSBotNew/platform-android__state-cloud.light.png` |
| platform=android, state=noModel | dark | `IOSBotNew/platform-android__state-noModel.dark.png` |
| platform=android, state=noModel | light | `IOSBotNew/platform-android__state-noModel.light.png` |

## Shared components

- **IOSBotsList** (theme={{theme}}, platform={{platform}})
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.who}}, size=24)
- **MarkIcon** (theme={{theme}}, platform={{platform}}, who={{r.mark}}, size=20)

## Token

`--accent`, `--fg`, `--fg-bot-5`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-sans`, `--line-hair`, `--surface-canvas`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- main aria-label=“New Bot”
  - component **IOSBotsList**
  - section role=“dialog” aria-label=“{{title}}” aria-modal=“true”
    - header
      - if `{{list}}`
        - button aria-label=“Back” type=“button”
          - svg
      - h2 “{{title}}”
      - button aria-label=“Close” type=“button”
        - svg
    - if `{{form}}`
      - button aria-label=“Change avatar” type=“button”
        - svg
      - input aria-label=“Name”
    - each `{{groups}}` as `g`
      - if `{{g.label}}`
        - h3
          - “{{g.label}}”
          - “{{g.aside}}”
      - div role=“{{g.role}}” aria-label=“{{g.name}}”
        - each `{{g.rows}}` as `r`
          - button role=“{{r.role}}” aria-checked=“{{r.checked}}” type=“button”
            - if `{{r.who}}`
              - component **MarkIcon**
            - “{{r.name}}”
            - if `{{r.line}}` “{{r.line}}”
            - if `{{r.mark}}`
              - component **MarkIcon**
            - if `{{r.value}}` “{{r.value}}”
            - if `{{r.opens}}`
              - svg
            - if `{{r.on}}`
              - svg
    - if `{{foot}}`
      - p “{{foot}}”
    - if `{{form}}`
      - button type=“button” “Create Bot”

## Copy

### Template

- “New Bot”
- “Back”
- “Close”
- “Change avatar”
- “Name”
- “Create Bot”

### Script (default data and state-switched copy)

- “M”
- “New Bot”
- “Computer”
- “MacBook Pro”
- “While it is awake”
- “Mac mini”
- “Cloud computer”
- “Always on”
- “Model”
- “Default”
- “Whatever Codex is set to”
- “GPT-6.2-Sol”
- “GPT-6.2-Astra”
- “GPT-6-Luna”
- “Codex”
- “Your plan”
- “DeepSeek Chat”
- “DeepSeek Reasoner”
- “DeepSeek”
- “API key”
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
- “More thinking takes longer and uses more of your plan.”
- “Choose…”
- “Codex · Default”
- “Nova cannot answer before it has one. You can choose it later.”
- “Works even when your computer sleeps. Pro · 4 h 12 min left today.”
- “Works while MacBook Pro is awake,”
- “with your DeepSeek key.”
- “on your Codex plan.”
