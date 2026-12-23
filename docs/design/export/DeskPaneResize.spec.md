<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Resize a pane with the keyboard (DeskPaneResize)

- Source: [DeskPaneResize.dc.html](../DeskPaneResize.dc.html)
- Source hash: `sha256:40b525cdeda63cce`
- Page title: Sigo · Resize a pane with the keyboard
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | menu / menuOff / ready / column / row / limit / changed | "menu" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=menu / menuOff / ready / column / row / limit / changed | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskPaneResize` into `docs/design/export/DeskPaneResize/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=menu | dark | `DeskPaneResize/state-menu.dark.png` |
| state=menu | light | `DeskPaneResize/state-menu.light.png` |
| state=menuOff | dark | `DeskPaneResize/state-menuOff.dark.png` |
| state=menuOff | light | `DeskPaneResize/state-menuOff.light.png` |
| state=ready | dark | `DeskPaneResize/state-ready.dark.png` |
| state=ready | light | `DeskPaneResize/state-ready.light.png` |
| state=column | dark | `DeskPaneResize/state-column.dark.png` |
| state=column | light | `DeskPaneResize/state-column.light.png` |
| state=row | dark | `DeskPaneResize/state-row.dark.png` |
| state=row | light | `DeskPaneResize/state-row.light.png` |
| state=limit | dark | `DeskPaneResize/state-limit.dark.png` |
| state=limit | light | `DeskPaneResize/state-limit.light.png` |
| state=changed | dark | `DeskPaneResize/state-changed.dark.png` |
| state=changed | light | `DeskPaneResize/state-changed.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus={{focus}}, viewer=, tucked={{tucked}}, pane-props={{paneProps}}, grid={{grid}}, dividers={{dividers}}, toast={{toast}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “minmax(0,”
- “fr) minmax(0,”
- “fr)”
- “Show split first”
- “Resize stopped”
- “The layout changed on another device. Your sizes were not saved.”
- “Resize again”
