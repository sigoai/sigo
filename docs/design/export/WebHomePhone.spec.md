<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Home page on a phone (WebHomePhone)

- Source: [WebHomePhone.dc.html](../WebHomePhone.dc.html)
- Source hash: `sha256:9fcc509ff3ea7392`
- Page title: Sigo: AI workbench for coding agents
- Group: Desktop / Web
- Preview size: 390 × 1350
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "light" |
| `store` | enum | ios / android | "ios" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| store=ios / android | web | implemented | 0 |

State screenshots (run `pnpm design:render WebHomePhone` into `docs/design/export/WebHomePhone/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| store=ios | dark | `WebHomePhone/store-ios.dark.png` |
| store=ios | light | `WebHomePhone/store-ios.light.png` |
| store=android | dark | `WebHomePhone/store-android.dark.png` |
| store=android | light | `WebHomePhone/store-android.light.png` |

## Shared components

- **WebHome** (theme={{theme}}, visitor={{store}}, sky-w=390, sky-h=355)

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **WebHome**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
