<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Can't reach core (DeskStateCoreLost)

- Source: [DeskStateCoreLost.dc.html](../DeskStateCoreLost.dc.html)
- Source hash: `sha256:6c032b997f788aa2`
- Page title: Sigo workbench connection
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `phase` | enum | reconnecting / warning | "reconnecting" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| phase=reconnecting / warning | desktop | partial | 2 |

State screenshots (run `pnpm design:render DeskStateCoreLost` into `docs/design/export/DeskStateCoreLost/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| phase=reconnecting | dark | `DeskStateCoreLost/phase-reconnecting.dark.png` |
| phase=reconnecting | light | `DeskStateCoreLost/phase-reconnecting.light.png` |
| phase=warning | dark | `DeskStateCoreLost/phase-warning.dark.png` |
| phase=warning | light | `DeskStateCoreLost/phase-warning.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, dim-main={{dimPanes}}, work-notice={{notice}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Reconnecting to your terminals…”
- “Your terminals do not answer”
- “Your agents may still be running. What you see is from a minute ago.”
- “Reconnect”
