<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChangeCounts lines added and removed (ChangeCounts)

- Source: [ChangeCounts.dc.html](../ChangeCounts.dc.html)
- Source hash: `sha256:56bef4da6d982147`
- Page title: Component · Lines added and removed
- Group: Shared components
- Preview size: 96 × 16
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `added` | data | — | — |
| `removed` | data | — | — |
| `title` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | desktop | partial | 0 |

State screenshots (run `pnpm design:render ChangeCounts` into `docs/design/export/ChangeCounts/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `ChangeCounts/default.dark.png` |
| default | light | `ChangeCounts/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg-diff-added`, `--fg-diff-removed`, `--font-sans`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- span role=“img” aria-label=“{{label}}” title=“{{title}}”
  - if `{{added}}` “{{added}}”
  - if `{{removed}}` “{{removed}}”

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “en-US”
- “lines added,”
