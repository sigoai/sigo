<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Brand · Sigo mark component (BrandMark)

- Source: [BrandMark.dc.html](../BrandMark.dc.html)
- Source hash: `sha256:2f453d143fd23f90`
- Page title: Brand · Sigo mark component
- Group: Brand
- Preview size: 320 × 320
- Theme: fixed appearance (the board has no theme attribute)

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `paint` | enum | nebula / mono | "nebula" |
| `size` | data | — | — |
| `frame` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| paint=nebula / mono | web | not-started | 0 |

State screenshots (run `pnpm design:render BrandMark` into `docs/design/export/BrandMark/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| paint=nebula | fixed | `BrandMark/paint-nebula.fixed.png` |
| paint=mono | fixed | `BrandMark/paint-mono.fixed.png` |

## Shared components

Does not reference shared components.

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- span role=“img” aria-label=“Sigo”
  - if `{{isNebula}}`
    - svg
  - if `{{isMono}}`
    - svg

## Copy

### Template

- “Sigo”

### Script (default data and state-switched copy)

- “M”
