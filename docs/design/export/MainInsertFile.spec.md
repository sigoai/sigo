<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Insert file (MainInsertFile)

- Source: [MainInsertFile.dc.html](../MainInsertFile.dc.html)
- Source hash: `sha256:5f05063a4c38144d`
- Page title: Sigo Workbench · Insert file
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `step` | enum | menu / drop / localDrop / observingDrop / uploading / done / batch / failed / unknown | "menu" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| step=menu | desktop | not-started | 0 |
| step=localDrop | desktop | implemented | 1 |
| step=observingDrop | desktop | implemented | 1 |
| step=menu | web | not-started | 0 |
| step=drop | desktop | implemented | 1 |
| step=uploading / done / batch / failed / unknown | desktop | implemented | 1 |
| step=drop | web | implemented | 1 |
| step=uploading / done / batch / failed / unknown | web | implemented | 1 |
| step=observingDrop | web | implemented | 1 |

State screenshots (run `pnpm design:render MainInsertFile` into `docs/design/export/MainInsertFile/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| step=menu | dark | `MainInsertFile/step-menu.dark.png` |
| step=menu | light | `MainInsertFile/step-menu.light.png` |
| step=localDrop | dark | `MainInsertFile/step-localDrop.dark.png` |
| step=localDrop | light | `MainInsertFile/step-localDrop.light.png` |
| step=observingDrop | dark | `MainInsertFile/step-observingDrop.dark.png` |
| step=observingDrop | light | `MainInsertFile/step-observingDrop.light.png` |
| step=drop | dark | `MainInsertFile/step-drop.dark.png` |
| step=drop | light | `MainInsertFile/step-drop.light.png` |
| step=uploading | dark | `MainInsertFile/step-uploading.dark.png` |
| step=uploading | light | `MainInsertFile/step-uploading.light.png` |
| step=done | dark | `MainInsertFile/step-done.dark.png` |
| step=done | light | `MainInsertFile/step-done.light.png` |
| step=batch | dark | `MainInsertFile/step-batch.dark.png` |
| step=batch | light | `MainInsertFile/step-batch.light.png` |
| step=failed | dark | `MainInsertFile/step-failed.dark.png` |
| step=failed | light | `MainInsertFile/step-failed.light.png` |
| step=unknown | dark | `MainInsertFile/step-unknown.dark.png` |
| step=unknown | light | `MainInsertFile/step-unknown.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=zsh, claude-view=terminal, pane-props={{paneProps}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Upload to target and insert path”
- “Won't press Enter”
- “Insert path into zsh”
- “Take control to insert”
- “Sending crash report.log”
- “Path inserted”
- “Could not insert paths”
- “large.log exceeds the 8 MiB limit.”
- “Path may have been inserted”
- “Check the terminal command line before trying again.”
- “git:(feat/sigo-13) gst”
- “nothing to commit, working tree clean”
- “git:(feat/sigo-13) tail -n 200 ~/.local/state/herdr/files/t7/'crash report.log'”
