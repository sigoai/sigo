<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Install sigo command (DeskCliInstall)

- Source: [DeskCliInstall.dc.html](../DeskCliInstall.dc.html)
- Source hash: `sha256:4010c3cdb32e5c75`
- Page title: Desktop · Install sigo command
- Group: Desktop / Web
- Preview size: 340 × 146
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | menu / installed / error | "menu" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=menu | desktop | partial | 1 |
| state=installed / error | desktop | partial | 1 |

State screenshots (run `pnpm design:render DeskCliInstall` into `docs/design/export/DeskCliInstall/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=menu | dark | `DeskCliInstall/state-menu.dark.png` |
| state=menu | light | `DeskCliInstall/state-menu.light.png` |
| state=installed | dark | `DeskCliInstall/state-installed.dark.png` |
| state=installed | light | `DeskCliInstall/state-installed.light.png` |
| state=error | dark | `DeskCliInstall/state-error.dark.png` |
| state=error | light | `DeskCliInstall/state-error.light.png` |

## Shared components

Does not reference shared components.

## Token

`--elevation-modal`, `--fg`, `--fg-subtle`, `--fill-hover`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--surface-float`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{isMenu}}`
  - “Sigo”
  - div role=“menu” aria-label=“Sigo”
    - div role=“menuitem” “About Sigo”
    - div role=“menuitem” “Install sigo command”
- if `{{isDialog}}`
  - section role=“dialog” aria-label=“{{message}}”
    - h1 “{{message}}”
    - p “{{detail}}”
    - button “OK”

## Copy

### Template

- “Sigo”
- “About Sigo”
- “Install sigo command”
- “OK”

### Script (default data and state-switched copy)

- “Installed the sigo command”
- “Could not install the sigo command”
- “Run sigo from a shell with ~/.local/bin on PATH.”
- “Check that ~/.local/bin is writable and has no other command named sigo.”
