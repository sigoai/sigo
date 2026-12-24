<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Empty workbench (DeskStateEmptyWork)

- Source: [DeskStateEmptyWork.dc.html](../DeskStateEmptyWork.dc.html)
- Source hash: `sha256:f939d947afbdab54`
- Page title: Sigo · Empty workbench
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `kind` | enum | loading / loadingLong / noCore / noSpace / noSpaceSignedIn / emptySpace | "loading" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| kind=loading | desktop | partial | 0 |
| kind=noCore | desktop | partial | 1 |
| kind=loadingLong | desktop | partial | 0 |
| kind=noSpace / noSpaceSignedIn / emptySpace | desktop | partial | 1 |

State screenshots (run `pnpm design:render DeskStateEmptyWork` into `docs/design/export/DeskStateEmptyWork/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| kind=loading | dark | `DeskStateEmptyWork/kind-loading.dark.png` |
| kind=loading | light | `DeskStateEmptyWork/kind-loading.light.png` |
| kind=noCore | dark | `DeskStateEmptyWork/kind-noCore.dark.png` |
| kind=noCore | light | `DeskStateEmptyWork/kind-noCore.light.png` |
| kind=loadingLong | dark | `DeskStateEmptyWork/kind-loadingLong.dark.png` |
| kind=loadingLong | light | `DeskStateEmptyWork/kind-loadingLong.light.png` |
| kind=noSpace | dark | `DeskStateEmptyWork/kind-noSpace.dark.png` |
| kind=noSpace | light | `DeskStateEmptyWork/kind-noSpace.light.png` |
| kind=noSpaceSignedIn | dark | `DeskStateEmptyWork/kind-noSpaceSignedIn.dark.png` |
| kind=noSpaceSignedIn | light | `DeskStateEmptyWork/kind-noSpaceSignedIn.light.png` |
| kind=emptySpace | dark | `DeskStateEmptyWork/kind-emptySpace.dark.png` |
| kind=emptySpace | light | `DeskStateEmptyWork/kind-emptySpace.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, bots={{bots}}, inbox={{inbox}}, panes={{panes}}, work-empty={{workEmpty}}, work-notice={{notice}})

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

- “Mac mini”
- “Put your agents to work”
- “A Space is a folder where they keep working after you close Sigo.”
- “New Space”
- “What’s next in sigo?”
- “Start an agent, or open a terminal.”
- “Get this computer ready for agents”
- “Your terminals will keep running when you close the window.”
- “Set up”
- “Your terminals take longer than usual”
- “What is running is not affected.”
- “Try again”
