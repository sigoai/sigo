<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Scratch terminal (ScratchTerminal)

- Source: [ScratchTerminal.dc.html](../ScratchTerminal.dc.html)
- Source hash: `sha256:38ef76ba6ac08bbf`
- Page title: Desktop · Scratch terminal
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `scratch` | enum | open / zoomed / with-peek / running-dot / core-lost | "open" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| scratch=open / running-dot / zoomed / with-peek / core-lost | desktop | partial | 2 |
| scratch=open / running-dot / zoomed / with-peek / core-lost | web | partial | 3 |

State screenshots (run `pnpm design:render ScratchTerminal` into `docs/design/export/ScratchTerminal/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| scratch=open | dark | `ScratchTerminal/scratch-open.dark.png` |
| scratch=open | light | `ScratchTerminal/scratch-open.light.png` |
| scratch=running-dot | dark | `ScratchTerminal/scratch-running-dot.dark.png` |
| scratch=running-dot | light | `ScratchTerminal/scratch-running-dot.light.png` |
| scratch=zoomed | dark | `ScratchTerminal/scratch-zoomed.dark.png` |
| scratch=zoomed | light | `ScratchTerminal/scratch-zoomed.light.png` |
| scratch=with-peek | dark | `ScratchTerminal/scratch-with-peek.dark.png` |
| scratch=with-peek | light | `ScratchTerminal/scratch-with-peek.light.png` |
| scratch=core-lost | dark | `ScratchTerminal/scratch-core-lost.dark.png` |
| scratch=core-lost | light | `ScratchTerminal/scratch-core-lost.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=claude, dim-main={{lost}}, tab-create-open={{running}}, scratch-running={{running}})
- **FilePeek** (theme={{theme}}, peek=diff)

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-row`, `--status-active`, `--status-done`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- if `{{plain}}`
  - component **DeskShell**
- if `{{withPeek}}`
  - component **FilePeek**
- if `{{open}}`
  - section role=“dialog” aria-label=“Scratch terminal of sigo” aria-modal=“false”
    - if `{{canResize}}`
      - div role=“separator” aria-label=“Resize”
    - header
      - svg
      - h2 “Scratch terminal”
      - “sigo”
      - button type=“button”
        - “Open as pane”
        - “⌘⏎”
      - button aria-label=“{{sizeLabel}}” type=“button” title=“{{sizeLabel}}”
        - svg
      - button aria-label=“Hide” type=“button” title=“Hide ⌘J”
        - svg
    - div role=“region” aria-label=“Terminal output”
      - each `{{lines}}` as `l`
        - each `{{l}}` as `s` “{{s.text}}”
    - if `{{lost}}`
      - div role=“status”
        - “Your terminals do not answer”
        - “What you see is from a minute ago. What runs in them may still be running.”
        - button type=“button” “Reconnect”

## Copy

### Template

- “Scratch terminal of sigo”
- “Resize”
- “Scratch terminal”
- “sigo”
- “Open as pane”
- “⌘⏎”
- “Hide”
- “Hide ⌘J”
- “Terminal output”
- “Your terminals do not answer”
- “What you see is from a minute ago. What runs in them may still be running.”
- “Reconnect”

### Script (default data and state-switched copy)

- “git:(feat/sigo-13)”
- “git diff --shortstat”
- “git log --oneline -3”
- “Merge SIGO-22”
- “feat(ui): mobile overlays”
- “Merge SIGO-19 mobile forms”
- “pnpm test --filter keymap”
- “in 612 ms”
- “Make smaller”
- “Make larger”
- “m7 6 5 5 5-5M7 13l5 5 5-5”
- “m17 11-5-5-5 5M17 18l-5-5-5 5”
