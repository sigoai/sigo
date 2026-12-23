<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · EmptyArt picture of an empty page (EmptyArt)

- Source: [EmptyArt.dc.html](../EmptyArt.dc.html)
- Source hash: `sha256:d7a1565a7fd6265e`
- Page title: Component · Empty page art
- Group: Shared components
- Preview size: 320 × 320
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `shape` | enum | mark / terminal / computer / power / folder / tasks / page / design | "mark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| shape=mark / terminal / computer | desktop | partial | 0 |
| shape=power / folder / tasks / page / design | desktop | not-started | 0 |

State screenshots (run `pnpm design:render EmptyArt` into `docs/design/export/EmptyArt/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| shape=mark | dark | `EmptyArt/shape-mark.dark.png` |
| shape=mark | light | `EmptyArt/shape-mark.light.png` |
| shape=terminal | dark | `EmptyArt/shape-terminal.dark.png` |
| shape=terminal | light | `EmptyArt/shape-terminal.light.png` |
| shape=computer | dark | `EmptyArt/shape-computer.dark.png` |
| shape=computer | light | `EmptyArt/shape-computer.light.png` |
| shape=power | dark | `EmptyArt/shape-power.dark.png` |
| shape=power | light | `EmptyArt/shape-power.light.png` |
| shape=folder | dark | `EmptyArt/shape-folder.dark.png` |
| shape=folder | light | `EmptyArt/shape-folder.light.png` |
| shape=tasks | dark | `EmptyArt/shape-tasks.dark.png` |
| shape=tasks | light | `EmptyArt/shape-tasks.light.png` |
| shape=page | dark | `EmptyArt/shape-page.dark.png` |
| shape=page | light | `EmptyArt/shape-page.light.png` |
| shape=design | dark | `EmptyArt/shape-design.dark.png` |
| shape=design | light | `EmptyArt/shape-design.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- svg

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “M”
- “0Z”
