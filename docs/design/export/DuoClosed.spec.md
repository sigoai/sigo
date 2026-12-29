<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · iPhone Duo closed (DuoClosed)

- Source: [DuoClosed.dc.html](../DuoClosed.dc.html)
- Source hash: `sha256:f3372391574ca5de`
- Page title: iPad · Home and an agent
- Group: iOS
- Preview size: 466 × 678
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | terminals / question / terminal / bots / tasks / compose / settings | "terminals" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=terminals / question / terminal / bots / tasks / compose / settings | ios | not-started | 0 |

State screenshots (run `pnpm design:render DuoClosed` into `docs/design/export/DuoClosed/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=terminals | dark | `DuoClosed/state-terminals.dark.png` |
| state=terminals | light | `DuoClosed/state-terminals.light.png` |
| state=question | dark | `DuoClosed/state-question.dark.png` |
| state=question | light | `DuoClosed/state-question.light.png` |
| state=terminal | dark | `DuoClosed/state-terminal.dark.png` |
| state=terminal | light | `DuoClosed/state-terminal.light.png` |
| state=bots | dark | `DuoClosed/state-bots.dark.png` |
| state=bots | light | `DuoClosed/state-bots.light.png` |
| state=tasks | dark | `DuoClosed/state-tasks.dark.png` |
| state=tasks | light | `DuoClosed/state-tasks.light.png` |
| state=compose | dark | `DuoClosed/state-compose.dark.png` |
| state=compose | light | `DuoClosed/state-compose.light.png` |
| state=settings | dark | `DuoClosed/state-settings.dark.png` |
| state=settings | light | `DuoClosed/state-settings.light.png` |

## Shared components

- **PhoneTerminals** (theme={{theme}}, platform=ios, state=open, h=678, top=14, tabs=false, plus=false)
- **IOSChat** (theme={{theme}}, platform=ios, state=question, w=382, h=678, top=14, pane=side)
- **IOSTerminal** (theme={{theme}}, platform=ios, state=question, w=382, h=678, top=14, pane=side)
- **IOSBotsList** (theme={{theme}}, platform=ios, state=populated, w=382, h=678, top=14, tabs=false, plus=false)
- **IOSTasks** (theme={{theme}}, platform=ios, w=382, h=678, top=14, tabs=false)
- **DuoColumn** (theme={{theme}}, platform=ios, page={{column}}, h=678)
- **IOSCompose** (theme={{theme}}, platform=ios, state=written, w=466, h=678)
- **IOSSettings** (theme={{theme}}, platform=ios, state=open, w=466, h=678)

## Token

`--fg`, `--surface-canvas`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{terminals}}`
  - component **PhoneTerminals**
- if `{{chat}}`
  - component **IOSChat**
- if `{{terminal}}`
  - component **IOSTerminal**
- if `{{bots}}`
  - component **IOSBotsList**
- if `{{tasks}}`
  - component **IOSTasks**
- component **DuoColumn**
- if `{{compose}}`
  - component **IOSCompose**
- if `{{settings}}`
  - component **IOSSettings**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
