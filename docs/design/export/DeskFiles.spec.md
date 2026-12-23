<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Files (DeskFiles)

- Source: [DeskFiles.dc.html](../DeskFiles.dc.html)
- Source hash: `sha256:6597f8577cb7927b`
- Page title: Sigo Workbench · Files
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `files` | enum | ready / changed / filter / loading / drag / menu / offline / error | "ready" |
| `titlebar` | enum | mac / windows | "mac" |
| `rail` | data | — | — |
| `selected` | data | — | — |
| `focus` | data | — | — |
| `panes` | data | — | — |
| `grid` | data | — | — |
| `paneProps` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| files=ready / loading, titlebar=mac | desktop | partial | 0 |
| files=changed, titlebar=mac | desktop | partial | 0 |
| files=filter, titlebar=mac | desktop | partial | 0 |
| files=offline, titlebar=mac | desktop | partial | 0 |
| files=error, titlebar=mac | desktop | partial | 0 |
| files=drag / menu, titlebar=mac | desktop | partial | 1 |
| files=ready / changed, titlebar=windows | desktop | not-started | 0 |

State screenshots (run `pnpm design:render DeskFiles` into `docs/design/export/DeskFiles/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| files=ready, titlebar=mac | dark | `DeskFiles/files-ready__titlebar-mac.dark.png` |
| files=ready, titlebar=mac | light | `DeskFiles/files-ready__titlebar-mac.light.png` |
| files=loading, titlebar=mac | dark | `DeskFiles/files-loading__titlebar-mac.dark.png` |
| files=loading, titlebar=mac | light | `DeskFiles/files-loading__titlebar-mac.light.png` |
| files=changed, titlebar=mac | dark | `DeskFiles/files-changed__titlebar-mac.dark.png` |
| files=changed, titlebar=mac | light | `DeskFiles/files-changed__titlebar-mac.light.png` |
| files=filter, titlebar=mac | dark | `DeskFiles/files-filter__titlebar-mac.dark.png` |
| files=filter, titlebar=mac | light | `DeskFiles/files-filter__titlebar-mac.light.png` |
| files=offline, titlebar=mac | dark | `DeskFiles/files-offline__titlebar-mac.dark.png` |
| files=offline, titlebar=mac | light | `DeskFiles/files-offline__titlebar-mac.light.png` |
| files=error, titlebar=mac | dark | `DeskFiles/files-error__titlebar-mac.dark.png` |
| files=error, titlebar=mac | light | `DeskFiles/files-error__titlebar-mac.light.png` |
| files=drag, titlebar=mac | dark | `DeskFiles/files-drag__titlebar-mac.dark.png` |
| files=drag, titlebar=mac | light | `DeskFiles/files-drag__titlebar-mac.light.png` |
| files=menu, titlebar=mac | dark | `DeskFiles/files-menu__titlebar-mac.dark.png` |
| files=menu, titlebar=mac | light | `DeskFiles/files-menu__titlebar-mac.light.png` |
| files=ready, titlebar=windows | dark | `DeskFiles/files-ready__titlebar-windows.dark.png` |
| files=ready, titlebar=windows | light | `DeskFiles/files-ready__titlebar-windows.light.png` |
| files=changed, titlebar=windows | dark | `DeskFiles/files-changed__titlebar-windows.dark.png` |
| files=changed, titlebar=windows | light | `DeskFiles/files-changed__titlebar-windows.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus={{focus}}, panes={{panes}}, grid={{grid}}, pane-props={{paneProps}}, files-toggle={{filesToggle}}, header-end={{headerEnd}})

## Token

`--accent-dim`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-selected`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--line-well-focus`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--status-active`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{railOpen}}`
  - aside aria-label=“Files”
    - header
      - div role=“tablist” aria-label=“Right rail view”
        - button role=“tab” aria-label=“Files” aria-selected=“{{filesTabOn}}” type=“button” title=“Files”
          - svg
          - “Files”
        - button role=“tab” aria-label=“{{changesLabel}}” aria-selected=“{{changedOn}}” type=“button” title=“Changes: uncommitted, relative to HEAD”
          - svg
          - “Changes”
          - if `{{hasChangeCount}}` “5”
    - “{{root.name}}”
    - “{{root.detail}}”
    - button aria-label=“Filter files” aria-pressed=“{{filterOn}}” type=“button” title=“Filter files /”
      - svg
    - button aria-label=“Keep this folder” aria-pressed=“false” type=“button” title=“Follows the focused pane. Click to keep this folder.”
      - svg
    - if `{{filterOn}}`
      - svg
      - label “Filter files”
      - input type=“text”
      - “{{filterCount}}”
    - if `{{hasNotice}}`
      - div role=“status”
        - “{{notice.title}}”
        - “{{notice.detail}}”
    - if `{{hasError}}`
      - div role=“alert”
        - “{{error.title}}”
        - “{{error.detail}}”
        - button type=“button” “Try again”
    - if `{{filesTabOn}}`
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
    - if `{{changedOn}}`
      - “5 files · relative to HEAD”
      - “+46”
      - “−12”
      - ul aria-label=“Changed files”
        - each `{{changeRows}}` as `c`
          - li aria-selected=“{{c.selected}}”
            - “{{c.name}}”
            - if `{{c.live}}`
              - span role=“img” aria-label=“An agent is writing this file”
            - “{{c.dir}}”
            - “{{c.added}}”
            - “{{c.removed}}”
- if `{{isWindows}}`
  - div role=“group” aria-label=“Window controls”
    - button aria-label=“Minimize” type=“button”
      - svg
    - button aria-label=“Maximize” type=“button”
      - svg
    - button aria-label=“Close” type=“button”
      - svg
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
- “Right rail view”
- “Changes: uncommitted, relative to HEAD”
- “Changes”
- “5”
- “Filter files”
- “Filter files /”
- “Keep this folder”
- “Follows the focused pane. Click to keep this folder.”
- “Try again”
- “{{root.name}} files”
- “An agent is writing this file”
- “5 files · relative to HEAD”
- “+46”
- “−12”
- “Changed files”
- “Window controls”
- “Minimize”
- “Maximize”
- “Close”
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
- “Files”
- “Changes”
- “Changes, 5 files”
- “Computer offline”
- “Showing files from 4 min ago. Files open again when the computer is back.”
- “Could not load files”
- “The folder is not available. Open a terminal in it and try again.”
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
- “Folder root”
