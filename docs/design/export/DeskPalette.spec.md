<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · ⌘K command palette (DeskPalette)

- Source: [DeskPalette.dc.html](../DeskPalette.dc.html)
- Source hash: `sha256:f8215d889542841f`
- Page title: Sigo · Command palette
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
| — | desktop | implemented | 6 |
| — | web | implemented | 5 |

State screenshots (run `pnpm design:render DeskPalette` into `docs/design/export/DeskPalette/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `DeskPalette/default.dark.png` |
| default | light | `DeskPalette/default.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})

## Token

`--accent`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-tile-`, `--fg-subtle`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--radius-tile`, `--status-active`, `--status-attention`, `--surface-ground`, `--surface-popover`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- div role=“dialog” aria-label=“Command palette”
  - svg
  - label “Search terminals, Projects or commands”
  - input type=“text”
  - “All computers”
  - div role=“listbox” aria-label=“Results”
    - each `{{groups}}` as `g`
      - “{{g.label}}”
      - each `{{g.rows}}` as `r`
        - div role=“option” aria-selected=“{{r.selected}}”
          - “{{r.lead}}”
          - “{{r.pre}}”
          - “{{r.hit}}”
          - “{{r.post}}”
          - “{{r.meta}}”
          - kbd “{{r.kbd}}”
  - “↑↓ Select”
  - “↵ Open”
  - “⌘↵ Open in right pane”
  - “esc Close”

## Copy

### Template

- “Command palette”
- “Search terminals, Projects or commands”
- “All computers”
- “Results”
- “↑↓ Select”
- “↵ Open”
- “⌘↵ Open in right pane”
- “esc Close”

### Script (default data and state-switched copy)

- “Terminals”
- “H”
- “SIGO”
- “-13 wrap-up”
- “Waiting for reply · sigo / sigo-13”
- “zsh —”
- “sigo / sigo-13”
- “E”
- “pnpm dev —”
- “edgex-web / security hardening”
- “Projects and worktrees”
- “MacBook Pro · 2 worktrees”
- “Commands”
- “In”
- “beat · new terminal”
- “⌘T”
- “Next needs you”
- “Computer slowdown check · 12m”
- “⌘J”
