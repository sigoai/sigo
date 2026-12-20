<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Terminal Option settings (TerminalOptionSettings)

- Source: [TerminalOptionSettings.dc.html](../TerminalOptionSettings.dc.html)
- Source hash: `sha256:b3c3d9fbe4eb3eb9`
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

`--elevation-rest`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-segment`, `--fill-segment-on`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- h2 “Terminal input”
- section
  - each `{{rows}}` as `r`
    - “{{r.title}}”
    - if `{{r.hasSub}}` “{{r.sub}}”
    - div role=“radiogroup”
      - button role=“radio” aria-checked=“{{r.chars}}” type=“button” “Types characters”
      - button role=“radio” aria-checked=“{{r.alt}}” type=“button” “Acts as Alt”
  - if `{{limited}}`
    - p “{{note}}”

## Copy

### Template

- “Terminal input”
- “Types characters”
- “Acts as Alt”

### Script (default data and state-switched copy)

- “Alt is what terminal programs read for shortcuts like Alt+B”
- “Option keys”
- “Left Option key”
- “Right Option key”
- “Saved: right Option acts as Alt. It takes effect once Sigo tells left and right apart: press each Option key once in a terminal”
- “To set each side on its own, press each Option key once in a terminal so Sigo can tell them apart”
