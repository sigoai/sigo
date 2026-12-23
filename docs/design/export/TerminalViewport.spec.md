<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · Terminal viewport (TerminalViewport)

- Source: [TerminalViewport.dc.html](../TerminalViewport.dc.html)
- Source hash: `sha256:989155a01a03ed24`
- Page title: Component · Terminal viewport
- Group: Shared components
- Preview size: 720 × 360
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | latest / history / earliest / trimmed / fit / original / fullscreen / alternate | "history" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=latest / history / earliest / trimmed / fit / original / fullscreen | desktop | partial | 1 |
| state=alternate | desktop | partial | 0 |

State screenshots (run `pnpm design:render TerminalViewport` into `docs/design/export/TerminalViewport/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=latest | dark | `TerminalViewport/state-latest.dark.png` |
| state=latest | light | `TerminalViewport/state-latest.light.png` |
| state=history | dark | `TerminalViewport/state-history.dark.png` |
| state=history | light | `TerminalViewport/state-history.light.png` |
| state=earliest | dark | `TerminalViewport/state-earliest.dark.png` |
| state=earliest | light | `TerminalViewport/state-earliest.light.png` |
| state=trimmed | dark | `TerminalViewport/state-trimmed.dark.png` |
| state=trimmed | light | `TerminalViewport/state-trimmed.light.png` |
| state=fit | dark | `TerminalViewport/state-fit.dark.png` |
| state=fit | light | `TerminalViewport/state-fit.light.png` |
| state=original | dark | `TerminalViewport/state-original.dark.png` |
| state=original | light | `TerminalViewport/state-original.light.png` |
| state=fullscreen | dark | `TerminalViewport/state-fullscreen.dark.png` |
| state=fullscreen | light | `TerminalViewport/state-fullscreen.light.png` |
| state=alternate | dark | `TerminalViewport/state-alternate.dark.png` |
| state=alternate | light | `TerminalViewport/state-alternate.light.png` |

## Shared components

Does not reference shared components.

## Token

`--elevation-rest`, `--fg`, `--fg-subtle`, `--fg-terminal`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--surface-card`, `--surface-float`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Terminal viewport”
  - div role=“region” aria-label=“Terminal screen”
    - pre “{{screen}}”
  - if `{{boundary}}`
    - div role=“status” “{{boundary}}”
  - if `{{reviewing}}`
    - button type=“button” “Back to latest”
  - if `{{showMode}}`
    - button aria-pressed=“{{original}}” type=“button” title=“Adjusts local display only and does not change terminal size; Shift + scroll wheel pans the screen” “{{modeLabel}}”

## Copy

### Template

- “Terminal viewport”
- “Terminal screen”
- “Back to latest”
- “Adjusts local display only and does not change terminal size; Shift + scroll wheel pans the screen”

### Script (default data and state-switched copy)

- “Earliest available output”
- “Earlier output exceeded retention limit”
- “HISTORY-”
- “Full view”
- “Original size”
