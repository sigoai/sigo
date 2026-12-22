<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Terminal Option settings (TerminalOptionSettings)

- Source: [TerminalOptionSettings.dc.html](../TerminalOptionSettings.dc.html)
- Source hash: `sha256:d09089478c2e17fd`
- Page title: Desktop · Terminal Option settings
- Group: Desktop / Web
- Preview size: 560 × 220
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | native / leftAlt / rightAlt / bothAlt / limited / limitedWithSavedSide | "native" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=native / leftAlt / rightAlt / bothAlt / limited / limitedWithSavedSide | desktop | partial | 0 |
| state=native / leftAlt / rightAlt / bothAlt / limited / limitedWithSavedSide | web | partial | 0 |

State screenshots (run `pnpm design:render TerminalOptionSettings` into `docs/design/export/TerminalOptionSettings/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=native | dark | `TerminalOptionSettings/state-native.dark.png` |
| state=native | light | `TerminalOptionSettings/state-native.light.png` |
| state=leftAlt | dark | `TerminalOptionSettings/state-leftAlt.dark.png` |
| state=leftAlt | light | `TerminalOptionSettings/state-leftAlt.light.png` |
| state=rightAlt | dark | `TerminalOptionSettings/state-rightAlt.dark.png` |
| state=rightAlt | light | `TerminalOptionSettings/state-rightAlt.light.png` |
| state=bothAlt | dark | `TerminalOptionSettings/state-bothAlt.dark.png` |
| state=bothAlt | light | `TerminalOptionSettings/state-bothAlt.light.png` |
| state=limited | dark | `TerminalOptionSettings/state-limited.dark.png` |
| state=limited | light | `TerminalOptionSettings/state-limited.light.png` |
| state=limitedWithSavedSide | dark | `TerminalOptionSettings/state-limitedWithSavedSide.dark.png` |
| state=limitedWithSavedSide | light | `TerminalOptionSettings/state-limitedWithSavedSide.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--danger`, `--elevation-modal`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-danger`, `--fg-on-popover`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-scrim`, `--fill-switch-off`, `--fill-switch-on`, `--fill-switch-thumb`, `--font-mono`, `--font-sans`, `--line`, `--line-control`, `--line-focus`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--status-attention`, `--surface-canvas`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Use Option as Alt”
  - “Use Option as Alt”
  - if `{{hint}}` “{{hint}}”
  - button aria-expanded=“true” type=“button”
    - “{{value}}”
    - svg
  - div role=“menu”
    - each `{{choices}}` as `c`
      - button role=“menuitemradio” aria-checked=“{{c.on}}” type=“button”
        - “{{c.name}}”
        - if `{{c.isOn}}`
          - svg

## Copy

### Template

- “Use Option as Alt”

### Script (default data and state-switched copy)

- “Off”
- “Left”
- “Right”
- “Both”
- “To choose one side, press each Option key once in a terminal”
- “Starts once you press each Option key in a terminal”
