<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Appearance settings (DeskAppearance)

- Source: [DeskAppearance.dc.html](../DeskAppearance.dc.html)
- Source hash: `sha256:481c50a84fc96c02`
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
| platform=desktop | desktop | implemented | 1 |
| platform=web | web | implemented | 1 |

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

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--font-mono`, `--font-sans`, `--line`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--surface-card`, `--surface-ground`, `--surface-pane`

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
      - “CJK characters take two columns”
      - button type=“button”
        - “JetBrains Mono”
        - svg
      - label “Font size”
      - “While observing, only your view scales, not the terminal on the computer”
      - input type=“range”
      - “14 px”
      - “Color scheme”
      - div role=“radiogroup”
        - each `{{schemes}}` as `c`
          - button role=“radio” aria-checked=“{{c.on}}” type=“button”
            - “●”
            - “pnpm check”
            - “?”
            - “move to done?”
            - “2 Wait for CI”
            - “{{c.name}}”
    - section
      - h2 “Layout”
      - “Density”
      - “Compact makes sidebar rows and tabs shorter”
      - div role=“radiogroup”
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
- “CJK characters take two columns”
- “JetBrains Mono”
- “Font size”
- “While observing, only your view scales, not the terminal on the computer”
- “14 px”
- “Color scheme”
- “●”
- “pnpm check”
- “?”
- “move to done?”
- “2 Wait for CI”
- “Layout”
- “Density”
- “Compact makes sidebar rows and tabs shorter”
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
