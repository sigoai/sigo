<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Workspace requests (DeskInboxWorkspaceItems)

- Source: [DeskInboxWorkspaceItems.dc.html](../DeskInboxWorkspaceItems.dc.html)
- Source hash: `sha256:9faa5407368777bf`
- Page title: Sigo Workbench · Inbox Workspace items
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | needsYou / overQuota / done | "needsYou" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=needsYou / overQuota / done | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskInboxWorkspaceItems` into `docs/design/export/DeskInboxWorkspaceItems/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=needsYou | dark | `DeskInboxWorkspaceItems/state-needsYou.dark.png` |
| state=needsYou | light | `DeskInboxWorkspaceItems/state-needsYou.light.png` |
| state=overQuota | dark | `DeskInboxWorkspaceItems/state-overQuota.dark.png` |
| state=overQuota | light | `DeskInboxWorkspaceItems/state-overQuota.light.png` |
| state=done | dark | `DeskInboxWorkspaceItems/state-done.dark.png` |
| state=done | light | `DeskInboxWorkspaceItems/state-done.light.png` |

## Shared components

- **DeskHome** (theme={{theme}}, state={{home}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskHome**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
