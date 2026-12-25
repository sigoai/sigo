<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Files (DeskFiles)

- Source: [DeskFiles.dc.html](../DeskFiles.dc.html)
- Source hash: `sha256:d7a3cc98b207ddec`
- Page title: Desktop · Files
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `files` | enum | ready / changed / long / clean / nogit / filter / truncated / loading / drag / menu / offline / refused / error | "ready" |
| `width` | enum | wide / narrow | "wide" |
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
| files=filter / truncated, titlebar=mac | desktop | partial | 0 |
| files=offline, titlebar=mac | desktop | partial | 0 |
| files=refused, titlebar=mac, width=wide | desktop | partial | 0 |
| files=drag / menu, titlebar=mac | desktop | partial | 1 |
| files=ready / changed, titlebar=windows | desktop | not-started | 0 |
| files=clean / nogit, titlebar=mac, width=wide | desktop | partial | 0 |
| files=ready, titlebar=mac, width=narrow | desktop | not-started | 0 |
| files=error, titlebar=mac | desktop | partial | 0 |
| files=ready / loading, titlebar=mac | web | partial | 0 |
| files=filter, titlebar=mac | web | partial | 0 |
| files=changed, titlebar=mac | web | partial | 0 |
| files=clean / nogit, titlebar=mac, width=wide | web | partial | 0 |
| files=menu, titlebar=mac | web | partial | 0 |
| files=ready, titlebar=mac, width=narrow | web | partial | 0 |
| files=long, titlebar=mac | desktop | partial | 0 |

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
| files=truncated, titlebar=mac | dark | `DeskFiles/files-truncated__titlebar-mac.dark.png` |
| files=truncated, titlebar=mac | light | `DeskFiles/files-truncated__titlebar-mac.light.png` |
| files=offline, titlebar=mac | dark | `DeskFiles/files-offline__titlebar-mac.dark.png` |
| files=offline, titlebar=mac | light | `DeskFiles/files-offline__titlebar-mac.light.png` |
| files=refused, width=wide, titlebar=mac | dark | `DeskFiles/files-refused__width-wide__titlebar-mac.dark.png` |
| files=refused, width=wide, titlebar=mac | light | `DeskFiles/files-refused__width-wide__titlebar-mac.light.png` |
| files=drag, titlebar=mac | dark | `DeskFiles/files-drag__titlebar-mac.dark.png` |
| files=drag, titlebar=mac | light | `DeskFiles/files-drag__titlebar-mac.light.png` |
| files=menu, titlebar=mac | dark | `DeskFiles/files-menu__titlebar-mac.dark.png` |
| files=menu, titlebar=mac | light | `DeskFiles/files-menu__titlebar-mac.light.png` |
| files=ready, titlebar=windows | dark | `DeskFiles/files-ready__titlebar-windows.dark.png` |
| files=ready, titlebar=windows | light | `DeskFiles/files-ready__titlebar-windows.light.png` |
| files=changed, titlebar=windows | dark | `DeskFiles/files-changed__titlebar-windows.dark.png` |
| files=changed, titlebar=windows | light | `DeskFiles/files-changed__titlebar-windows.light.png` |
| files=clean, width=wide, titlebar=mac | dark | `DeskFiles/files-clean__width-wide__titlebar-mac.dark.png` |
| files=clean, width=wide, titlebar=mac | light | `DeskFiles/files-clean__width-wide__titlebar-mac.light.png` |
| files=nogit, width=wide, titlebar=mac | dark | `DeskFiles/files-nogit__width-wide__titlebar-mac.dark.png` |
| files=nogit, width=wide, titlebar=mac | light | `DeskFiles/files-nogit__width-wide__titlebar-mac.light.png` |
| files=ready, width=narrow, titlebar=mac | dark | `DeskFiles/files-ready__width-narrow__titlebar-mac.dark.png` |
| files=ready, width=narrow, titlebar=mac | light | `DeskFiles/files-ready__width-narrow__titlebar-mac.light.png` |
| files=error, titlebar=mac | dark | `DeskFiles/files-error__titlebar-mac.dark.png` |
| files=error, titlebar=mac | light | `DeskFiles/files-error__titlebar-mac.light.png` |
| files=long, titlebar=mac | dark | `DeskFiles/files-long__titlebar-mac.dark.png` |
| files=long, titlebar=mac | light | `DeskFiles/files-long__titlebar-mac.light.png` |

## Shared components

- **DeskShell** (width={{width}}, theme={{theme}}, focus={{focus}}, panes={{panes}}, grid={{grid}}, pane-props={{paneProps}}, files-toggle={{filesToggle}}, offline-machine={{offlineMachine}}, header-end={{headerEnd}})
- **ChangeCounts** (theme={{theme}}, added={{total.added}}, removed={{total.removed}}, title=Compared with the last commit)
- **Scrollbar** (theme={{theme}}, height=420)
- **ChangeCounts** (theme={{theme}}, added={{c.added}}, removed={{c.removed}})

## Token

`--accent-dim`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-popover`, `--fg-subtle`, `--fill-faint`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-focus`, `--line-hair`, `--line-overlay`, `--line-overlay-divider`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--surface-float`, `--surface-ground`, `--surface-pane`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{veil}}`
- if `{{railOpen}}`
  - aside aria-label=“Files”
    - header
      - div role=“tablist” aria-label=“Right rail view”
        - button role=“tab” aria-label=“Files” aria-selected=“{{filesTabOn}}” type=“button” title=“Files” “Files”
        - button role=“tab” aria-label=“Changes” aria-selected=“{{changedOn}}” type=“button” title=“Changes since the last commit”
          - “Changes”
          - “{{changeCount}}”
      - button aria-label=“Filter files” aria-pressed=“{{filterOn}}” type=“button” title=“Filter files /”
        - svg
      - button aria-label=“Keep this folder” aria-pressed=“{{kept}}” type=“button” title=“Keep this folder”
        - svg
    - “{{root.name}}”
    - “{{root.detail}}”
    - if `{{hasCounts}}`
      - component **ChangeCounts**
    - if `{{filterOn}}`
      - svg
      - label “Filter files”
      - input type=“text”
      - “{{filterCount}}”
      - if `{{truncated}}`
        - div role=“status” “Showing the first 2,000”
    - if `{{failed}}`
      - div role=“alert”
        - “Could not load files”
        - “The folder is not available. Open a terminal in it and try again.”
        - button type=“button” “Try again”
    - if `{{treeOn}}`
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
              - svg role=“img” aria-label=“An agent is writing this file”
            - if `{{r.hasMark}}`
              - span aria-label=“{{r.markLabel}}” “{{r.mark}}”
    - if `{{changedOn}}`
      - if `{{noChanges}}`
        - div role=“status”
          - “{{noChanges.title}}”
          - “{{noChanges.detail}}”
      - if `{{scrolls}}`
        - component **Scrollbar**
      - ul aria-label=“Changed files”
        - each `{{changeRows}}` as `c`
          - li aria-selected=“{{c.selected}}”
            - “{{c.name}}”
            - if `{{c.live}}`
              - svg role=“img” aria-label=“An agent is writing this file”
            - “{{c.dir}}”
            - component **ChangeCounts**
    - if `{{hasNotice}}`
      - div role=“status”
        - “{{notice.title}}”
        - “{{notice.detail}}”
        - if `{{notice.refused}}`
          - span role=“alert” “{{notice.refused}}”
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
          - svg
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
- “Changes”
- “Changes since the last commit”
- “Filter files”
- “Filter files /”
- “Keep this folder”
- “Compared with the last commit”
- “Showing the first 2,000”
- “Could not load files”
- “The folder is not available. Open a terminal in it and try again.”
- “Try again”
- “{{root.name}} files”
- “An agent is writing this file”
- “Changed files”
- “Window controls”
- “Minimize”
- “Maximize”
- “Close”
- “pane-frame.tsx actions”
- “pane-frame.tsx”

### Script (default data and state-switched copy)

- “No working-tree changes”
- “What you or an agent changes in sigo is listed here until it is committed.”
- “Not a Git repository”
- “Changes are compared with the last commit, and this folder has none.”
- “A”
- “M”
- “D”
- “AGENTS.md”
- “GLOSSARY.md”
- “README.md”
- “Cargo.lock”
- “Cargo.toml”
- “Modified”
- “Added”
- “Deleted”
- “Contains changes”
- “ijl.,”
- “en-US”
- “SidebarAgentGroupHead.tsx”
- “M2.062 12.348a1 1 0 0 1 0-.696 10.750 10.750 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.750 10.750 0 0 1-19.876 0M12 9a3 3 0 1 0 0 6a3 3 0 1 0 0-6”
- “M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM12 3v18”
- “M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6”
- “M12 19h8M4 17l6-6-6-6”
- “m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2”
- “M10 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2zM4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2”
- “Insert path into zsh”
- “apps/web/src/ui/pane-frame.tsx. Nothing is sent until you press Return.”
- “Files”
- “vps-tokyo is offline”
- “These are its files from 4 minutes ago. They open again when it is back.”
- “Cannot open collect.rs while offline.”
- “Peek”
- “Space”
- “Open as pane”
- “Open in editor”
- “Reveal in Finder”
- “Insert path (SIGO-13 wrap-up)”
- “Copy path”
- “⌥⌘C”
- “Copy relative path”
- “Folder root”
