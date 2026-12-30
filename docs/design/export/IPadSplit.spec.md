<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iPad · Split view (IPadSplit)

- Source: [IPadSplit.dc.html](../IPadSplit.dc.html)
- Source hash: `sha256:ae6a85c33eb941c1`
- Page title: iPad · Home and an agent
- Group: iPad / Android
- Preview size: 1180 × 820
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | agent / keyboard / terminal / whole / changes / bots / tasks / calm / offline / spaces / compose / search / settings / settingsAccount / settingsPlan / settingsModels | "agent" |
| `w` | data | — | — |
| `h` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=agent / keyboard / terminal / whole / changes / bots / tasks / calm / offline / spaces / compose / search / settings / settingsAccount / settingsPlan / settingsModels | ipad | partial | 2 |

State screenshots (run `pnpm design:render IPadSplit` into `docs/design/export/IPadSplit/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=agent | dark | `IPadSplit/state-agent.dark.png` |
| state=agent | light | `IPadSplit/state-agent.light.png` |
| state=keyboard | dark | `IPadSplit/state-keyboard.dark.png` |
| state=keyboard | light | `IPadSplit/state-keyboard.light.png` |
| state=terminal | dark | `IPadSplit/state-terminal.dark.png` |
| state=terminal | light | `IPadSplit/state-terminal.light.png` |
| state=whole | dark | `IPadSplit/state-whole.dark.png` |
| state=whole | light | `IPadSplit/state-whole.light.png` |
| state=changes | dark | `IPadSplit/state-changes.dark.png` |
| state=changes | light | `IPadSplit/state-changes.light.png` |
| state=bots | dark | `IPadSplit/state-bots.dark.png` |
| state=bots | light | `IPadSplit/state-bots.light.png` |
| state=tasks | dark | `IPadSplit/state-tasks.dark.png` |
| state=tasks | light | `IPadSplit/state-tasks.light.png` |
| state=calm | dark | `IPadSplit/state-calm.dark.png` |
| state=calm | light | `IPadSplit/state-calm.light.png` |
| state=offline | dark | `IPadSplit/state-offline.dark.png` |
| state=offline | light | `IPadSplit/state-offline.light.png` |
| state=spaces | dark | `IPadSplit/state-spaces.dark.png` |
| state=spaces | light | `IPadSplit/state-spaces.light.png` |
| state=compose | dark | `IPadSplit/state-compose.dark.png` |
| state=compose | light | `IPadSplit/state-compose.light.png` |
| state=search | dark | `IPadSplit/state-search.dark.png` |
| state=search | light | `IPadSplit/state-search.light.png` |
| state=settings | dark | `IPadSplit/state-settings.dark.png` |
| state=settings | light | `IPadSplit/state-settings.light.png` |
| state=settingsAccount | dark | `IPadSplit/state-settingsAccount.dark.png` |
| state=settingsAccount | light | `IPadSplit/state-settingsAccount.light.png` |
| state=settingsPlan | dark | `IPadSplit/state-settingsPlan.dark.png` |
| state=settingsPlan | light | `IPadSplit/state-settingsPlan.light.png` |
| state=settingsModels | dark | `IPadSplit/state-settingsModels.dark.png` |
| state=settingsModels | light | `IPadSplit/state-settingsModels.light.png` |

## Shared components

- **PhoneTerminals** (theme={{theme}}, platform=ios, state={{listState}}, h={{h}}, top=24, open={{open}})
- **IOSBotsList** (theme={{theme}}, platform=ios, state=populated, w={{listW}}, h={{h}}, top=24, open=Iris)
- **IOSTasks** (theme={{theme}}, platform=ios, w={{listW}}, h={{h}}, top=24, open=none)
- **IOSSearch** (theme={{theme}}, platform=ios, state=results, w={{listW}}, h={{h}}, top=32, keyboard=false)
- **IOSChat** (theme={{theme}}, platform=ios, state={{chat}}, w={{pageW}}, h={{h}}, top=24, pane=beside, keys={{keys}})
- **IOSTerminal** (theme={{theme}}, platform=ios, state={{terminal}}, w={{pageW}}, h={{h}}, top=24, pane={{pane}})
- **IOSChanges** (theme={{theme}}, platform=ios, state=ready, w={{pageW}}, h={{h}}, top=24)
- **IOSBotChat** (theme={{theme}}, platform=ios, state=guardrail, w={{pageW}}, h={{h}}, top=24, pane=beside)
- **EmptyArt** (theme={{theme}}, shape=mark)
- **IOSSpaces** (theme={{theme}}, platform=ios, state=open, popover=true)
- **IOSCompose** (theme={{theme}}, platform=ios, state=written, w={{w}}, h={{h}})
- **IOSSettings** (theme={{theme}}, platform=ios, state={{settings}}, w={{w}}, h={{h}})

## Token

`--fg`, `--fg-muted`, `--line`, `--surface-canvas`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{list}}`
  - section aria-label=“{{listName}}”
    - if `{{terminals}}`
      - component **PhoneTerminals**
    - if `{{bots}}`
      - component **IOSBotsList**
    - if `{{tasks}}`
      - component **IOSTasks**
    - if `{{search}}`
      - component **IOSSearch**
- section aria-label=“{{page}}”
  - if `{{chat}}`
    - component **IOSChat**
  - if `{{terminal}}`
    - component **IOSTerminal**
  - if `{{changes}}`
    - component **IOSChanges**
  - if `{{bots}}`
    - component **IOSBotChat**
  - if `{{calm}}`
    - component **EmptyArt**
    - h2 “Nothing needs you”
    - p “Open a terminal to see how it goes.”
- if `{{spaces}}`
  - component **IOSSpaces**
- if `{{compose}}`
  - component **IOSCompose**
- if `{{settings}}`
  - component **IOSSettings**

## Copy

### Template

- “Nothing needs you”
- “Open a terminal to see how it goes.”

### Script (default data and state-switched copy)

- “Bots”
- “Tasks”
- “Search”
- “Terminals”
- “Metrics API”
- “Audit terminal shortcuts”
- “SIGO-13 wrap-up”
- “Iris”
- “Nothing open”
