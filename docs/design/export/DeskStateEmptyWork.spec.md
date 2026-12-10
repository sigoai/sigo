<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Empty workbench (DeskStateEmptyWork)

- Source: [DeskStateEmptyWork.dc.html](../DeskStateEmptyWork.dc.html)
- Source hash: `sha256:1cdcc10a468f1c65`
- Page title: Sigo · Empty workbench
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | noTerminals / noCore | "noTerminals" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| kind=noTerminals | desktop | implemented | 0 |
| kind=noCore | desktop | implemented | 0 |

State screenshots (run `pnpm design:render DeskStateEmptyWork` into `docs/design/export/DeskStateEmptyWork/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=noTerminals | dark | `DeskStateEmptyWork/kind-noTerminals.dark.png` |
| kind=noTerminals | light | `DeskStateEmptyWork/kind-noTerminals.light.png` |
| kind=noCore | dark | `DeskStateEmptyWork/kind-noCore.dark.png` |
| kind=noCore | light | `DeskStateEmptyWork/kind-noCore.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, bots=signedOut, panes={{panes}}, work-empty={{workEmpty}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “herdr-core not found”
- “Sigo looks for the default core at ~/.local/state/herdr/core.sock. Start herdr-core, or choose another core in Settings.”
- “Find again”
- “Choose core in Settings”
- “No terminals yet”
- “Terminals run on this computer and keep running when you close Sigo.”
- “New terminal”
