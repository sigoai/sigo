<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Inbox pins (MainInboxPins)

- Source: [MainInboxPins.dc.html](../MainInboxPins.dc.html)
- Source hash: `sha256:7cf1f674ef5dcd75`
- Page title: Sigo Workbench · Inbox pins
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `pins` | enum | pinned / menu | "pinned" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| pins=pinned / menu | desktop | not-started | 0 |
| pins=pinned / menu | web | not-started | 0 |

State screenshots (run `pnpm design:render MainInboxPins` into `docs/design/export/MainInboxPins/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| pins=pinned | dark | `MainInboxPins/pins-pinned.dark.png` |
| pins=pinned | light | `MainInboxPins/pins-pinned.light.png` |
| pins=menu | dark | `MainInboxPins/pins-menu.dark.png` |
| pins=menu | light | `MainInboxPins/pins-menu.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=claude, claude-view=terminal, inbox={{inbox}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

- “SIGO-13 wrap-up”
- “Review MR 769”
- “Check GitHub Runner”
