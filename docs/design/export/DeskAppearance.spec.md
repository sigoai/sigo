<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Appearance settings (DeskAppearance)

- Source: [DeskAppearance.dc.html](../DeskAppearance.dc.html)
- Source hash: `sha256:9b4fe9225e7510a3`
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
| platform=desktop | desktop | partial | 1 |
| platform=web | web | partial | 1 |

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

`--accent`, `--danger`, `--elevation-modal`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-danger`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-faint`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-hair`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--status-active`, `--status-done`, `--surface-canvas`, `--surface-ground`, `--surface-pane`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{isWeb}}`
- section role=“dialog” aria-label=“Settings” aria-modal=“{{modal}}”
  - aside
    - if `{{isDesktop}}`
      - div role=“group” aria-label=“Window controls”
        - button aria-label=“Close Settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
    - if `{{isWeb}}`
      - h2 “Settings”
    - component **DeskSettingsNav**
  - header
    - h1 “Appearance”
    - if `{{isWeb}}`
      - button aria-label=“Close settings” type=“button”
        - svg
  - main
    - section
      - h2 “Theme”
      - div role=“radiogroup”
        - each `{{themes}}` as `t`
          - button role=“radio” aria-checked=“{{t.on}}” type=“button”
            - each `{{t.faces}}` as `f`
            - “{{t.name}}”
    - section
      - h2 “Terminal colors”
      - div role=“radiogroup”
        - each `{{schemes}}` as `c`
          - button role=“radio” aria-checked=“{{c.on}}” type=“button”
            - each `{{c.faces}}` as `f`
              - “●”
              - “pnpm check”
              - “?”
              - “move to done?”
              - “2 Wait for CI”
            - “{{c.name}}”
    - if `{{isWeb}}`
      - section
        - h2 “Terminal text”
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
      - h2 “Layout”
      - “Density”
      - “Compact makes sidebar rows and tabs shorter”
      - div role=“radiogroup”
        - button role=“radio” aria-checked=“true” type=“button” “Comfortable”
        - button role=“radio” aria-checked=“false” type=“button” “Compact”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Appearance”
- “Close settings”
- “Theme”
- “Terminal colors”
- “●”
- “pnpm check”
- “?”
- “move to done?”
- “2 Wait for CI”
- “Terminal text”
- “Font”
- “CJK characters take two columns”
- “JetBrains Mono”
- “Font size”
- “While observing, only your view changes”
- “14 px”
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
