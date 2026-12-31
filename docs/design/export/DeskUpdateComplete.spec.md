<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Update complete (DeskUpdateComplete)

- Source: [DeskUpdateComplete.dc.html](../DeskUpdateComplete.dc.html)
- Source hash: `sha256:0c0202a8c54bb1d8`
- Page title: Desktop · After an update
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | updated / ready / available / required / requiredBusy / unsynced / unsyncedOld | "updated" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=updated / ready / available / required / requiredBusy / unsynced / unsyncedOld | desktop | partial | 1 |

State screenshots (run `pnpm design:render DeskUpdateComplete` into `docs/design/export/DeskUpdateComplete/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=updated | dark | `DeskUpdateComplete/state-updated.dark.png` |
| state=updated | light | `DeskUpdateComplete/state-updated.light.png` |
| state=ready | dark | `DeskUpdateComplete/state-ready.dark.png` |
| state=ready | light | `DeskUpdateComplete/state-ready.light.png` |
| state=available | dark | `DeskUpdateComplete/state-available.dark.png` |
| state=available | light | `DeskUpdateComplete/state-available.light.png` |
| state=required | dark | `DeskUpdateComplete/state-required.dark.png` |
| state=required | light | `DeskUpdateComplete/state-required.light.png` |
| state=requiredBusy | dark | `DeskUpdateComplete/state-requiredBusy.dark.png` |
| state=requiredBusy | light | `DeskUpdateComplete/state-requiredBusy.light.png` |
| state=unsynced | dark | `DeskUpdateComplete/state-unsynced.dark.png` |
| state=unsynced | light | `DeskUpdateComplete/state-unsynced.light.png` |
| state=unsyncedOld | dark | `DeskUpdateComplete/state-unsyncedOld.dark.png` |
| state=unsyncedOld | light | `DeskUpdateComplete/state-unsyncedOld.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, toast={{toast}}, update={{update}})

## Token

`--fg`, `--font-sans`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Sigo is updated to 0.2.0”
- “Your agents kept running”
- “Release notes”
- “Sigo 0.2.0 is ready”
- “Your agents keep running”
- “Restart”
- “Sigo 0.2.0 is available”
- “Download”
- “This version of Sigo is too old”
- “Update”
- “Updating Sigo”
- “Sigo restarts when 3 changes are synced”
- “Otherwise you may have to make them again”
- “Install anyway”
