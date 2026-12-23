<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Worktree dialogs (DeskWorktrees)

- Source: [DeskWorktrees.dc.html](../DeskWorktrees.dc.html)
- Source hash: `sha256:7895cfe5d5960037`
- Page title: Desktop · Worktrees
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `mode` | enum | new / blank / taken / creating / open / noMatch / none | "new" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| mode=new / open | desktop | partial | 0 |
| mode=blank / taken / creating / noMatch / none | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskWorktrees` into `docs/design/export/DeskWorktrees/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| mode=new | dark | `DeskWorktrees/mode-new.dark.png` |
| mode=new | light | `DeskWorktrees/mode-new.light.png` |
| mode=open | dark | `DeskWorktrees/mode-open.dark.png` |
| mode=open | light | `DeskWorktrees/mode-open.light.png` |
| mode=blank | dark | `DeskWorktrees/mode-blank.dark.png` |
| mode=blank | light | `DeskWorktrees/mode-blank.light.png` |
| mode=taken | dark | `DeskWorktrees/mode-taken.dark.png` |
| mode=taken | light | `DeskWorktrees/mode-taken.light.png` |
| mode=creating | dark | `DeskWorktrees/mode-creating.dark.png` |
| mode=creating | light | `DeskWorktrees/mode-creating.light.png` |
| mode=noMatch | dark | `DeskWorktrees/mode-noMatch.dark.png` |
| mode=noMatch | light | `DeskWorktrees/mode-noMatch.light.png` |
| mode=none | dark | `DeskWorktrees/mode-none.dark.png` |
| mode=none | light | `DeskWorktrees/mode-none.light.png` |

## Shared components

- **DeskShell** (theme={{theme}})

## Token

`--danger`, `--elevation-modal`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-selected`, `--font-sans`, `--line`, `--line-focus`, `--line-well`, `--radius-capsule`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-ground`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{isNew}}`
  - section role=“dialog” aria-label=“New worktree” aria-modal=“true”
    - h2 “New worktree”
    - p “A second copy of sigo on its own branch, so new work does not touch what is open now.”
    - label “Branch”
    - input placeholder=“Name of the new branch”
    - p “{{note}}”
    - footer
      - button type=“button” “Cancel”
      - button type=“button”
        - if `{{busy}}`
          - svg
        - “{{go}}”
        - if `{{key}}` “{{key}}”
- if `{{isOpen}}`
  - section role=“dialog” aria-label=“Open worktree” aria-modal=“true”
    - h2 “Open worktree”
    - p “Copies of sigo on MacBook Pro”
    - button aria-label=“Close” type=“button”
      - svg
    - if `{{hasSearch}}`
      - label
        - svg
        - input role=“combobox” aria-label=“Search by branch” aria-expanded=“true” placeholder=“Search by branch”
    - div role=“listbox” aria-label=“Worktrees”
      - each `{{rows}}` as `r`
        - button role=“option” aria-selected=“{{r.on}}” type=“button”
          - svg
          - “{{r.branch}}”
          - “{{r.path}}”
          - “{{r.note}}”
    - if `{{empty}}`
      - p “{{empty.title}}”
      - p “{{empty.text}}”
      - button type=“button” “{{empty.go}}”

## Copy

### Template

- “New worktree”
- “A second copy of sigo on its own branch, so new work does not touch what is open now.”
- “Branch”
- “Name of the new branch”
- “Cancel”
- “Open worktree”
- “Copies of sigo on MacBook Pro”
- “Close”
- “Search by branch”
- “Worktrees”

### Script (default data and state-switched copy)

- “feat/inbox has a worktree already. Open it, or type another name.”
- “Starts from the last commit of feat/sigo-13. Changes that are not committed stay there.”
- “Creating…”
- “Open worktree”
- “Create worktree”
- “~/Code/sigo”
- “Open now”
- “~/Code/sigo.worktrees/feat-inbox”
- “~/Code/sigo.worktrees/fix-terminal-shortcuts”
- “~/Code/sigo.worktrees/docs-how-chat-catches-up”
- “Dec 12”
- “No worktree with this name”
- “Create one for the branch you typed.”
- “sigo has no worktrees yet”
- “They will be listed here, one for each branch.”
- “New worktree…”
