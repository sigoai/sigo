<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Terminal Option settings (TerminalOptionSettings)

- Source: [TerminalOptionSettings.dc.html](../TerminalOptionSettings.dc.html)
- Source hash: `sha256:2e14339bfb8c183e`
- Page title: Terminal Option settings
- Group: Desktop / Web
- Preview size: 720 × 340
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
| state=native / leftAlt / rightAlt / bothAlt / limited / limitedWithSavedSide | desktop | implemented | 0 |
| state=native / leftAlt / rightAlt / bothAlt / limited / limitedWithSavedSide | web | implemented | 0 |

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

`--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-subtle`, `--fill-hover`, `--fill-selected`, `--font-sans`, `--line-focus`, `--line-hair`, `--radius-card`, `--radius-inner`, `--surface-card`, `--surface-group`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- h2 “Terminal input”
- section
  - “Option key”
  - “{{rowLine}}”
  - button aria-expanded=“{{menuOpen}}” type=“button”
    - “{{selectedLabel}}”
    - svg
  - if `{{showMenu}}`
    - div role=“menu”
      - each `{{choices}}` as `choice`
        - button role=“menuitemradio” aria-checked=“{{choice.checked}}” type=“button”
          - if `{{choice.selected}}`
            - svg
          - “{{choice.label}}”
      - if `{{limited}}`
        - p “One side only needs left and right Option told apart. Press each Option key once in a terminal.”

## Copy

### Template

- “Terminal input”
- “Option key”
- “One side only needs left and right Option told apart. Press each Option key once in a terminal.”

### Script (default data and state-switched copy)

- “Both sides native”
- “Left side only as Alt”
- “Right side only as Alt”
- “Both sides as Alt”
- “Option types characters and accents from your keyboard layout”
- “Left Option sends terminal Alt combinations; right types accents”
- “Right Option sends terminal Alt combinations; left types accents”
- “Both Option keys send terminal Alt combinations”
- “Left and right Option are not told apart yet”
- “Saved "Right side only as Alt"; native until left and right are told apart”
