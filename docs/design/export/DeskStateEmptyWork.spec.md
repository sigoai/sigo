<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Empty workbench (DeskStateEmptyWork)

- Source: [DeskStateEmptyWork.dc.html](../DeskStateEmptyWork.dc.html)
- Source hash: `sha256:aeb7dd23dceb884b`
- Page title: Sigo · Empty workbench
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | loading / loadingLong / noCore | "loading" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| kind=loading | desktop | partial | 0 |
| kind=noCore | desktop | partial | 0 |
| kind=loadingLong | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskStateEmptyWork` into `docs/design/export/DeskStateEmptyWork/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=loading | dark | `DeskStateEmptyWork/kind-loading.dark.png` |
| kind=loading | light | `DeskStateEmptyWork/kind-loading.light.png` |
| kind=noCore | dark | `DeskStateEmptyWork/kind-noCore.dark.png` |
| kind=noCore | light | `DeskStateEmptyWork/kind-noCore.light.png` |
| kind=loadingLong | dark | `DeskStateEmptyWork/kind-loadingLong.dark.png` |
| kind=loadingLong | light | `DeskStateEmptyWork/kind-loadingLong.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, panes={{panes}}, work-empty={{workEmpty}}, work-notice={{notice}})

## Token

`--line`, `--radius-capsule`, `--radius-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{loading}}`
  - each `{{bones}}` as `b`
    - each `{{b.bars}}` as `w`

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Set up this computer to run agents”
- “Sigo adds a small helper that keeps your terminals running, also when the window is closed.”
- “Set up”
- “Your terminals take longer than usual”
- “What is running is not affected.”
- “Try again”
