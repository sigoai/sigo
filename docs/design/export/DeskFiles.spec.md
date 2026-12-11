<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Files (DeskFiles)

- Source: [DeskFiles.dc.html](../DeskFiles.dc.html)
- Source hash: `sha256:1f9dc213f12c181d`
- Page title: Sigo Workbench · Files
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `files` | enum | ready / changed / filter / loading / drag / menu / offline | "ready" |
| `rail` | data | — | — |
| `selected` | data | — | — |
| `focus` | data | — | — |
| `panes` | data | — | — |
| `grid` | data | — | — |
| `paneProps` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| files=ready / loading | desktop | implemented | 0 |
| files=changed | desktop | implemented | 0 |
| files=filter | desktop | implemented | 0 |
| files=offline | desktop | implemented | 0 |
| files=drag / menu | desktop | implemented | 0 |
| files=ready / loading | web | implemented | 0 |
| files=changed | web | implemented | 0 |
| files=filter | web | implemented | 0 |
| files=offline | web | implemented | 0 |
| files=drag / menu | web | implemented | 0 |

State screenshots (run `pnpm design:render DeskFiles` into `docs/design/export/DeskFiles/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| files=ready | dark | `DeskFiles/files-ready.dark.png` |
| files=ready | light | `DeskFiles/files-ready.light.png` |
| files=loading | dark | `DeskFiles/files-loading.dark.png` |
| files=loading | light | `DeskFiles/files-loading.light.png` |
| files=changed | dark | `DeskFiles/files-changed.dark.png` |
| files=changed | light | `DeskFiles/files-changed.light.png` |
| files=filter | dark | `DeskFiles/files-filter.dark.png` |
| files=filter | light | `DeskFiles/files-filter.light.png` |
| files=offline | dark | `DeskFiles/files-offline.dark.png` |
| files=offline | light | `DeskFiles/files-offline.light.png` |
| files=drag | dark | `DeskFiles/files-drag.dark.png` |
| files=drag | light | `DeskFiles/files-drag.light.png` |
| files=menu | dark | `DeskFiles/files-menu.dark.png` |
| files=menu | light | `DeskFiles/files-menu.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus={{focus}}, panes={{panes}}, grid={{grid}}, pane-props={{paneProps}}, files-toggle={{railClosed}})

## Token

`--accent-dim`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-popover`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-selected`, `--font-mono`, `--font-sans`, `--line-overlay`, `--line-overlay-divider`, `--line-well-focus`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--status-active`, `--surface-ground`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{railOpen}}`
  - aside aria-label=“Files”
    - header
      - h2 “Files”
      - button aria-label=“Filter files” aria-pressed=“{{filterOn}}” type=“button” title=“Filter files /”
        - svg
      - button aria-label=“Show changed files only” aria-pressed=“{{changedOn}}” type=“button” title=“Changed files only”
        - svg
      - button aria-label=“Hide files” aria-pressed=“true” type=“button” title=“Files ⌘⇧E”
        - svg
    - “{{root.name}}”
    - “{{root.detail}}”
    - button aria-label=“Keep this folder” aria-pressed=“false” type=“button” title=“Follows the focused pane. Click to keep this folder.”
      - svg
    - if `{{filterOn}}`
      - svg
      - label “Filter files”
      - input type=“text”
      - “{{filterCount}}”
    - if `{{hasSummary}}`
      - p
        - “{{summary.text}}”
        - “{{summary.added}}”
        - “{{summary.removed}}”
    - if `{{hasNotice}}`
      - div role=“status”
        - “{{notice.title}}”
        - “{{notice.detail}}”
    - div role=“tree” aria-label=“{{root.name}} files”
      - each `{{rows}}` as `r`
        - div role=“treeitem” aria-selected=“{{r.selected}}”
          - if `{{r.isDir}}`
            - svg
            - svg
          - if `{{r.isFile}}`
            - svg
          - if `{{r.isSkeleton}}`
          - “{{r.pre}}”
          - “{{r.hit}}”
          - “{{r.post}}”
          - if `{{r.live}}`
            - span role=“img” aria-label=“An agent is writing this file”
          - if `{{r.hasMark}}`
            - span aria-label=“{{r.markLabel}}” “{{r.mark}}”
- if `{{hasMenu}}`
  - div role=“menu” aria-label=“pane-frame.tsx actions”
    - each `{{menu}}` as `m`
      - if `{{m.isItem}}`
        - button role=“menuitem” type=“button”
          - “{{m.label}}”
          - “{{m.note}}”
      - if `{{m.isSep}}`
        - div role=“separator”
- if `{{hasGhost}}`
  - svg
  - “pane-frame.tsx”

## Copy

### Template

- “Files”
- “Filter files”
- “Filter files /”
- “Show changed files only”
- “Changed files only”
- “Hide files”
- “Files ⌘⇧E”
- “Keep this folder”
- “Follows the focused pane. Click to keep this folder.”
- “{{root.name}} files”
- “An agent is writing this file”
- “pane-frame.tsx actions”
- “pane-frame.tsx”

### Script (default data and state-switched copy)

- “A”
- “M”
- “D”
- “AGENTS.md”
- “GLOSSARY.md”
- “README.md”
- “Modified”
- “Added”
- “Deleted”
- “Contains changes”
- “Insert path into zsh”
- “apps/web/src/ui/pane-frame.tsx · will not press Enter automatically”
- “Computer offline”
- “Showing files from 4 min ago. Files open again when the computer is back.”
- “Peek”
- “Space”
- “Open as pane”
- “Insert path”
- “SIGO-13 wrap-up”
- “Copy path”
- “⌥⌘C”
- “Copy relative path”
- “Open in editor”
- “Reveal in Finder”
