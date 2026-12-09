<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Changes view (IOSChanges)

- Source: [IOSChanges.dc.html](../IOSChanges.dc.html)
- Source hash: `sha256:940ea16352b75eb3`
- Page title: Sigo iOS changes view
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `screen` | enum | files / file | "files" |
| `changes` | enum | ready / empty / noRepo / unpreviewable / failed | "ready" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| screen=files / file, changes=ready | ios | not-started | 0 |
| changes=empty / noRepo / failed | ios | not-started | 0 |
| screen=files / file, changes=unpreviewable | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSChanges` into `docs/design/export/IOSChanges/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| screen=files, changes=ready | dark | `IOSChanges/screen-files__changes-ready.dark.png` |
| screen=files, changes=ready | light | `IOSChanges/screen-files__changes-ready.light.png` |
| screen=file, changes=ready | dark | `IOSChanges/screen-file__changes-ready.dark.png` |
| screen=file, changes=ready | light | `IOSChanges/screen-file__changes-ready.light.png` |
| changes=empty | dark | `IOSChanges/changes-empty.dark.png` |
| changes=empty | light | `IOSChanges/changes-empty.light.png` |
| changes=noRepo | dark | `IOSChanges/changes-noRepo.dark.png` |
| changes=noRepo | light | `IOSChanges/changes-noRepo.light.png` |
| changes=failed | dark | `IOSChanges/changes-failed.dark.png` |
| changes=failed | light | `IOSChanges/changes-failed.light.png` |
| screen=files, changes=unpreviewable | dark | `IOSChanges/screen-files__changes-unpreviewable.dark.png` |
| screen=files, changes=unpreviewable | light | `IOSChanges/screen-files__changes-unpreviewable.light.png` |
| screen=file, changes=unpreviewable | dark | `IOSChanges/screen-file__changes-unpreviewable.dark.png` |
| screen=file, changes=unpreviewable | light | `IOSChanges/screen-file__changes-unpreviewable.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-subtle`, `--fg-terminal`, `--fill-chip`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-faint`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--surface-card`, `--surface-glass`, `--surface-grouped`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- a aria-label=“{{backLabel}}”
  - svg
- if `{{isList}}`
  - button aria-label=“{{navTitle}}, Changes view. Switch view” aria-expanded=“false” type=“button”
    - “{{navTitle}}”
    - “Changes”
    - “· {{navSub}}”
    - svg
- if `{{isFile}}`
  - “{{navTitle}}”
  - “{{navSub}}”
- if `{{isList}}`
  - if `{{hasFiles}}`
    - “{{fileCount}}”
    - “{{totalAdd}}”
    - “{{totalDel}}”
    - “Uncommitted vs HEAD”
    - nav aria-label=“Changed files”
      - each `{{files}}` as `f`
        - a
          - svg
          - “{{f.name}}”
          - “{{f.dir}}”
          - if `{{f.badge}}` “{{f.badge}}”
          - if `{{f.hasCounts}}`
            - “{{f.add}}”
            - “{{f.del}}”
          - svg
    - p “View only. Hand code changes to an agent, or switch to Terminal.”
  - if `{{showState}}`
    - section role=“status” aria-label=“{{stateTitle}}”
      - svg
      - h2 “{{stateTitle}}”
      - “{{stateDetail}}”
      - if `{{showRetry}}`
        - button type=“button” “Retry”
- if `{{isFile}}`
  - “{{filePath}}”
  - “{{fileAdd}}”
  - “{{fileDel}}”
  - if `{{unpreviewable}}`
    - div role=“status”
      - svg
      - “{{unpreviewableText}}”
  - if `{{showDiff}}`
    - div role=“table” aria-label=“Unified diff”
      - each `{{diffLines}}` as `d`
        - div role=“row”
          - “{{d.no}}”
          - “{{d.mark}}”
          - “{{d.text}}”
  - button type=“button”
    - svg
    - “Previous file”
  - button type=“button”
    - “Next file”
    - svg

## Copy

### Template

- “{{navTitle}}, Changes view. Switch view”
- “Changes”
- “· {{navSub}}”
- “Uncommitted vs HEAD”
- “Changed files”
- “View only. Hand code changes to an agent, or switch to Terminal.”
- “Retry”
- “Unified diff”
- “Previous file”
- “Next file”

### Script (default data and state-switched copy)

- “No uncommitted changes”
- “Versus HEAD · sigo-13”
- “M5 12.5l4.5 4.5L19 7.5”
- “This terminal is not in a git repo”
- “Current directory ~/Downloads”
- “M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5v8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z”
- “Timed out reading changes”
- “git did not respond in time; view not updated”
- “M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18zM12 7v5l3 2”
- “Too large”
- “Binary”
- “repo root”
- “const compact = useCompactPanes(panes,”
- “return (”
- “<div className="pane-grid" style={{ gap }}>”
- “<div className="pane-grid"”
- “data-overview={overview} style={{ gap }}>”
- “{panes.map((pane) => (”
- “compact.has(pane.id)”
- “? <PaneSummary pane={pane} />”
- “: <PaneCard pane={pane} />”
- “<PaneCard pane={pane} />”
- “File too large (over 512 KB), no preview”
- “SIGO-13 wrap-up”
- “claude · sigo-13”
- “Back to Inbox”
- “Back to file list”
