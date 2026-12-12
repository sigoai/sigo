<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Update complete (DeskUpdateComplete)

- Source: [DeskUpdateComplete.dc.html](../DeskUpdateComplete.dc.html)
- Source hash: `sha256:19a789571f46a6f3`
- Page title: Desktop · Update complete
- Group: Desktop / Web
- Preview size: 308 × 87
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | desktop | implemented | 1 |

State screenshots (run `pnpm design:render DeskUpdateComplete` into `docs/design/export/DeskUpdateComplete/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `DeskUpdateComplete/default.dark.png` |
| default | light | `DeskUpdateComplete/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg`, `--fg-muted`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-card`, `--surface-canvas`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section
  - svg
  - div role=“status” “Updated to 0.2.0”
  - button type=“button” “Release notes”
  - button aria-label=“Close notification” type=“button”
    - svg

## Copy

### Template

- “Updated to 0.2.0”
- “Release notes”
- “Close notification”

### Script (default data and state-switched copy)

The script has no copy.
