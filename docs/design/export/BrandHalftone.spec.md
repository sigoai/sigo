<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Brand · Sigo mark (final) (BrandHalftone)

- Source: [BrandHalftone.dc.html](../BrandHalftone.dc.html)
- Source hash: `sha256:0c2b3df5ba5bf4f3`
- Page title: Sigo mark
- Group: Brand
- Preview size: 1440 × 1180
- Theme: fixed appearance (the board has no theme attribute)

## State table

Board attributes (`data-props` in the canvas attribute editor):

The board has no attributes.

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | desktop | implemented | 0 |
| — | web | implemented | 0 |
| — | ios | implemented | 0 |
| — | android | implemented | 0 |

State screenshots (run `pnpm design:render BrandHalftone` into `docs/design/export/BrandHalftone/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | fixed | `BrandHalftone/default.fixed.png` |

## Shared components

Does not reference shared components.

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- header
  - h1 “Sigo mark · Halftone-circle S (final)”
  - p “13×13 dots, all inside one circle; dot size eases with distance from S (contrast 0.55); both ends of S carry a slight spiral arm (0.12); background dots fade toward the edges. Monochrome. Wordmark JetBrains Mono 600, letter-spacing 0.32em. Use the small-size version at 32px and below.”
- section aria-label=“Horizontal lockup, dark”
  - svg
  - “SIGO”
- section aria-label=“Loading animation”
  - h2 “Loading / thinking”
  - “Lights up from S, spreading ring by ring along the arms, pauses, then dims, like a breathing galaxy.”
  - svg
  - svg
- section aria-label=“Light lockup”
  - svg
  - “SIGO”
  - svg
  - “SIGO”
- section aria-label=“App icon”
  - h2 “App icon”
  - each `{{icons}}` as `i`
    - svg
    - “{{i.label}}”
- section aria-label=“Small sizes”
  - h2 “Small-size version (32px and below)”
  - “Background dots removed; only the large dots on S and an outer ring remain. At 16px, S and the circle still read.”
  - each `{{ladder}}` as `l`
    - svg
    - “{{l.px}}”
  - svg
  - svg
  - svg
  - “Menu bar”
  - svg
  - “Sigo”
  - svg
  - “Sigo”

## Copy

### Template

- “Sigo mark · Halftone-circle S (final)”
- “13×13 dots, all inside one circle; dot size eases with distance from S (contrast 0.55); both ends of S carry a slight spiral arm (0.12); background dots fade toward the edges. Monochrome. Wordmark JetBrains Mono 600, letter-spacing 0.32em. Use the small-size version at 32px and below.”
- “Horizontal lockup, dark”
- “SIGO”
- “Loading animation”
- “Loading / thinking”
- “Lights up from S, spreading ring by ring along the arms, pauses, then dims, like a breathing galaxy.”
- “Light lockup”
- “App icon”
- “Small sizes”
- “Small-size version (32px and below)”
- “Background dots removed; only the large dots on S and an outer ring remain. At 16px, S and the circle still read.”
- “Menu bar”
- “Sigo”

### Script (default data and state-switched copy)

- “M”
