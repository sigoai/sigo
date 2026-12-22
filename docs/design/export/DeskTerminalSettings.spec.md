<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Terminal settings (DeskTerminalSettings)

- Source: [DeskTerminalSettings.dc.html](../DeskTerminalSettings.dc.html)
- Source hash: `sha256:4f5d969106ac7154`
- Page title: Sigo terminal settings
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | desktop | partial | 0 |

State screenshots (run `pnpm design:render DeskTerminalSettings` into `docs/design/export/DeskTerminalSettings/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `DeskTerminalSettings/default.dark.png` |
| default | light | `DeskTerminalSettings/default.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})
- **DeskSettingsNav** (theme={{theme}}, page=terminal)

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-sans`, `--line`, `--line-control`, `--line-hair`, `--radius-capsule`, `--radius-inner`, `--radius-panel`, `--surface-canvas`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“false”
  - aside
    - div role=“group” aria-label=“Window controls”
      - button aria-label=“Close Settings” type=“button”
      - button aria-label=“Minimize” type=“button”
      - button aria-label=“Zoom” type=“button”
    - component **DeskSettingsNav**
  - header
    - h1 “Terminal”
  - main
    - section
      - h2 “Text”
      - p
        - “Colors are in”
        - a → DeskAppearance “Appearance”
      - “Font”
      - “CJK characters take two columns”
      - button type=“button”
        - “JetBrains Mono”
        - svg
      - label “Font size”
      - “While observing, only your view changes”
      - input type=“range”
      - “14 px”
    - section
      - h2 “Input”
      - label “Copy on select”
      - “Selecting text in a terminal copies it”
      - button role=“switch” aria-checked=“false” type=“button”
      - “Left Option key”
      - “Alt is what terminal programs read for shortcuts like Alt+B”
      - div role=“radiogroup”
        - button role=“radio” aria-checked=“true” type=“button” “Types characters”
        - button role=“radio” aria-checked=“false” type=“button” “Acts as Alt”
      - “Right Option key”
      - div role=“radiogroup”
        - button role=“radio” aria-checked=“true” type=“button” “Types characters”
        - button role=“radio” aria-checked=“false” type=“button” “Acts as Alt”
      - label “Secure Keyboard Entry”
      - “Keeps other apps from reading what you type in a terminal”
      - button role=“switch” aria-checked=“false” type=“button”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Terminal”
- “Text”
- “Colors are in”
- “Appearance”
- “Font”
- “CJK characters take two columns”
- “JetBrains Mono”
- “Font size”
- “While observing, only your view changes”
- “14 px”
- “Input”
- “Copy on select”
- “Selecting text in a terminal copies it”
- “Left Option key”
- “Alt is what terminal programs read for shortcuts like Alt+B”
- “Types characters”
- “Acts as Alt”
- “Right Option key”
- “Secure Keyboard Entry”
- “Keeps other apps from reading what you type in a terminal”

### Script (default data and state-switched copy)

The script has no copy.
