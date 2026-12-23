<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Appearance settings (DeskAppearance)

- Source: [DeskAppearance.dc.html](../DeskAppearance.dc.html)
- Source hash: `sha256:94dc8abbd65f5419`
- Page title: Desktop · Appearance settings
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `platform` | enum | desktop / web | "desktop" |
| `view` | enum | default / colors | "default" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desktop, view=default | desktop | partial | 0 |
| platform=desktop, view=colors | desktop | partial | 0 |
| platform=web, view=default | web | partial | 0 |
| platform=web, view=colors | web | partial | 0 |

State screenshots (run `pnpm design:render DeskAppearance` into `docs/design/export/DeskAppearance/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desktop, view=default | dark | `DeskAppearance/platform-desktop__view-default.dark.png` |
| platform=desktop, view=default | light | `DeskAppearance/platform-desktop__view-default.light.png` |
| platform=desktop, view=colors | dark | `DeskAppearance/platform-desktop__view-colors.dark.png` |
| platform=desktop, view=colors | light | `DeskAppearance/platform-desktop__view-colors.light.png` |
| platform=web, view=default | dark | `DeskAppearance/platform-web__view-default.dark.png` |
| platform=web, view=default | light | `DeskAppearance/platform-web__view-default.light.png` |
| platform=web, view=colors | dark | `DeskAppearance/platform-web__view-colors.dark.png` |
| platform=web, view=colors | light | `DeskAppearance/platform-web__view-colors.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, platform={{platform}})
- **DeskSettingsNav** (theme={{theme}}, page=appearance, platform={{platform}})

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--fill-strong`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--line-well`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-done`, `--surface-canvas`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“Settings” aria-modal=“{{modal}}”
  - aside
    - if `{{isDesktop}}`
      - div role=“group” aria-label=“Window controls”
        - button aria-label=“Close Settings” type=“button”
        - button aria-label=“Minimize” type=“button”
        - button aria-label=“Zoom” type=“button”
    - if `{{isWeb}}` “Settings”
    - component **DeskSettingsNav**
  - header
    - h1 “Appearance”
    - if `{{isWeb}}`
      - button aria-label=“Close Settings” type=“button”
        - svg
  - main
    - div role=“radiogroup” aria-label=“Theme”
      - each `{{themes}}` as `t`
        - button role=“radio” aria-checked=“{{t.on}}” type=“button”
          - each `{{t.faces}}` as `f`
          - “{{t.name}}”
    - section
      - h2 “Terminal”
      - div role=“img” aria-label=“Terminal preview”
        - “➜”
        - “sigo”
        - “git:(”
        - “main”
        - “)”
        - “pnpm check”
        - “●”
        - “All checks passed”
        - “❯”
        - “Type here, or answer an agent”
      - “Colors”
      - button aria-expanded=“{{colorsOpen}}” type=“button”
        - “Follow theme”
        - svg
      - if `{{colors}}`
        - div role=“menu”
          - each `{{schemes}}` as `c`
            - button role=“menuitemradio” aria-checked=“{{c.on}}” type=“button”
              - “{{c.name}}”
              - if `{{c.isOn}}`
                - svg
      - “Font”
      - button type=“button”
        - “JetBrains Mono”
        - svg
      - label “Size”
      - “14”
      - input type=“range”
    - section
      - label “Compact sidebar and tabs”
      - button role=“switch” aria-checked=“false” type=“button”

## Copy

### Template

- “Settings”
- “Window controls”
- “Close Settings”
- “Minimize”
- “Zoom”
- “Appearance”
- “Theme”
- “Terminal”
- “Terminal preview”
- “➜”
- “sigo”
- “git:(”
- “main”
- “)”
- “pnpm check”
- “●”
- “All checks passed”
- “❯”
- “Type here, or answer an agent”
- “Colors”
- “Follow theme”
- “Font”
- “JetBrains Mono”
- “Size”
- “14”
- “Compact sidebar and tabs”

### Script (default data and state-switched copy)

- “System”
- “Light”
- “Dark”
- “Follow theme”
- “Sigo”
- “High contrast”
- “Paper”
