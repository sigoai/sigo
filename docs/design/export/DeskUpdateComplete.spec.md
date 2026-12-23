<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Update complete (DeskUpdateComplete)

- Source: [DeskUpdateComplete.dc.html](../DeskUpdateComplete.dc.html)
- Source hash: `sha256:762f2b1142c804a8`
- Page title: Desktop · After an update
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | desktop | partial | 1 |

State screenshots (run `pnpm design:render DeskUpdateComplete` into `docs/design/export/DeskUpdateComplete/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `DeskUpdateComplete/default.dark.png` |
| default | light | `DeskUpdateComplete/default.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, toast={{toast}})

## Token

`--fg`, `--font-sans`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Sigo is updated to 0.2.0”
- “Your agents kept running”
- “Release notes”
