<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Install sigo command (DeskCliInstall)

- Source: [DeskCliInstall.dc.html](../DeskCliInstall.dc.html)
- Source hash: `sha256:c7e9e698e889e138`
- Page title: Desktop · Install the sigo command
- Group: Desktop / Web
- Preview size: 1440 × 900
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
| state=menu | desktop | partial | 2 |
| state=installed / error | desktop | partial | 2 |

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

- **DeskShell** (theme={{theme}}, toast={{toast}})

## Token

`--danger`, `--elevation-composer-focus`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-strong`, `--font-sans`, `--line`, `--line-focus`, `--line-overlay`, `--line-overlay-divider`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{menu}}`
  - div role=“menu” aria-label=“Sigo”
    - button role=“menuitem” type=“button” “About Sigo”
    - button role=“menuitem” type=“button” “Check for updates”
    - div role=“separator”
    - button role=“menuitem” type=“button”
      - “Settings”
      - “⌘,”
    - button role=“menuitem” type=“button” “Install the sigo command”
    - div role=“separator”
    - button role=“menuitem” type=“button”
      - “Quit Sigo”
      - “⌘Q”
- if `{{error}}`
  - section role=“alertdialog” aria-label=“Replace the other sigo?” aria-modal=“true”
    - h2 “Replace the other sigo?”
    - p “Another program with this name is in your folder ~/.local/bin. It is moved to the Trash, so you can get it back.”
    - footer
      - button type=“button” “Cancel”
      - button type=“button”
        - “Replace”
        - “⌘⏎”

## Copy

### Template

- “Sigo”
- “About Sigo”
- “Check for updates”
- “Settings”
- “⌘,”
- “Install the sigo command”
- “Quit Sigo”
- “⌘Q”
- “Replace the other sigo?”
- “Another program with this name is in your folder ~/.local/bin. It is moved to the Trash, so you can get it back.”
- “Cancel”
- “Replace”
- “⌘⏎”

### Script (default data and state-switched copy)

- “The sigo command is installed”
- “It works in every terminal you open from now on”
- “Terminal”
- “⌘T”
