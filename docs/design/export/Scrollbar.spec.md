<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · Scrollbar the one scroll bar of the desktop (Scrollbar)

- Source: [Scrollbar.dc.html](../Scrollbar.dc.html)
- Source hash: `sha256:5a74bce5a56e531e`
- Page title: Component · Scroll bar
- Group: Shared components
- Preview size: 8 × 96
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | shown / hover | "shown" |
| `height` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=shown / hover | desktop | partial | 0 |

State screenshots (run `pnpm design:render Scrollbar` into `docs/design/export/Scrollbar/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=shown | dark | `Scrollbar/state-shown.dark.png` |
| state=shown | light | `Scrollbar/state-shown.light.png` |
| state=hover | dark | `Scrollbar/state-hover.dark.png` |
| state=hover | light | `Scrollbar/state-hover.light.png` |

## Shared components

Does not reference shared components.

## Token

`--radius-capsule`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

The template is empty.

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
