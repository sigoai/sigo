<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Empty workbench (DeskStateEmptyWork)

- Source: [DeskStateEmptyWork.dc.html](../DeskStateEmptyWork.dc.html)
- Source hash: `sha256:8e82b812abfaba0c`
- Page title: Sigo · Empty workbench
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | loading / noTerminals / noCore | "noTerminals" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| kind=loading | desktop | partial | 0 |
| kind=noTerminals | desktop | partial | 0 |
| kind=noCore | desktop | partial | 0 |

State screenshots (run `pnpm design:render DeskStateEmptyWork` into `docs/design/export/DeskStateEmptyWork/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=loading | dark | `DeskStateEmptyWork/kind-loading.dark.png` |
| kind=loading | light | `DeskStateEmptyWork/kind-loading.light.png` |
| kind=noTerminals | dark | `DeskStateEmptyWork/kind-noTerminals.dark.png` |
| kind=noTerminals | light | `DeskStateEmptyWork/kind-noTerminals.light.png` |
| kind=noCore | dark | `DeskStateEmptyWork/kind-noCore.dark.png` |
| kind=noCore | light | `DeskStateEmptyWork/kind-noCore.light.png` |

## Shared components

- **DeskHome** (theme={{theme}}, state=firstUse)
- **DeskShell** (theme={{theme}}, bots=signedOut, panes={{panes}}, work-empty={{workEmpty}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{home}}`
  - component **DeskHome**
- if `{{workEmpty}}`
  - component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “herdr-core not found”
- “Start herdr-core, or choose another core in Settings.”
- “Find again”
- “Choose core in Settings”
- “Loading terminals”
- “Connecting to this computer and loading its workbench.”
