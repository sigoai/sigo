<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Brand · Star field (BrandField)

- Source: [BrandField.dc.html](../BrandField.dc.html)
- Source hash: `sha256:7df0266c57a40a5d`
- Page title: Brand · Star field
- Group: Brand
- Preview size: 720 × 800
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `moment` | enum | field / needsYou / working / gathered | "needsYou" |
| `w` | data | — | — |
| `h` | data | — | — |
| `live` | data | — | — |
| `paused` | data | — | — |
| `frame` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| moment=field / needsYou / working / gathered | web | not-started | 0 |

State screenshots (run `pnpm design:render BrandField` into `docs/design/export/BrandField/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| moment=field | dark | `BrandField/moment-field.dark.png` |
| moment=field | light | `BrandField/moment-field.light.png` |
| moment=needsYou | dark | `BrandField/moment-needsYou.dark.png` |
| moment=needsYou | light | `BrandField/moment-needsYou.light.png` |
| moment=working | dark | `BrandField/moment-working.dark.png` |
| moment=working | light | `BrandField/moment-working.light.png` |
| moment=gathered | dark | `BrandField/moment-gathered.dark.png` |
| moment=gathered | light | `BrandField/moment-gathered.light.png` |

## Shared components

Does not reference shared components.

## Token

`--fg`, `--fg-muted`, `--font-mono`, `--status-attention`, `--surface-canvas`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{isStill}}`
  - svg

## Copy

### Template

- “Nothing needs you”

### Script (default data and state-switched copy)

- “(prefers-reduced-motion: reduce)”
- “Needs you”
- “Working”
- “Nothing needs you”
- “bf bf-plate”
- “M”
