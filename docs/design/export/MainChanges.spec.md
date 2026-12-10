<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Changes view (MainChanges)

- Source: [MainChanges.dc.html](../MainChanges.dc.html)
- Source hash: `sha256:a434fac6d380ae30`
- Page title: Sigo Workbench · Changes view
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `changes` | enum | ready / empty / noRepo / unpreviewable / failed | "ready" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| changes=ready / empty / noRepo / unpreviewable / failed | desktop | not-started | 0 |
| changes=ready / empty / noRepo / unpreviewable / failed | web | not-started | 0 |

State screenshots (run `pnpm design:render MainChanges` into `docs/design/export/MainChanges/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| changes=ready | dark | `MainChanges/changes-ready.dark.png` |
| changes=ready | light | `MainChanges/changes-ready.light.png` |
| changes=empty | dark | `MainChanges/changes-empty.dark.png` |
| changes=empty | light | `MainChanges/changes-empty.light.png` |
| changes=noRepo | dark | `MainChanges/changes-noRepo.dark.png` |
| changes=noRepo | light | `MainChanges/changes-noRepo.light.png` |
| changes=unpreviewable | dark | `MainChanges/changes-unpreviewable.dark.png` |
| changes=unpreviewable | light | `MainChanges/changes-unpreviewable.light.png` |
| changes=failed | dark | `MainChanges/changes-failed.dark.png` |
| changes=failed | light | `MainChanges/changes-failed.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=claude, claude-view=changes, diff-stats={{diffStats}}, pane-props={{paneProps}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Binary file, no preview”
- “git gives no line counts for binary files, only lists them as changed; oversized text files (over 512 KB) keep their line counts, no preview”
