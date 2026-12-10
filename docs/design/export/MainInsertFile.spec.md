<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Insert file (MainInsertFile)

- Source: [MainInsertFile.dc.html](../MainInsertFile.dc.html)
- Source hash: `sha256:f5979f5f7ec771f3`
- Page title: Sigo Workbench · Insert file
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `step` | enum | menu / drop / localDrop / observingDrop / uploading / done / failed / unknown | "menu" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| step=menu / drop / uploading / done / failed / unknown | desktop | not-started | 0 |
| step=localDrop | desktop | implemented | 1 |
| step=observingDrop | desktop | implemented | 1 |
| step=menu / drop / uploading / done / failed / unknown | web | not-started | 0 |

State screenshots (run `pnpm design:render MainInsertFile` into `docs/design/export/MainInsertFile/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| step=menu | dark | `MainInsertFile/step-menu.dark.png` |
| step=menu | light | `MainInsertFile/step-menu.light.png` |
| step=drop | dark | `MainInsertFile/step-drop.dark.png` |
| step=drop | light | `MainInsertFile/step-drop.light.png` |
| step=uploading | dark | `MainInsertFile/step-uploading.dark.png` |
| step=uploading | light | `MainInsertFile/step-uploading.light.png` |
| step=done | dark | `MainInsertFile/step-done.dark.png` |
| step=done | light | `MainInsertFile/step-done.light.png` |
| step=failed | dark | `MainInsertFile/step-failed.dark.png` |
| step=failed | light | `MainInsertFile/step-failed.light.png` |
| step=unknown | dark | `MainInsertFile/step-unknown.dark.png` |
| step=unknown | light | `MainInsertFile/step-unknown.light.png` |
| step=localDrop | dark | `MainInsertFile/step-localDrop.dark.png` |
| step=localDrop | light | `MainInsertFile/step-localDrop.light.png` |
| step=observingDrop | dark | `MainInsertFile/step-observingDrop.dark.png` |
| step=observingDrop | light | `MainInsertFile/step-observingDrop.light.png` |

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

- “Release to send crash report.log to vps-tokyo”
- “Saved to the directory next to the terminal; the path is inserted when done, without auto-Enter”
- “Insert path into zsh”
- “Won't press Enter”
- “Take control to insert”
- “Sending crash report.log”
- “Path inserted”
- “crash report.log · 4.2 MB”
- “~/.local/state/herdr/files/t7/'crash report.log' written to the command line; you can keep editing before pressing Enter”
- “Could not send crash report.log”
- “Connection to vps-tokyo dropped; the file was not saved and no path was written. If it exceeds the target machine’s size limit, the limit is explained here too”
- “Path may have been inserted”
- “crash report.log”
- “Connection dropped before confirmation. Check the terminal command line first, then decide whether to insert again”
- “git:(feat/sigo-13) gst”
- “nothing to commit, working tree clean”
- “git:(feat/sigo-13) tail -n 200 ~/.local/state/herdr/files/t7/'crash report.log'”
