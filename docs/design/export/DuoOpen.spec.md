<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · iPhone Duo open (DuoOpen)

- Source: [DuoOpen.dc.html](../DuoOpen.dc.html)
- Source hash: `sha256:3f2826975ee09d8f`
- Page title: iPad · Home and an agent
- Group: iOS
- Preview size: 951 × 669
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | question / book / terminal / whole / bots / tasks / calm / spaces / compose / settings | "question" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=question / book / terminal / whole / bots / tasks / calm / spaces / compose / settings | ios | partial | 1 |

State screenshots (run `pnpm design:render DuoOpen` into `docs/design/export/DuoOpen/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=question | dark | `DuoOpen/state-question.dark.png` |
| state=question | light | `DuoOpen/state-question.light.png` |
| state=book | dark | `DuoOpen/state-book.dark.png` |
| state=book | light | `DuoOpen/state-book.light.png` |
| state=terminal | dark | `DuoOpen/state-terminal.dark.png` |
| state=terminal | light | `DuoOpen/state-terminal.light.png` |
| state=whole | dark | `DuoOpen/state-whole.dark.png` |
| state=whole | light | `DuoOpen/state-whole.light.png` |
| state=bots | dark | `DuoOpen/state-bots.dark.png` |
| state=bots | light | `DuoOpen/state-bots.light.png` |
| state=tasks | dark | `DuoOpen/state-tasks.dark.png` |
| state=tasks | light | `DuoOpen/state-tasks.light.png` |
| state=calm | dark | `DuoOpen/state-calm.dark.png` |
| state=calm | light | `DuoOpen/state-calm.light.png` |
| state=spaces | dark | `DuoOpen/state-spaces.dark.png` |
| state=spaces | light | `DuoOpen/state-spaces.light.png` |
| state=compose | dark | `DuoOpen/state-compose.dark.png` |
| state=compose | light | `DuoOpen/state-compose.light.png` |
| state=settings | dark | `DuoOpen/state-settings.dark.png` |
| state=settings | light | `DuoOpen/state-settings.light.png` |

## Shared components

- **PhoneTerminals** (theme={{theme}}, platform=ios, state={{listState}}, h=669, top=14, open={{open}}, tabs=false)
- **IOSBotsList** (theme={{theme}}, platform=ios, state=populated, w=475, h=669, top=14, open=Iris, tabs=false)
- **IOSTasks** (theme={{theme}}, platform=ios, w=475, h=669, top=14, tabs=false, open=none)
- **IOSChat** (theme={{theme}}, platform=ios, state=question, w={{pageW}}, h=669, top=14, pane=side)
- **IOSTerminal** (theme={{theme}}, platform=ios, state=question, w={{pageW}}, h=669, top=14, pane=side)
- **IOSBotChat** (theme={{theme}}, platform=ios, state=guardrail, w={{pageW}}, h=669, top=14, pane=side)
- **EmptyArt** (theme={{theme}}, shape=mark)
- **DuoColumn** (theme={{theme}}, platform=ios, page={{column}}, tab={{tab}}, calm={{quiet}}, h=669)
- **IOSSpaces** (theme={{theme}}, platform=ios, state=open, popover=true, h=593)
- **IOSCompose** (theme={{theme}}, platform=ios, state=written, w=951, h=669)
- **IOSSettings** (theme={{theme}}, platform=ios, state=appearance, w=951, h=669, fold=true)

## Token

`--fg`, `--fg-muted`, `--fill-key-active`, `--line`, `--surface-canvas`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{list}}`
  - section aria-label=“List”
    - if `{{terminals}}`
      - component **PhoneTerminals**
    - if `{{bots}}`
      - component **IOSBotsList**
    - if `{{tasks}}`
      - component **IOSTasks**
- section aria-label=“Open”
  - if `{{chat}}`
    - component **IOSChat**
  - if `{{terminal}}`
    - component **IOSTerminal**
  - if `{{bots}}`
    - component **IOSBotChat**
  - if `{{calm}}`
    - component **EmptyArt**
    - h2 “Nothing needs you”
    - p “Open a terminal to see how it goes.”
- component **DuoColumn**
- if `{{spaces}}`
  - component **IOSSpaces**
- if `{{compose}}`
  - component **IOSCompose**
- if `{{book}}`
- if `{{settings}}`
  - component **IOSSettings**

## Copy

### Template

- “List”
- “Open”
- “Nothing needs you”
- “Open a terminal to see how it goes.”

### Script (default data and state-switched copy)

- “SIGO-13 wrap-up”
