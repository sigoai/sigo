<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iPad · Portrait (IPadPortrait)

- Source: [IPadPortrait.dc.html](../IPadPortrait.dc.html)
- Source hash: `sha256:5a5ec004df1d88cc`
- Page title: iPad · Home and an agent
- Group: iPad / Android
- Preview size: 820 × 1180
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | agent / keyboard / terminal / whole / changes / bots / tasks / calm / offline / spaces / compose / search / settings | "agent" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=agent / keyboard / terminal / whole / changes / bots / tasks / calm / offline / spaces / compose / search / settings | ipad | not-started | 0 |

State screenshots (run `pnpm design:render IPadPortrait` into `docs/design/export/IPadPortrait/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=agent | dark | `IPadPortrait/state-agent.dark.png` |
| state=agent | light | `IPadPortrait/state-agent.light.png` |
| state=keyboard | dark | `IPadPortrait/state-keyboard.dark.png` |
| state=keyboard | light | `IPadPortrait/state-keyboard.light.png` |
| state=terminal | dark | `IPadPortrait/state-terminal.dark.png` |
| state=terminal | light | `IPadPortrait/state-terminal.light.png` |
| state=whole | dark | `IPadPortrait/state-whole.dark.png` |
| state=whole | light | `IPadPortrait/state-whole.light.png` |
| state=changes | dark | `IPadPortrait/state-changes.dark.png` |
| state=changes | light | `IPadPortrait/state-changes.light.png` |
| state=bots | dark | `IPadPortrait/state-bots.dark.png` |
| state=bots | light | `IPadPortrait/state-bots.light.png` |
| state=tasks | dark | `IPadPortrait/state-tasks.dark.png` |
| state=tasks | light | `IPadPortrait/state-tasks.light.png` |
| state=calm | dark | `IPadPortrait/state-calm.dark.png` |
| state=calm | light | `IPadPortrait/state-calm.light.png` |
| state=offline | dark | `IPadPortrait/state-offline.dark.png` |
| state=offline | light | `IPadPortrait/state-offline.light.png` |
| state=spaces | dark | `IPadPortrait/state-spaces.dark.png` |
| state=spaces | light | `IPadPortrait/state-spaces.light.png` |
| state=compose | dark | `IPadPortrait/state-compose.dark.png` |
| state=compose | light | `IPadPortrait/state-compose.light.png` |
| state=search | dark | `IPadPortrait/state-search.dark.png` |
| state=search | light | `IPadPortrait/state-search.light.png` |
| state=settings | dark | `IPadPortrait/state-settings.dark.png` |
| state=settings | light | `IPadPortrait/state-settings.light.png` |

## Shared components

- **IPadSplit** (theme={{theme}}, state={{state}}, w=820, h=1180)

## Token

`--surface-canvas`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **IPadSplit**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
