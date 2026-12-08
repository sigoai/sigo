<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Worktree dialogs (DeskWorktrees)

- Source: [DeskWorktrees.dc.html](../DeskWorktrees.dc.html)
- Source hash: `sha256:8a2b6d0fde5fadba`
- Page title: Sigo - Worktree dialogs
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `mode` | enum | new / open | "new" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| mode=new / open | web | implemented | 0 |
| mode=new / open | desktop | implemented | 0 |

State screenshots (run `pnpm design:render DeskWorktrees` into `docs/design/export/DeskWorktrees/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| mode=new | dark | `DeskWorktrees/mode-new.dark.png` |
| mode=new | light | `DeskWorktrees/mode-new.light.png` |
| mode=open | dark | `DeskWorktrees/mode-open.dark.png` |
| mode=open | light | `DeskWorktrees/mode-open.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})

## Token

`--accent`, `--elevation-modal`, `--fg`, `--fg-muted`, `--fg-on-accent`, `--fg-subtle`, `--fill-hover`, `--fill-regular`, `--fill-scrim`, `--font-mono`, `--font-sans`, `--line`, `--line-focus`, `--line-hair`, `--line-well-focus`, `--radius-capsule`, `--radius-inner`, `--radius-panel`, `--surface-card`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“{{title}}”
  - header
    - h2 “{{title}}”
    - “Sigo on Studio Mac”
    - code “/Users/dev/Code/sigo”
  - button aria-label=“Close” type=“button”
    - svg
  - label “{{label}}”
  - if `{{isOpen}}`
    - input role=“combobox” aria-expanded=“true” placeholder=“Branch, directory or path”
  - if `{{isNew}}`
    - input type=“text”
  - if `{{isOpen}}`
    - div role=“listbox” aria-label=“Checkouts”
      - div role=“option” aria-selected=“false”
        - “main”
        - “sigo”
        - “Current”
        - “Main checkout”
        - “Project open”
        - code “/Users/dev/Code/sigo”
      - div role=“option” aria-selected=“true”
        - “feature/inbox”
        - “feature+inbox”
        - “Project open”
        - code “/Users/dev/Code/sigo.worktrees/feature+inbox”
      - div role=“option” aria-selected=“false”
        - “d4e17c1”
        - “audit”
        - code “/Users/dev/Code/sigo.worktrees/audit”
  - div role=“status”
    - “{{hint}}”
    - if `{{isNew}}`
      - code “/Users/dev/Code/sigo.worktrees/feature+worktree-menu”
  - “{{keys}}”
  - button type=“button” “Cancel”
  - button type=“button” “{{action}}”

## Copy

### Template

- “Sigo on Studio Mac”
- “/Users/dev/Code/sigo”
- “Close”
- “Branch, directory or path”
- “Checkouts”
- “main”
- “sigo”
- “Current”
- “Main checkout”
- “Project open”
- “feature/inbox”
- “feature+inbox”
- “/Users/dev/Code/sigo.worktrees/feature+inbox”
- “d4e17c1”
- “audit”
- “/Users/dev/Code/sigo.worktrees/audit”
- “/Users/dev/Code/sigo.worktrees/feature+worktree-menu”
- “Cancel”

### Script (default data and state-switched copy)

- “Open worktree”
- “New worktree”
- “Filter worktrees”
- “Branch name”
- “Enter opens Inbox in its last available Tab.”
- “Enter creates the branch from this checkout's HEAD (main) and opens its Project.”
- “Up and down to move, Esc to close”
- “Esc Close”
- “Create worktree”
