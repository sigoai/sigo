<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · New terminal (DeskNewTerminal)

- Source: [DeskNewTerminal.dc.html](../DeskNewTerminal.dc.html)
- Source hash: `sha256:2817ce02516b7f73`
- Page title: Sigo · New terminal
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | desktop | implemented | 0 |
| — | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskNewTerminal` into `docs/design/export/DeskNewTerminal/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `DeskNewTerminal/default.dark.png` |
| default | light | `DeskNewTerminal/default.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})

## Token

`--accent`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-on-tile-1`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--radius-panel`, `--radius-tile`, `--surface-card`, `--surface-ground`, `--tile-1`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- div role=“dialog” aria-label=“New terminal”
  - h2 “New terminal”
  - button aria-label=“Close” type=“button”
    - svg
  - “Where”
  - button type=“button”
    - “MacBook Pro”
    - “/”
    - “H”
    - “sigo”
    - “/”
    - “sigo-13”
    - “feat/sigo-13-component-library”
    - svg
  - “or”
  - a “New worktree”
  - “, giving this task its own branch”
  - “Program”
  - div role=“radiogroup” aria-label=“Program”
    - each `{{runs}}` as `r`
      - button role=“radio” aria-checked=“{{r.checked}}” type=“button”
        - “{{r.name}}”
        - “{{r.sub}}”
  - label “Command”
  - input type=“text”
  - label
    - “Task name”
    - “optional; the agent updates it itself”
  - input type=“text” placeholder=“e.g. SIGO-23 implementation”
  - “Place”
  - div role=“radiogroup” aria-label=“Placement”
    - button role=“radio” aria-checked=“true” type=“button” “New tab”
    - button role=“radio” aria-checked=“false” type=“button” “Split right”
    - button role=“radio” aria-checked=“false” type=“button” “Split below”
  - “Terminals run in the core and keep running when the window is closed”
  - button type=“button” “Cancel”
  - button type=“button”
    - “Create”
    - kbd “⌘↵”

## Copy

### Template

- “New terminal”
- “Close”
- “Where”
- “MacBook Pro”
- “/”
- “H”
- “sigo”
- “sigo-13”
- “feat/sigo-13-component-library”
- “or”
- “New worktree”
- “, giving this task its own branch”
- “Program”
- “Command”
- “Task name”
- “optional; the agent updates it itself”
- “e.g. SIGO-23 implementation”
- “Place”
- “Placement”
- “New tab”
- “Split right”
- “Split below”
- “Terminals run in the core and keep running when the window is closed”
- “Cancel”
- “Create”
- “⌘↵”

### Script (default data and state-switched copy)

- “Last used”
