<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Models (DeskModels)

- Source: [DeskModels.dc.html](../DeskModels.dc.html)
- Source hash: `sha256:d9a896411379caae`
- Page title: Desktop · Models
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `source` | enum | free / freeUsedUp / ownKey / keyRejected | "free" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, source=free / freeUsedUp / ownKey / keyRejected | desktop | not-started | 0 |
| platform=web, source=free / freeUsedUp / ownKey / keyRejected | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskModels` into `docs/design/export/DeskModels/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, source=free | dark | `DeskModels/platform-desktop__source-free.dark.png` |
| platform=desktop, source=free | light | `DeskModels/platform-desktop__source-free.light.png` |
| platform=desktop, source=freeUsedUp | dark | `DeskModels/platform-desktop__source-freeUsedUp.dark.png` |
| platform=desktop, source=freeUsedUp | light | `DeskModels/platform-desktop__source-freeUsedUp.light.png` |
| platform=desktop, source=ownKey | dark | `DeskModels/platform-desktop__source-ownKey.dark.png` |
| platform=desktop, source=ownKey | light | `DeskModels/platform-desktop__source-ownKey.light.png` |
| platform=desktop, source=keyRejected | dark | `DeskModels/platform-desktop__source-keyRejected.dark.png` |
| platform=desktop, source=keyRejected | light | `DeskModels/platform-desktop__source-keyRejected.light.png` |
| platform=web, source=free | dark | `DeskModels/platform-web__source-free.dark.png` |
| platform=web, source=free | light | `DeskModels/platform-web__source-free.light.png` |
| platform=web, source=freeUsedUp | dark | `DeskModels/platform-web__source-freeUsedUp.dark.png` |
| platform=web, source=freeUsedUp | light | `DeskModels/platform-web__source-freeUsedUp.light.png` |
| platform=web, source=ownKey | dark | `DeskModels/platform-web__source-ownKey.dark.png` |
| platform=web, source=ownKey | light | `DeskModels/platform-web__source-ownKey.light.png` |
| platform=web, source=keyRejected | dark | `DeskModels/platform-web__source-keyRejected.dark.png` |
| platform=web, source=keyRejected | light | `DeskModels/platform-web__source-keyRejected.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}}, bots=populated)
- **DeskSettingsNav** (theme={{theme}}, page=models, platform={{platform}}, plan-tag=Free)

## Token

`--accent`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-tile`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-card-dim`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“true”
  - aside
    - h2 “Settings”
    - component **DeskSettingsNav**
  - header
    - h3 “Models”
    - button aria-label=“Close settings” type=“button”
      - svg
  - main
    - p “Models aren’t part of your plan: Sigo doesn’t sell model usage. Start on Sigo’s free model, or connect your own and your provider bills you directly.”
    - section
      - h2 “Your Bots chat with”
      - div role=“radiogroup” aria-label=“Model source”
        - each `{{sources}}` as `s`
          - label
            - if `{{s.on}}`
              - input type=“radio”
            - if `{{s.off}}`
              - input type=“radio”
            - “{{s.name}}”
            - “{{s.tag}}”
            - “{{s.desc}}”
          - if `{{s.hasAction}}`
            - button type=“button” “{{s.action}}”
          - if `{{s.hasDetail}}`
            - “{{s.providerLetter}}”
            - “{{s.provider}}”
            - “{{s.keyLine}}”
            - “{{s.status}}”
            - button type=“button” “Replace key”
    - section
      - h2 “What runs on what”
      - each `{{uses}}` as `u`
        - “{{u.name}}”
        - “{{u.sub}}”
        - “{{u.value}}”
    - if `{{isFree}}`
      - p “The free model has a small daily allowance. When it runs out, chat pauses until 8:00 or until you connect your own model. Upgrading your plan doesn’t change it.”

## Copy

### Template

- “Settings”
- “Models”
- “Close settings”
- “Models aren’t part of your plan: Sigo doesn’t sell model usage. Start on Sigo’s free model, or connect your own and your provider bills you directly.”
- “Your Bots chat with”
- “Model source”
- “Replace key”
- “What runs on what”
- “The free model has a small daily allowance. When it runs out, chat pauses until 8:00 or until you connect your own model. Upgrading your plan doesn’t change it.”

### Script (default data and state-switched copy)

- “Sigo free model”
- “Ready to use, no setup. A small daily allowance, the same on every plan.”
- “For titles and summaries”
- “Used up · back at 8:00”
- “Available today”
- “Your own key”
- “Anthropic, OpenAI, DeepSeek or OpenRouter. No daily limit; your provider bills you.”
- “Add key”
- “Anthropic”
- “A”
- “sk-ant-•••• 4f2a · rejected 5 min ago”
- “sk-ant-•••• 4f2a · checked 2 min ago”
- “Coding plan”
- “Use a subscription you already pay for, such as OpenCode Go.”
- “Connect plan”
- “Rejected”
- “Working”
- “Chat with your Bots”
- “Includes Bots working in your Workspaces”
- “Paused · key rejected”
- “Your Anthropic key”
- “Paused until 8:00”
- “Routines”
- “Bots that run on a schedule or trigger”
- “Needs your own model”
- “Titles and summaries”
- “Small background chores”
