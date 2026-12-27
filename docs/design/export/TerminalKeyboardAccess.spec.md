<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Web · Terminal keyboard entry and exit (TerminalKeyboardAccess)

- Source: [TerminalKeyboardAccess.dc.html](../TerminalKeyboardAccess.dc.html)
- Source hash: `sha256:2181c793ed24ca44`
- Page title: Desktop · Leave a terminal by keyboard
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | input / output | "output" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=input / output | desktop | partial | 0 |
| state=input | web | partial | 0 |
| state=output | web | partial | 0 |

State screenshots (run `pnpm design:render TerminalKeyboardAccess` into `docs/design/export/TerminalKeyboardAccess/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=input | dark | `TerminalKeyboardAccess/state-input.dark.png` |
| state=input | light | `TerminalKeyboardAccess/state-input.light.png` |
| state=output | dark | `TerminalKeyboardAccess/state-output.dark.png` |
| state=output | light | `TerminalKeyboardAccess/state-output.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=zsh)

## Token

`--elevation-composer-focus`, `--fg`, `--fg-on-popover`, `--font-sans`, `--line-focus`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{out}}`
  - div role=“status” “You left the terminal. Press Return to type in it again.”

## Copy

### Template

- “You left the terminal. Press Return to type in it again.”

### Script (default data and state-switched copy)

The script has no copy.
