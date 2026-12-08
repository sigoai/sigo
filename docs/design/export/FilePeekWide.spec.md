<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · File peek (wide window) (FilePeekWide)

- Source: [FilePeekWide.dc.html](../FilePeekWide.dc.html)
- Source hash: `sha256:365256d1e7c17d07`
- Page title: Sigo Workbench · File peek (wide window)
- Group: Desktop / Web
- Preview size: 1920 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `peek` | enum | diff / selection | "diff" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| peek=diff | desktop | implemented | 1 |
| peek=selection | desktop | implemented | 0 |
| peek=diff | web | implemented | 1 |
| peek=selection | web | implemented | 0 |

State screenshots (run `pnpm design:render FilePeekWide` into `docs/design/export/FilePeekWide/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| peek=diff | dark | `FilePeekWide/peek-diff.dark.png` |
| peek=diff | light | `FilePeekWide/peek-diff.light.png` |
| peek=selection | dark | `FilePeekWide/peek-selection.dark.png` |
| peek=selection | light | `FilePeekWide/peek-selection.light.png` |

## Shared components

- **FilePeek** (theme={{theme}}, peek={{peek}}, wide={{wide}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **FilePeek**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
