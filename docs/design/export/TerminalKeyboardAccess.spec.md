<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Terminal keyboard entry and exit (TerminalKeyboardAccess)

- Source: [TerminalKeyboardAccess.dc.html](../TerminalKeyboardAccess.dc.html)
- Source hash: `sha256:aee285c4e81ac852`
- Page title: Terminal keyboard entry and exit
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "web" |
| `state` | enum | uncalibrated / settings / testing / notReceived / received / ready / input / output / menu | "uncalibrated" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, state=settings / testing / notReceived / received / ready / input / output / menu | desktop | partial | 0 |
| platform=web, state=uncalibrated | web | not-started | 1 |

State screenshots (run `pnpm design:render TerminalKeyboardAccess` into `docs/design/export/TerminalKeyboardAccess/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, state=settings | dark | `TerminalKeyboardAccess/platform-desktop__state-settings.dark.png` |
| platform=desktop, state=settings | light | `TerminalKeyboardAccess/platform-desktop__state-settings.light.png` |
| platform=desktop, state=testing | dark | `TerminalKeyboardAccess/platform-desktop__state-testing.dark.png` |
| platform=desktop, state=testing | light | `TerminalKeyboardAccess/platform-desktop__state-testing.light.png` |
| platform=desktop, state=notReceived | dark | `TerminalKeyboardAccess/platform-desktop__state-notReceived.dark.png` |
| platform=desktop, state=notReceived | light | `TerminalKeyboardAccess/platform-desktop__state-notReceived.light.png` |
| platform=desktop, state=received | dark | `TerminalKeyboardAccess/platform-desktop__state-received.dark.png` |
| platform=desktop, state=received | light | `TerminalKeyboardAccess/platform-desktop__state-received.light.png` |
| platform=desktop, state=ready | dark | `TerminalKeyboardAccess/platform-desktop__state-ready.dark.png` |
| platform=desktop, state=ready | light | `TerminalKeyboardAccess/platform-desktop__state-ready.light.png` |
| platform=desktop, state=input | dark | `TerminalKeyboardAccess/platform-desktop__state-input.dark.png` |
| platform=desktop, state=input | light | `TerminalKeyboardAccess/platform-desktop__state-input.light.png` |
| platform=desktop, state=output | dark | `TerminalKeyboardAccess/platform-desktop__state-output.dark.png` |
| platform=desktop, state=output | light | `TerminalKeyboardAccess/platform-desktop__state-output.light.png` |
| platform=desktop, state=menu | dark | `TerminalKeyboardAccess/platform-desktop__state-menu.dark.png` |
| platform=desktop, state=menu | light | `TerminalKeyboardAccess/platform-desktop__state-menu.light.png` |
| platform=web, state=uncalibrated | dark | `TerminalKeyboardAccess/platform-web__state-uncalibrated.dark.png` |
| platform=web, state=uncalibrated | light | `TerminalKeyboardAccess/platform-web__state-uncalibrated.light.png` |

## Shared components

- **DeskShell** (platform={{platform}}, theme={{theme}})
- **TerminalViewport** (theme={{theme}}, state=latest)
- **DeskKeyboardSettings** (theme={{theme}}, platform={{platform}}, state=list, dimmed={{calibrationOpen}}, exit-unbound={{isWeb}})

## Token

`--danger`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section
  - header
    - h1 “zsh”
    - button aria-label=“Pane menu” aria-expanded=“{{menuExpanded}}” type=“button”
      - svg
  - component **TerminalViewport**
  - if `{{menuOpen}}`
    - div role=“menu” aria-label=“Pane menu”
      - button role=“menuitem” type=“button” “Zoom pane”
      - button role=“menuitem” type=“button” “Font size”
      - button role=“menuitem” type=“button” “Close pane (keep running)”
      - div role=“separator”
      - button role=“menuitem” type=“button” “End terminal”
- if `{{settingsOpen}}`
  - component **DeskKeyboardSettings**
- if `{{calibrationOpen}}`
  - section role=“dialog” aria-modal=“true”
    - h2 “Key to leave the terminal”
    - p “{{calibrationHelp}}”
    - div role=“region” aria-label=“Test exit combination”
      - kbd “{{testCombination}}”
    - p role=“status” “{{calibrationStatus}}”
    - button type=“button” “Cancel”
    - if `{{canRetry}}`
      - button type=“button” “Try another”
    - if `{{calibrationReceived}}`
      - button type=“button” “Save”

## Copy

### Template

- “zsh”
- “Pane menu”
- “Zoom pane”
- “Font size”
- “Close pane (keep running)”
- “End terminal”
- “Key to leave the terminal”
- “Test exit combination”
- “Cancel”
- “Try another”
- “Save”

### Script (default data and state-switched copy)

- “Press it here once, to make sure nothing else takes it first.”
- “the browser and macOS”
- “Got it. Save it if”
- “did nothing else.”
- “Nothing arrived.”
- “The browser, macOS”
- “or another app may use it. Try another.”
- “Waiting for the keys…”
- “Ctrl + Shift + F12”
