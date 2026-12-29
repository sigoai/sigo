<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · iPhone Duo upright (DuoUpright)

- Source: [DuoUpright.dc.html](../DuoUpright.dc.html)
- Source hash: `sha256:40f8c5bd51fcb101`
- Page title: iPad · Home and an agent
- Group: iOS
- Preview size: 669 × 951
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | terminals / question / laptop / laptopTerminal | "terminals" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=terminals / question | ios | partial | 0 |
| state=laptop / laptopTerminal | ios | not-started | 0 |

State screenshots (run `pnpm design:render DuoUpright` into `docs/design/export/DuoUpright/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=terminals | dark | `DuoUpright/state-terminals.dark.png` |
| state=terminals | light | `DuoUpright/state-terminals.light.png` |
| state=question | dark | `DuoUpright/state-question.dark.png` |
| state=question | light | `DuoUpright/state-question.light.png` |
| state=laptop | dark | `DuoUpright/state-laptop.dark.png` |
| state=laptop | light | `DuoUpright/state-laptop.light.png` |
| state=laptopTerminal | dark | `DuoUpright/state-laptopTerminal.dark.png` |
| state=laptopTerminal | light | `DuoUpright/state-laptopTerminal.light.png` |

## Shared components

- **PhoneTerminals** (theme={{theme}}, platform=ios, state=open, h=951, top=82)
- **IOSChat** (theme={{theme}}, platform=ios, state=question, w=669, h=951, top=82, fold={{fold}})
- **IOSTerminal** (theme={{theme}}, platform=ios, state=typing, w=669, h=951, top=82, fold={{fold}})

## Token

`--fg`, `--fill-key-active`, `--surface-canvas`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{terminals}}`
  - component **PhoneTerminals**
- if `{{chat}}`
  - component **IOSChat**
- if `{{terminal}}`
  - component **IOSTerminal**
- “9:41”
- if `{{fold}}`

## Copy

### Template

- “9:41”

### Script (default data and state-switched copy)

The script has no copy.
