<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Terminal Option settings (TerminalOptionSettings)

- Source: [TerminalOptionSettings.dc.html](../TerminalOptionSettings.dc.html)
- Source hash: `sha256:7fe0da37ea5c29e6`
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

`--fg`, `--fg-disabled`, `--fg-muted`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--font-sans`, `--line-focus`, `--radius-card`, `--radius-row`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section
  - h2 “Option key”
  - p “Native mode types characters and accents using the keyboard layout. When set to Alt, that side's Option key sends terminal Alt combinations. If the layout character cannot be confirmed, native input is kept.”
  - div role=“radiogroup”
    - each `{{choices}}` as `choice`
      - button role=“radio” aria-checked=“{{choice.checked}}” type=“button”
        - “{{choice.label}}”
        - if `{{choice.selected}}`
          - svg
  - if `{{limited}}`
    - p “The current host cannot yet tell left and right Option apart. Press and release left and right Option separately in the terminal input area. Until confirmed, you can only choose both sides native or both sides as Alt.”
  - if `{{storedSide}}`
    - p “Saved "Right side only as Alt". Both sides are currently treated as native; the choice is restored once side-specific support returns.”

## Copy

### Template

- “Option key”
- “Native mode types characters and accents using the keyboard layout. When set to Alt, that side's Option key sends terminal Alt combinations. If the layout character cannot be confirmed, native input is kept.”
- “The current host cannot yet tell left and right Option apart. Press and release left and right Option separately in the terminal input area. Until confirmed, you can only choose both sides native or both sides as Alt.”
- “Saved "Right side only as Alt". Both sides are currently treated as native; the choice is restored once side-specific support returns.”

### Script (default data and state-switched copy)

- “Both sides native”
- “Left side only as Alt”
- “Right side only as Alt”
- “Both sides as Alt”
