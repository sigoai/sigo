<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatAgentSettings chat agent settings (ChatAgentSettings)

- Source: [ChatAgentSettings.dc.html](../ChatAgentSettings.dc.html)
- Source hash: `sha256:401a662072db00c4`
- Page title: Component · Chat agent settings
- Group: Shared components
- Preview size: 640 × 600
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | claude / modelMenu / effortMenu / working / codex / codexModelMenu / codexEffortMenu / permissionsMenu | "claude" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=claude / modelMenu / effortMenu / working / codex / codexModelMenu / codexEffortMenu / permissionsMenu | desktop | implemented | 0 |
| state=claude / modelMenu / effortMenu / working / codex / codexModelMenu / codexEffortMenu / permissionsMenu | web | implemented | 0 |

State screenshots (run `pnpm design:render ChatAgentSettings` into `docs/design/export/ChatAgentSettings/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=claude | dark | `ChatAgentSettings/state-claude.dark.png` |
| state=claude | light | `ChatAgentSettings/state-claude.light.png` |
| state=modelMenu | dark | `ChatAgentSettings/state-modelMenu.dark.png` |
| state=modelMenu | light | `ChatAgentSettings/state-modelMenu.light.png` |
| state=effortMenu | dark | `ChatAgentSettings/state-effortMenu.dark.png` |
| state=effortMenu | light | `ChatAgentSettings/state-effortMenu.light.png` |
| state=working | dark | `ChatAgentSettings/state-working.dark.png` |
| state=working | light | `ChatAgentSettings/state-working.light.png` |
| state=codex | dark | `ChatAgentSettings/state-codex.dark.png` |
| state=codex | light | `ChatAgentSettings/state-codex.light.png` |
| state=codexModelMenu | dark | `ChatAgentSettings/state-codexModelMenu.dark.png` |
| state=codexModelMenu | light | `ChatAgentSettings/state-codexModelMenu.light.png` |
| state=codexEffortMenu | dark | `ChatAgentSettings/state-codexEffortMenu.dark.png` |
| state=codexEffortMenu | light | `ChatAgentSettings/state-codexEffortMenu.light.png` |
| state=permissionsMenu | dark | `ChatAgentSettings/state-permissionsMenu.dark.png` |
| state=permissionsMenu | light | `ChatAgentSettings/state-permissionsMenu.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-selected`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--surface-card`, `--surface-float`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{menuOpen}}`
  - div role=“menu” aria-label=“{{menu.title}}”
    - “{{menu.title}}”
    - each `{{menu.items}}` as `c`
      - if `{{c.ruleBefore}}`
        - div role=“separator”
      - div role=“menuitemradio” aria-checked=“{{c.checked}}”
        - “{{c.name}}”
        - “{{c.description}}”
        - if `{{c.isChecked}}`
          - svg
    - if `{{menu.hasMore}}`
      - div role=“separator”
      - div role=“menuitem”
        - “More models in terminal”
        - svg
    - if `{{menu.hasNote}}`
      - div role=“separator”
      - “{{menu.note}}”
- if `{{working}}`
  - div role=“tooltip” “Available when Claude is idle”
- button aria-label=“Add image or file” type=“button”
  - svg
- label
  - “Message {{agentName}}”
  - textarea placeholder=“Message {{agentName}}”
- if `{{working}}`
  - button aria-label=“Stop” type=“button” title=“Stop the agent's turn”
    - svg
- if `{{idle}}`
  - button aria-label=“Send” type=“button” title=“Send (⏎) · New line (⇧⏎)”
    - svg
- div role=“group” aria-label=“{{agent}} settings”
  - each `{{controls}}` as `c`
    - button aria-label=“{{c.aria}}” aria-expanded=“{{c.expanded}}” type=“button” title=“{{c.title}}”
      - “{{c.label}}”
      - svg
- button aria-label=“Usage: 5-hour 34%, weekly 12%” type=“button”
  - svg

## Copy

### Template

- “More models in terminal”
- “Available when Claude is idle”
- “Add image or file”
- “Message {{agentName}}”
- “Stop”
- “Stop the agent's turn”
- “Send”
- “Send (⏎) · New line (⇧⏎)”
- “{{agent}} settings”
- “Usage: 5-hour 34%, weekly 12%”

### Script (default data and state-switched copy)

- “Model”
- “GPT-6.1 Terra”
- “Effort”
- “Permissions”
- “Default”
- “Opus 5.5”
- “High”
- “Use the default model”
- “Opus”
- “Most capable for ambitious work”
- “Sonnet”
- “Most efficient for everyday tasks”
- “Haiku”
- “Fastest for quick answers”
- “Fable”
- “Most capable for your hardest and longest-running tasks”
- “Claude Code also keeps this as its default for new sessions”
- “Low”
- “Quick, straightforward implementation with minimal overhead”
- “Medium”
- “Balanced approach with standard implementation and testing”
- “Comprehensive implementation with extensive testing and documentation”
- “Extra high”
- “Deeper reasoning than high, just below max”
- “Max”
- “Maximum capability with deepest reasoning”
- “For this session only”
- “GPT-6.2-Sol”
- “Fast, go-to model for coding and everyday work.”
- “GPT-6.2-Astra”
- “Our most capable model for complex coding and professional work.”
- “Efficient model that excels at visual understanding and computer use.”
- “GPT-6.1-Sol”
- “Previous generation model for coding and everyday work.”
- “GPT-6-Astra”
- “Previous generation model for complex coding and professional work.”
- “GPT-6-Luna”
- “Fast and affordable model for easier tasks.”
- “Fast responses with lighter reasoning”
- “Balances speed and reasoning depth for everyday tasks”
- “Greater reasoning depth for complex problems”
- “Extra high reasoning depth for complex problems”
- “Maximum reasoning depth for the hardest problems”
- “Maximum reasoning with automatic task delegation”
- “Read Only”
- “Codex can read files in the current workspace. Approval is required to edit files or access the internet.”
- “Codex can read and edit files in the current workspace, and run commands. Approval is required to access the internet or edit other files.”
- “Full Access”
- “Codex can edit files outside this workspace and access the internet without asking for approval. Exercise caution when using.”
- “Codex”
- “Claude Code”
