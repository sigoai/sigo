<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · File peek (FilePeek)

- Source: [FilePeek.dc.html](../FilePeek.dc.html)
- Source hash: `sha256:c48efd58f41fcb45`
- Page title: Sigo Workbench · File peek
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `peek` | enum | file / diff / markdown / selection / loading / gone / image / binary / oversized / fromTerminal / pane / error / paneError / offline / paneLoading / paneGone / paneBinary / paneImage / paneOffline | "file" |
| `wide` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| peek=file / markdown / loading / gone / image / binary / oversized / offline | desktop | partial | 0 |
| peek=diff | desktop | partial | 0 |
| peek=selection | desktop | partial | 0 |
| peek=pane | desktop | partial | 0 |
| peek=paneError / paneLoading / paneGone / paneBinary / paneImage / paneOffline | desktop | partial | 0 |
| peek=fromTerminal | desktop | partial | 0 |
| peek=error | desktop | partial | 0 |

State screenshots (run `pnpm design:render FilePeek` into `docs/design/export/FilePeek/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| peek=file | dark | `FilePeek/peek-file.dark.png` |
| peek=file | light | `FilePeek/peek-file.light.png` |
| peek=markdown | dark | `FilePeek/peek-markdown.dark.png` |
| peek=markdown | light | `FilePeek/peek-markdown.light.png` |
| peek=loading | dark | `FilePeek/peek-loading.dark.png` |
| peek=loading | light | `FilePeek/peek-loading.light.png` |
| peek=gone | dark | `FilePeek/peek-gone.dark.png` |
| peek=gone | light | `FilePeek/peek-gone.light.png` |
| peek=image | dark | `FilePeek/peek-image.dark.png` |
| peek=image | light | `FilePeek/peek-image.light.png` |
| peek=binary | dark | `FilePeek/peek-binary.dark.png` |
| peek=binary | light | `FilePeek/peek-binary.light.png` |
| peek=oversized | dark | `FilePeek/peek-oversized.dark.png` |
| peek=oversized | light | `FilePeek/peek-oversized.light.png` |
| peek=offline | dark | `FilePeek/peek-offline.dark.png` |
| peek=offline | light | `FilePeek/peek-offline.light.png` |
| peek=diff | dark | `FilePeek/peek-diff.dark.png` |
| peek=diff | light | `FilePeek/peek-diff.light.png` |
| peek=selection | dark | `FilePeek/peek-selection.dark.png` |
| peek=selection | light | `FilePeek/peek-selection.light.png` |
| peek=pane | dark | `FilePeek/peek-pane.dark.png` |
| peek=pane | light | `FilePeek/peek-pane.light.png` |
| peek=paneError | dark | `FilePeek/peek-paneError.dark.png` |
| peek=paneError | light | `FilePeek/peek-paneError.light.png` |
| peek=paneLoading | dark | `FilePeek/peek-paneLoading.dark.png` |
| peek=paneLoading | light | `FilePeek/peek-paneLoading.light.png` |
| peek=paneGone | dark | `FilePeek/peek-paneGone.dark.png` |
| peek=paneGone | light | `FilePeek/peek-paneGone.light.png` |
| peek=paneBinary | dark | `FilePeek/peek-paneBinary.dark.png` |
| peek=paneBinary | light | `FilePeek/peek-paneBinary.light.png` |
| peek=paneImage | dark | `FilePeek/peek-paneImage.dark.png` |
| peek=paneImage | light | `FilePeek/peek-paneImage.light.png` |
| peek=paneOffline | dark | `FilePeek/peek-paneOffline.dark.png` |
| peek=paneOffline | light | `FilePeek/peek-paneOffline.light.png` |
| peek=fromTerminal | dark | `FilePeek/peek-fromTerminal.dark.png` |
| peek=fromTerminal | light | `FilePeek/peek-fromTerminal.light.png` |
| peek=error | dark | `FilePeek/peek-error.dark.png` |
| peek=error | light | `FilePeek/peek-error.light.png` |

## Shared components

- **DeskFiles** (theme={{theme}}, files=ready, rail={{railOpen}}, selected={{selected}}, focus={{focus}}, panes={{panes}}, grid={{grid}}, pane-props={{paneProps}})

## Token

`--accent`, `--accent-dim`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-diff-added`, `--fill-diff-removed`, `--fill-primary`, `--fill-regular`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-row`, `--status-active`, `--status-active-dim`, `--surface-float`, `--surface-modal`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskFiles**
- if `{{hasTarget}}`
- if `{{hasPeek}}`
  - section role=“dialog” aria-label=“{{file.name}} peek” aria-modal=“false”
    - header
      - svg
      - h2 “{{file.name}}”
      - “{{file.dir}}”
      - if `{{hasSeg}}`
        - div role=“tablist” aria-label=“File view”
          - each `{{seg}}` as `s`
            - button role=“tab” aria-selected=“{{s.selected}}” type=“button” “{{s.label}}”
      - if `{{canPin}}`
        - button type=“button” title=“Open as pane ↵”
          - “Open as pane”
          - kbd “↵”
      - button aria-label=“More actions” type=“button” title=“Copy path, Open in editor, Reveal in Finder”
        - svg
      - button aria-label=“Close peek” type=“button” title=“Close Esc”
        - svg
    - if `{{hasStrip}}`
      - p role=“status”
        - if `{{strip.live}}`
        - “{{strip.text}}”
        - “{{strip.right}}”
    - if `{{hasCode}}`
      - div role=“region” aria-label=“File content”
        - each `{{lines}}` as `l`
          - “{{l.num}}”
          - “{{l.sign}}”
          - “{{l.text}}”
    - if `{{isMarkdown}}`
      - article
        - h1 “Glossary”
        - p “Canonical product and architecture vocabulary. Use these terms in code, documentation and user-facing copy.”
        - h2 “Environment”
        - p
          - “A place where terminals run. Use”
          - code “Environment”
          - “in architecture, domain and API concepts. The user-facing name is”
          - “Computer”
          - “.”
        - ul
          - li “My computers”
          - li “This computer”
          - li “Computer offline”
        - h2 “Machine target”
        - p
          - “A target reached through”
          - code “hc machine”
          - “. The user-facing name is”
          - “Remote machine”
          - “.”
        - h2 “Agent states”
        - p
          - “Needs you, In progress, Done, Idle and Error. A device that watches without typing is”
          - “Observing”
          - “.”
    - if `{{isImage}}`
      - svg role=“img” aria-label=“Preview of default.dark.png”
    - if `{{isBinary}}`
      - div role=“status”
        - “Binary file, no preview”
        - “core-history.sqlite · 2.4 MB”
        - button type=“button” “Reveal in Finder”
        - button type=“button” “Copy path”
    - if `{{hasError}}`
      - div role=“alert”
        - “{{error.title}}”
        - “{{error.detail}}”
        - button type=“button” “Try again”
    - if `{{isLoading}}`
      - div role=“status” aria-label=“Reading file from the computer”
        - each `{{bars}}` as `b`
    - if `{{hasSend}}`
      - div role=“toolbar” aria-label=“Selection actions”
        - button type=“button” title=“Inserts workbench-layout.tsx:18-23. Does not press Enter.”
          - “Send to SIGO-13 wrap-up”
          - kbd “⌘↵”
        - button type=“button” “Copy”
    - footer
      - each `{{hints}}` as `h`
        - kbd “{{h.key}}”
        - “{{h.label}}”
      - “{{file.info}}”
- if `{{hasFilePane}}`
  - section aria-label=“{{file.name}} file pane”
    - header
      - svg
      - h2 “{{file.name}}”
      - “sigo-13 · feat/sigo-13”
      - if `{{hasSeg}}`
        - span aria-label=“18 lines added, 4 removed”
          - “+18”
          - “−4”
        - div role=“tablist” aria-label=“File view”
          - each `{{seg}}` as `s`
            - button role=“tab” aria-selected=“{{s.selected}}” type=“button” “{{s.label}}”
      - button aria-label=“Pane actions” type=“button”
        - svg
    - if `{{hasStrip}}`
      - p role=“status”
        - if `{{strip.live}}`
        - “{{strip.text}}”
        - “{{strip.right}}”
    - if `{{isLoading}}`
      - div role=“status” aria-label=“Reading file from the computer”
        - each `{{bars}}` as `b`
    - if `{{isImage}}`
      - svg role=“img” aria-label=“Preview of default.dark.png”
    - if `{{isBinary}}`
      - div role=“status”
        - “Binary file, no preview”
        - “core-history.sqlite · 2.4 MB”
        - button type=“button” “Reveal in Finder”
        - button type=“button” “Copy path”
    - if `{{hasError}}`
      - div role=“alert”
        - “{{error.title}}”
        - “{{error.detail}}”
        - button type=“button” “Try again”
    - if `{{hasCode}}`
      - div role=“region” aria-label=“File content”
        - each `{{lines}}` as `l`
          - “{{l.num}}”
          - “{{l.sign}}”
          - “{{l.text}}”

## Copy

### Template

- “{{file.name}} peek”
- “File view”
- “Open as pane ↵”
- “Open as pane”
- “↵”
- “More actions”
- “Copy path, Open in editor, Reveal in Finder”
- “Close peek”
- “Close Esc”
- “File content”
- “Glossary”
- “Canonical product and architecture vocabulary. Use these terms in code, documentation and user-facing copy.”
- “Environment”
- “A place where terminals run. Use”
- “in architecture, domain and API concepts. The user-facing name is”
- “Computer”
- “.”
- “My computers”
- “This computer”
- “Computer offline”
- “Machine target”
- “A target reached through”
- “hc machine”
- “. The user-facing name is”
- “Remote machine”
- “Agent states”
- “Needs you, In progress, Done, Idle and Error. A device that watches without typing is”
- “Observing”
- “Preview of default.dark.png”
- “Binary file, no preview”
- “core-history.sqlite · 2.4 MB”
- “Reveal in Finder”
- “Copy path”
- “Try again”
- “Reading file from the computer”
- “Selection actions”
- “Inserts workbench-layout.tsx:18-23. Does not press Enter.”
- “Send to SIGO-13 wrap-up”
- “⌘↵”
- “Copy”
- “{{file.name}} file pane”
- “sigo-13 · feat/sigo-13”
- “18 lines added, 4 removed”
- “+18”
- “−4”
- “Pane actions”

### Script (default data and state-switched copy)

- “// Grid tracks follow the layout tree; a pane never resizes on focus.”
- “export function WorkspaceLayout({ layout, focusId }: WorkspaceLayoutProps) {”
- “return (”
- “<div className="workbench-grid" style={tracks.style}>”
- “{layout.panes.map((pane) => (”
- “<PaneFrame”
- “key={pane.id}”
- “pane={pane}”
- “focused={pane.id === focusId}”
- “onDragStart={() => setDragging(pane)}”
- “onDrop={(target) => {”
- “</div>”
- “function toGridTracks(layout: PaneLayout) {”
- “return {”
- “// Grid tracks follow the layout tree.”
- “@@ -17,9 +19,14 @@ export function WorkspaceLayout”
- “onDrop={(target) => commitLayout(swap(layout, dragging, target))}”
- “@@ -31,6 +38,6 @@ function toGridTracks”
- “core attach pane=7 size=132x41”
- “core output pane=7 bytes=4096”
- “relay frame seq=”
- “len=1380”
- “core resize pane=3 size=96x28”
- “relay ack seq=”
- “core status pane=7 state=in-progress”
- “TypeScript JSX · 39 lines”
- “GLOSSARY.md”
- “Markdown · 96 lines”
- “Reading from MacBook Pro”
- “docs/design/export/MainCards”
- “PNG · 2880 × 1800 · 412 KB”
- “Binary · 2.4 MB”
- “Plain text · 6.1 MB”
- “TypeScript JSX”
- “claude is writing this file”
- “Updated just now”
- “This file was deleted. Showing the last version read.”
- “Computer offline. Showing the last version read.”
- “Large file. Showing the first 2,000 of 48,210 lines.”
- “Open in editor to see all”
- “Opened from pnpm dev:web”
- “Line 14”
- “Preview”
- “Source”
- “File”
- “Diff”
- “Update(apps/web/src/features/workbench/workbench-layout.tsx)”
- “Updated with 18 additions and 4 removals”
- “Write(apps/web/src/features/workbench/pane-drop.ts)”
- “Wrote 42 lines”
- “Running pnpm check…”
- “lint ✓ types ✓ tests running”
- “git:(feat/sigo-13) git status --short”
- “M”
- “A”
- “git:(feat/sigo-13)”
- “SIGO-13 wrap-up”
- “claude · sigo-13 · feat/sigo-13”
- “minmax(0, 1.2fr) minmax(0, 1fr)”
- “Could not open this file”
- “The file is outside the folders of your terminals. Open a terminal in its folder and try again.”
- “Esc”
- “Close”
- “Open as pane”
- “Browse files”
