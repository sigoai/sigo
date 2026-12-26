<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Bot settings · Connectors (DeskBotConnectors)

- Source: [DeskBotConnectors.dc.html](../DeskBotConnectors.dc.html)
- Source hash: `sha256:06fd20b1db81ac00`
- Page title: Desktop · Bot settings · Connectors
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `view` | enum | list / empty / menu / off / broken / offline / loading / slow / turnedOff / replaced / added | "list" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, view=list / empty / menu / off / broken / offline / loading / slow / turnedOff / replaced / added | desktop | not-started | 0 |
| platform=web, view=list / empty / menu / off / broken / offline / loading / slow / turnedOff / replaced / added | web | not-started | 0 |

State screenshots (run `pnpm design:render DeskBotConnectors` into `docs/design/export/DeskBotConnectors/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, view=list | dark | `DeskBotConnectors/platform-desktop__view-list.dark.png` |
| platform=desktop, view=list | light | `DeskBotConnectors/platform-desktop__view-list.light.png` |
| platform=desktop, view=empty | dark | `DeskBotConnectors/platform-desktop__view-empty.dark.png` |
| platform=desktop, view=empty | light | `DeskBotConnectors/platform-desktop__view-empty.light.png` |
| platform=desktop, view=menu | dark | `DeskBotConnectors/platform-desktop__view-menu.dark.png` |
| platform=desktop, view=menu | light | `DeskBotConnectors/platform-desktop__view-menu.light.png` |
| platform=desktop, view=off | dark | `DeskBotConnectors/platform-desktop__view-off.dark.png` |
| platform=desktop, view=off | light | `DeskBotConnectors/platform-desktop__view-off.light.png` |
| platform=desktop, view=broken | dark | `DeskBotConnectors/platform-desktop__view-broken.dark.png` |
| platform=desktop, view=broken | light | `DeskBotConnectors/platform-desktop__view-broken.light.png` |
| platform=desktop, view=offline | dark | `DeskBotConnectors/platform-desktop__view-offline.dark.png` |
| platform=desktop, view=offline | light | `DeskBotConnectors/platform-desktop__view-offline.light.png` |
| platform=desktop, view=loading | dark | `DeskBotConnectors/platform-desktop__view-loading.dark.png` |
| platform=desktop, view=loading | light | `DeskBotConnectors/platform-desktop__view-loading.light.png` |
| platform=desktop, view=slow | dark | `DeskBotConnectors/platform-desktop__view-slow.dark.png` |
| platform=desktop, view=slow | light | `DeskBotConnectors/platform-desktop__view-slow.light.png` |
| platform=desktop, view=turnedOff | dark | `DeskBotConnectors/platform-desktop__view-turnedOff.dark.png` |
| platform=desktop, view=turnedOff | light | `DeskBotConnectors/platform-desktop__view-turnedOff.light.png` |
| platform=desktop, view=replaced | dark | `DeskBotConnectors/platform-desktop__view-replaced.dark.png` |
| platform=desktop, view=replaced | light | `DeskBotConnectors/platform-desktop__view-replaced.light.png` |
| platform=desktop, view=added | dark | `DeskBotConnectors/platform-desktop__view-added.dark.png` |
| platform=desktop, view=added | light | `DeskBotConnectors/platform-desktop__view-added.light.png` |
| platform=web, view=list | dark | `DeskBotConnectors/platform-web__view-list.dark.png` |
| platform=web, view=list | light | `DeskBotConnectors/platform-web__view-list.light.png` |
| platform=web, view=empty | dark | `DeskBotConnectors/platform-web__view-empty.dark.png` |
| platform=web, view=empty | light | `DeskBotConnectors/platform-web__view-empty.light.png` |
| platform=web, view=menu | dark | `DeskBotConnectors/platform-web__view-menu.dark.png` |
| platform=web, view=menu | light | `DeskBotConnectors/platform-web__view-menu.light.png` |
| platform=web, view=off | dark | `DeskBotConnectors/platform-web__view-off.dark.png` |
| platform=web, view=off | light | `DeskBotConnectors/platform-web__view-off.light.png` |
| platform=web, view=broken | dark | `DeskBotConnectors/platform-web__view-broken.dark.png` |
| platform=web, view=broken | light | `DeskBotConnectors/platform-web__view-broken.light.png` |
| platform=web, view=offline | dark | `DeskBotConnectors/platform-web__view-offline.dark.png` |
| platform=web, view=offline | light | `DeskBotConnectors/platform-web__view-offline.light.png` |
| platform=web, view=loading | dark | `DeskBotConnectors/platform-web__view-loading.dark.png` |
| platform=web, view=loading | light | `DeskBotConnectors/platform-web__view-loading.light.png` |
| platform=web, view=slow | dark | `DeskBotConnectors/platform-web__view-slow.dark.png` |
| platform=web, view=slow | light | `DeskBotConnectors/platform-web__view-slow.light.png` |
| platform=web, view=turnedOff | dark | `DeskBotConnectors/platform-web__view-turnedOff.dark.png` |
| platform=web, view=turnedOff | light | `DeskBotConnectors/platform-web__view-turnedOff.light.png` |
| platform=web, view=replaced | dark | `DeskBotConnectors/platform-web__view-replaced.dark.png` |
| platform=web, view=replaced | light | `DeskBotConnectors/platform-web__view-replaced.light.png` |
| platform=web, view=added | dark | `DeskBotConnectors/platform-web__view-added.dark.png` |
| platform=web, view=added | light | `DeskBotConnectors/platform-web__view-added.light.png` |

## Shared components

- **DeskBotChat** (theme={{theme}}, platform={{platform}}, state={{state}}, panel=settings, home={{home}})

## Token

Does not reference tokens.

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskBotChat**

## Copy

### Template

The template has no copy.

### Script (default data and state-switched copy)

The script has no copy.
