<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Changes sheet (DeskChanges)

- Source: [DeskChanges.dc.html](../DeskChanges.dc.html)
- Source hash: `sha256:b949d21b153c4396`
- Page title: Desktop · Changes sheet
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `changes` | enum | ready / file / selection / live / deleted / noPreview / many / loading / failed / offline / clean | "ready" |
| `width` | enum | wide / narrow | "wide" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| changes=ready / file / selection / live / deleted / noPreview / many / loading / failed / offline / clean, width=wide | desktop | partial | 0 |
| changes=ready, width=narrow | desktop | partial | 0 |
| changes=ready / live, width=wide | web | partial | 0 |
| changes=ready, width=narrow | web | partial | 0 |

State screenshots (run `pnpm design:render DeskChanges` into `docs/design/export/DeskChanges/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| changes=ready, width=wide | dark | `DeskChanges/changes-ready__width-wide.dark.png` |
| changes=ready, width=wide | light | `DeskChanges/changes-ready__width-wide.light.png` |
| changes=file, width=wide | dark | `DeskChanges/changes-file__width-wide.dark.png` |
| changes=file, width=wide | light | `DeskChanges/changes-file__width-wide.light.png` |
| changes=selection, width=wide | dark | `DeskChanges/changes-selection__width-wide.dark.png` |
| changes=selection, width=wide | light | `DeskChanges/changes-selection__width-wide.light.png` |
| changes=live, width=wide | dark | `DeskChanges/changes-live__width-wide.dark.png` |
| changes=live, width=wide | light | `DeskChanges/changes-live__width-wide.light.png` |
| changes=deleted, width=wide | dark | `DeskChanges/changes-deleted__width-wide.dark.png` |
| changes=deleted, width=wide | light | `DeskChanges/changes-deleted__width-wide.light.png` |
| changes=noPreview, width=wide | dark | `DeskChanges/changes-noPreview__width-wide.dark.png` |
| changes=noPreview, width=wide | light | `DeskChanges/changes-noPreview__width-wide.light.png` |
| changes=many, width=wide | dark | `DeskChanges/changes-many__width-wide.dark.png` |
| changes=many, width=wide | light | `DeskChanges/changes-many__width-wide.light.png` |
| changes=loading, width=wide | dark | `DeskChanges/changes-loading__width-wide.dark.png` |
| changes=loading, width=wide | light | `DeskChanges/changes-loading__width-wide.light.png` |
| changes=failed, width=wide | dark | `DeskChanges/changes-failed__width-wide.dark.png` |
| changes=failed, width=wide | light | `DeskChanges/changes-failed__width-wide.light.png` |
| changes=offline, width=wide | dark | `DeskChanges/changes-offline__width-wide.dark.png` |
| changes=offline, width=wide | light | `DeskChanges/changes-offline__width-wide.light.png` |
| changes=clean, width=wide | dark | `DeskChanges/changes-clean__width-wide.dark.png` |
| changes=clean, width=wide | light | `DeskChanges/changes-clean__width-wide.light.png` |
| changes=ready, width=narrow | dark | `DeskChanges/changes-ready__width-narrow.dark.png` |
| changes=ready, width=narrow | light | `DeskChanges/changes-ready__width-narrow.light.png` |

## Shared components

- **DeskFiles** (theme={{theme}}, files={{filesState}}, width={{width}})
- **Scrollbar** (theme={{theme}}, height=330)
- **ChangeCounts** (theme={{theme}}, added={{total.add}}, removed={{total.del}})
- **StateMark** (theme={{theme}}, state=working, size=12)
- **ChangeCounts** (theme={{theme}}, added={{f.add}}, removed={{f.del}})
- **ChangeCounts** (theme={{theme}}, added={{current.add}}, removed={{current.del}})
- **Scrollbar** (theme={{theme}}, height=64, state=hover)
- **DiffLines** (theme={{theme}}, lines={{lines}}, marked={{marked}}, tone={{tone}})

## Token

`--accent-dim`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--font-sans`, `--line-control`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskFiles**
- section role=“dialog” aria-label=“Changes in sigo” aria-modal=“true”
  - if `{{hasList}}`
    - nav aria-label=“Changed files”
      - if `{{scrolls}}`
        - component **Scrollbar**
      - h2 “Changes”
      - “{{total.files}}”
      - component **ChangeCounts**
      - each `{{files}}` as `f`
        - button aria-current=“{{f.on}}” type=“button” title=“{{f.path}}”
          - “{{f.short}}”
          - “{{f.folder}}”
          - if `{{f.live}}`
            - component **StateMark**
          - component **ChangeCounts**
  - header
    - if `{{hasFile}}`
      - h2 “{{current.name}}”
      - component **ChangeCounts**
      - “{{current.dir}}”
    - if `{{hasPager}}`
      - div role=“group” aria-label=“Changed files”
        - button aria-label=“Previous file” type=“button” title=“Previous file ↑”
          - svg
        - “1 of 5”
        - button aria-label=“Next file” type=“button” title=“Next file ↓”
          - svg
    - if `{{hasSeg}}`
      - div role=“tablist” aria-label=“View”
        - each `{{seg}}` as `s`
          - button role=“tab” aria-selected=“{{s.selected}}” type=“button” “{{s.label}}”
    - if `{{canPin}}`
      - button type=“button” title=“Open as pane ↵” “Open as pane”
    - if `{{hasFile}}`
      - button aria-label=“More” type=“button” title=“More”
        - svg
    - button aria-label=“Close” type=“button” title=“Close Esc”
      - svg
  - if `{{strip}}`
    - div role=“status” “{{strip}}”
  - div role=“region” aria-label=“What changed”
    - if `{{scrolls}}`
      - component **Scrollbar**
    - if `{{hasLines}}`
      - component **DiffLines**
    - if `{{isLoading}}`
      - div role=“status” aria-label=“Reading the changes from the computer”
        - each `{{bars}}` as `b`
    - if `{{stop}}`
      - div role=“status”
        - “{{stop.title}}”
        - “{{stop.text}}”
        - if `{{stop.action}}`
          - button type=“button” “{{stop.action}}”
    - if `{{hasSend}}`
      - div role=“toolbar” aria-label=“Selection actions”
        - button type=“button” title=“Puts workbench-layout.tsx:21-26 into its message. You send it.”
          - “Add to SIGO-13 wrap-up”
          - kbd “⌘⏎”
        - button type=“button” “Copy”

## Copy

### Template

- “Changes in sigo”
- “Changed files”
- “Changes”
- “Previous file”
- “Previous file ↑”
- “1 of 5”
- “Next file”
- “Next file ↓”
- “View”
- “Open as pane ↵”
- “Open as pane”
- “More”
- “Close”
- “Close Esc”
- “What changed”
- “Reading the changes from the computer”
- “Selection actions”
- “Puts workbench-layout.tsx:21-26 into its message. You send it.”
- “Add to SIGO-13 wrap-up”
- “⌘⏎”
- “Copy”

### Script (default data and state-switched copy)

- “// Grid tracks follow the layout tree.”
- “// Grid tracks follow the layout tree; a pane never resizes on focus.”
- “focused={pane.id === focusId}”
- “onDragStart={() => setDragging(pane)}”
- “onDrop={(target) => commitLayout(swap(layout, dragging, target))}”
- “onDrop={(target) => {”
- “return {”
- “export function moveFocus(layout: PaneLayout, from: string, step: 1 \| -1) {”
- “/** Columns and rows share one gap, so panes line up. */”
- “export function resolvePaneDrop(layout: PaneLayout, from: PaneNode, to: PaneNode) {”
- “export function PaneLegacy(props: PaneLegacyProps) {”
- “Folder root”
- “"scripts": {”
- “"dev:web": "vite --host 127.0.0.1",”
- “"check:panes": "vitest run pane",”
- “"check:types": "tsc --noEmit",”
- “"build": "vite build"”
- “"devDependencies": {”
- “"@sigo/layout": "workspace:*",”
- “"vitest": "catalog:",”
- “"vite": "catalog:"”
- “export function WorkspaceLayout({ layout, focusId }: WorkspaceLayoutProps) {”
- “return (”
- “<div className="workbench-grid" style={tracks.style}>”
- “{layout.panes.map((pane) => (”
- “<PaneFrame”
- “key={pane.id}”
- “pane={pane}”
- “</div>”
- “function toGridTracks(layout: PaneLayout) {”
- “SidebarAgentGroupHead.tsx”
- “ijl.,”
- “en-US”
- “The changes could not be read”
- “MacBook Pro took too long to answer.”
- “Try again”
- “Everything is committed”
- “What you or an agent changes in sigo next is shown here.”
- “This file has no preview. It is not text or an image.”
- “A large change.”
- “Show it”
- “File”
- “Changes”
- “This computer is offline. These are the last changes read.”
