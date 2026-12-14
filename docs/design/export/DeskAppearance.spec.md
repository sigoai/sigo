<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Appearance settings (DeskAppearance)

- Source: [DeskAppearance.dc.html](../DeskAppearance.dc.html)
- Source hash: `sha256:b9ece77132347be3`
- Page title: Sigo appearance settings
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop | desktop | implemented | 0 |
| platform=web | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskAppearance` into `docs/design/export/DeskAppearance/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop | dark | `DeskAppearance/platform-desktop.dark.png` |
| platform=desktop | light | `DeskAppearance/platform-desktop.light.png` |
| platform=web | dark | `DeskAppearance/platform-web.dark.png` |
| platform=web | light | `DeskAppearance/platform-web.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})
- **DeskSettingsNav** (theme={{theme}}, page=appearance, platform={{platform}})

## Token

`--accent`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--surface-card`, `--surface-card-dim`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“true”
  - aside
    - h2 “Settings”
    - component **DeskSettingsNav**
  - header
    - h3 “Appearance”
    - button aria-label=“Close settings” type=“button”
      - svg
  - main
    - section
      - h2 “Theme”
      - div role=“radiogroup” aria-label=“Theme”
        - each `{{themes}}` as `t`
          - button role=“radio” aria-checked=“{{t.on}}” type=“button” “{{t.name}}”
    - section
      - h2 “Terminal”
      - “Font”
      - “Monospace font; CJK characters align in two columns”
      - label “Terminal font”
      - select
        - option “JetBrains Mono”
        - option “SF Mono”
        - option “Berkeley Mono · not installed”
      - “Font size”
      - “When input is not from this device, only the local view scales; the PTY size on the computer stays the same”
      - label “Terminal font size”
      - input type=“range”
      - “14px”
      - “Color scheme”
      - div role=“radiogroup” aria-label=“Terminal color scheme”
        - each `{{schemes}}` as `c`
          - button role=“radio” aria-checked=“{{c.on}}” type=“button”
            - “●”
            - “pnpm check”
            - “?”
            - “move to done?”
            - “2 Wait until I finish testing”
            - “{{c.name}}”
    - section
      - h2 “Layout”
      - “Density”
      - “Compact reduces row height in the sidebar and tabs”
      - div role=“radiogroup” aria-label=“Density”
        - button role=“radio” aria-checked=“true” type=“button” “Comfortable”
        - button role=“radio” aria-checked=“false” type=“button” “Compact”

## Copy

### Template

- “Settings”
- “Appearance”
- “Close settings”
- “Theme”
- “Terminal”
- “Font”
- “Monospace font; CJK characters align in two columns”
- “Terminal font”
- “JetBrains Mono”
- “SF Mono”
- “Berkeley Mono · not installed”
- “Font size”
- “When input is not from this device, only the local view scales; the PTY size on the computer stays the same”
- “Terminal font size”
- “14px”
- “Color scheme”
- “Terminal color scheme”
- “●”
- “pnpm check”
- “?”
- “move to done?”
- “2 Wait until I finish testing”
- “Layout”
- “Density”
- “Compact reduces row height in the sidebar and tabs”
- “Comfortable”
- “Compact”

### Script (default data and state-switched copy)

- “Follow system”
- “Dark”
- “Light”
- “Sigo”
- “High contrast”
- “Paper”
- “Follow theme”
