<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Pane name and terminal ID (DeskPaneName)

- Source: [DeskPaneName.dc.html](../DeskPaneName.dc.html)
- Source hash: `sha256:fc7e1034a570b502`
- Page title: Sigo · Pane name and terminal ID
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | menu / menuRemote / copied / renaming / typing / named | "menu" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=renaming / typing / named | desktop | partial | 0 |
| state=menu / menuRemote / copied | desktop | partial | 0 |

State screenshots (run `pnpm design:render DeskPaneName` into `docs/design/export/DeskPaneName/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=renaming | dark | `DeskPaneName/state-renaming.dark.png` |
| state=renaming | light | `DeskPaneName/state-renaming.light.png` |
| state=typing | dark | `DeskPaneName/state-typing.dark.png` |
| state=typing | light | `DeskPaneName/state-typing.light.png` |
| state=named | dark | `DeskPaneName/state-named.dark.png` |
| state=named | light | `DeskPaneName/state-named.light.png` |
| state=menu | dark | `DeskPaneName/state-menu.dark.png` |
| state=menu | light | `DeskPaneName/state-menu.light.png` |
| state=menuRemote | dark | `DeskPaneName/state-menuRemote.dark.png` |
| state=menuRemote | light | `DeskPaneName/state-menuRemote.light.png` |
| state=copied | dark | `DeskPaneName/state-copied.dark.png` |
| state=copied | light | `DeskPaneName/state-copied.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus={{focus}}, pane-props={{paneProps}}, toast={{toast}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “Metrics API”
- “Database migration”
- “git:(main) ./scripts/migrate --dry-run”
- “0311_orders_note applied”
- “0312_orders_idx waiting”
- “git:(main)”
- “zsh · service-api · vps-tokyo”
- “service-api · vps-tokyo”
- “SIGO-13 wrap-up”
- “Release checklist”
- “Terminal ID t7 is copied”
