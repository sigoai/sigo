<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Insert file (MainInsertFile)

- Source: [MainInsertFile.dc.html](../MainInsertFile.dc.html)
- Source hash: `sha256:ffa8ba539001c48a`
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
| step=observingDrop / drop / uploading / done / batch / failed / unknown | web | partial | 1 |
| step=menu | web | partial | 1 |
| step=menu | desktop | partial | 0 |
| step=localDrop | desktop | not-started | 0 |
| step=observingDrop | desktop | not-started | 0 |
| step=drop | desktop | not-started | 0 |
| step=uploading / done / batch / failed / unknown | desktop | partial | 0 |

State screenshots (run `pnpm design:render MainInsertFile` into `docs/design/export/MainInsertFile/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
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
| step=menu | dark | `MainInsertFile/step-menu.dark.png` |
| step=menu | light | `MainInsertFile/step-menu.light.png` |
| step=localDrop | dark | `MainInsertFile/step-localDrop.dark.png` |
| step=localDrop | light | `MainInsertFile/step-localDrop.light.png` |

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

- “Send to vps-tokyo and insert the path”
- “Nothing runs until you press ⏎.”
- “Insert the path”
- “Continue here and insert the path”
- “iPhone typed here last.”
- “Sending crash report.log to vps-tokyo”
- “The path is inserted”
- “It is a folder. Folders can only be inserted on this computer.”
- “large.log was not sent”
- “It is larger than 8 MB.”
- “The path may be in the line already”
- “The connection dropped. Look at the line before you insert it again.”
- “'/tmp/sigo/crash report.log'”
- “/tmp/sigo/api.log /tmp/sigo/web.log”
- “service-api · vps-tokyo”
- “zsh · service-api · vps-tokyo”
- “git:(main) ls”
- “Cargo.toml README.md api migrations scripts”
- “git:(main) tail -n 200”
