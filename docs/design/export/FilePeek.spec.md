<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · File peek (FilePeek)

- Source: [FilePeek.dc.html](../FilePeek.dc.html)
- Source hash: `sha256:73a2306ded4ad55f`
- Page title: Desktop · File preview
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `peek` | enum | file / diff / markdown / selection / loading / gone / failed / image / binary / oversized / fromTerminal / pane / error / paneError / offline / paneLoading / paneGone / paneBinary / paneImage / paneOffline | "file" |
| `wide` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| peek=file / markdown / loading / gone / image / binary / oversized / offline | desktop | partial | 3 |
| peek=diff | desktop | partial | 0 |
| peek=selection | desktop | partial | 0 |
| peek=pane | desktop | partial | 0 |
| peek=fromTerminal | desktop | partial | 0 |
| peek=failed | desktop | not-started | 0 |
| peek=error | desktop | partial | 0 |
| peek=paneError / paneLoading / paneGone / paneBinary / paneImage / paneOffline | desktop | partial | 0 |
| peek=file / markdown / image | web | partial | 3 |
| peek=binary / oversized / error | web | partial | 0 |
| peek=pane | web | partial | 0 |
| peek=fromTerminal | web | partial | 1 |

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
| peek=fromTerminal | dark | `FilePeek/peek-fromTerminal.dark.png` |
| peek=fromTerminal | light | `FilePeek/peek-fromTerminal.light.png` |
| peek=failed | dark | `FilePeek/peek-failed.dark.png` |
| peek=failed | light | `FilePeek/peek-failed.light.png` |
| peek=error | dark | `FilePeek/peek-error.dark.png` |
| peek=error | light | `FilePeek/peek-error.light.png` |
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

## Shared components

- **DeskFiles** (theme={{theme}}, files=ready, rail={{railOpen}}, selected={{selected}}, focus={{focus}}, panes={{panes}}, grid={{grid}}, pane-props={{paneProps}})
- **DiffLines** (theme={{theme}}, lines={{lines}}, marked={{marked}}, tone={{tone}}, quiet={{quiet}})
- **DiffLines** (theme={{theme}}, lines={{lines}}, marked={{marked}}, tone={{tone}}, quiet={{quiet}})

## Token

`--accent`, `--accent-dim`, `--elevation-modal`, `--elevation-overlay`, `--fg`, `--fg-diff-added`, `--fg-diff-removed`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--fill-scrim`, `--fill-segment`, `--fill-segment-on`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--radius-panel`, `--radius-row`, `--surface-float`, `--surface-pane`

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
        - div role=“tablist” aria-label=“View”
          - each `{{seg}}` as `s`
            - button role=“tab” aria-selected=“{{s.selected}}” type=“button” “{{s.label}}”
      - if `{{canPin}}`
        - button type=“button” title=“Open as pane ↵”
          - “Open as pane”
          - kbd “⏎”
      - button aria-label=“More” type=“button” title=“More”
        - svg
      - button aria-label=“Close” type=“button” title=“Close Esc”
        - svg
    - if `{{hasStrip}}`
      - div role=“status”
        - if `{{strip.live}}`
          - svg
        - “{{strip.text}}”
        - if `{{strip.action}}`
          - button type=“button” “{{strip.action}}”
    - if `{{hasCode}}`
      - div role=“region” aria-label=“File content”
        - component **DiffLines**
    - if `{{isMarkdown}}`
      - article
        - h1 “Sigo”
        - p “An AI workbench for coding agents. Run them on your own computers, answer when they ask, and look at the result from the desktop or the phone.”
        - h2 “Start”
        - p
          - “Run”
          - code “pnpm install”
          - “once, then:”
        - ul
          - li
            - code “pnpm dev:web”
            - “for the web app”
          - li
            - code “pnpm dev:desktop”
            - “for the desktop app”
          - li
            - code “pnpm check”
            - “before you open a pull request”
        - h2 “Words”
        - p
          - “The”
          - “glossary”
          - “says what a Space, a Bot and a Workspace are. Use its words in the app and in the docs.”
    - if `{{isImage}}`
      - svg role=“img” aria-label=“Preview of default.dark.png”
    - if `{{stop}}`
      - div role=“status”
        - “{{stop.title}}”
        - “{{stop.text}}”
        - button type=“button” “{{stop.action}}”
    - if `{{isLoading}}`
      - div role=“status” aria-label=“Reading file from the computer”
        - each `{{bars}}` as `b`
    - if `{{hasSend}}`
      - div role=“toolbar” aria-label=“Selection actions”
        - button type=“button” title=“Puts workbench-layout.tsx:18-23 into its message. You send it.”
          - “Add to SIGO-13 wrap-up”
          - kbd “⌘⏎”
        - button type=“button” “Copy”
- if `{{hasFilePane}}`
  - section aria-label=“{{file.name}} file pane”
    - header
      - svg
      - h2 “{{file.name}}”
      - if `{{hasSeg}}`
        - span aria-label=“18 lines added, 4 removed”
          - “+18”
          - “−4”
        - div role=“tablist” aria-label=“View”
          - each `{{seg}}` as `s`
            - button role=“tab” aria-selected=“{{s.selected}}” type=“button” “{{s.label}}”
      - button aria-label=“Pane actions” type=“button”
        - svg
    - if `{{hasStrip}}`
      - div role=“status”
        - if `{{strip.live}}`
          - svg
        - “{{strip.text}}”
        - if `{{strip.action}}`
          - button type=“button” “{{strip.action}}”
    - if `{{isLoading}}`
      - div role=“status” aria-label=“Reading file from the computer”
        - each `{{bars}}` as `b`
    - if `{{isImage}}`
      - svg role=“img” aria-label=“Preview of default.dark.png”
    - if `{{stop}}`
      - div role=“status”
        - “{{stop.title}}”
        - “{{stop.text}}”
        - button type=“button” “{{stop.action}}”
    - if `{{hasCode}}`
      - div role=“region” aria-label=“File content”
        - component **DiffLines**

## Copy

### Template

- “{{file.name}} peek”
- “View”
- “Open as pane ↵”
- “Open as pane”
- “⏎”
- “More”
- “Close”
- “Close Esc”
- “File content”
- “Sigo”
- “An AI workbench for coding agents. Run them on your own computers, answer when they ask, and look at the result from the desktop or the phone.”
- “Start”
- “Run”
- “pnpm install”
- “once, then:”
- “pnpm dev:web”
- “for the web app”
- “pnpm dev:desktop”
- “for the desktop app”
- “pnpm check”
- “before you open a pull request”
- “Words”
- “The”
- “glossary”
- “says what a Space, a Bot and a Workspace are. Use its words in the app and in the docs.”
- “Preview of default.dark.png”
- “Reading file from the computer”
- “Selection actions”
- “Puts workbench-layout.tsx:18-23 into its message. You send it.”
- “Add to SIGO-13 wrap-up”
- “⌘⏎”
- “Copy”
- “{{file.name}} file pane”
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
- “export function moveFocus(layout: PaneLayout, from: string, step: 1 \| -1) {”
- “/** Columns and rows share one gap, so panes line up. */”
- “// Grid tracks follow the layout tree.”
- “onDrop={(target) => commitLayout(swap(layout, dragging, target))}”
- “GET 200 / 4 ms”
- “GET 200 /src/main.tsx 11 ms”
- “GET 200 /src/ui/sidebar.tsx 6 ms”
- “hmr update /src/ui/pane-frame.tsx”
- “GET 304 /src/ui/tokens.css 2 ms”
- “GET 404 /favicon.ico 1 ms”
- “README.md”
- “docs/design/export/DeskShell · 2880 × 1800 · 412 KB”
- “logs · 6.1 MB”
- “SIGO-13 wrap-up is writing this file”
- “This file was deleted 2 minutes ago. This is what was in it.”
- “This computer is offline. This is the last version read.”
- “The first 2,000 of 48,210 lines”
- “Open in editor”
- “This file has no preview”
- “It is not text or an image. 2.4 MB”
- “Reveal in Finder”
- “This file could not be read”
- “MacBook Pro took too long to answer.”
- “Try again”
- “Could not open this file”
- “The file is outside the folders of your terminals. Open a terminal in its folder and try again.”
- “Preview”
- “Source”
- “File”
- “Changes”
- “Update(apps/web/src/features/workbench/workbench-layout.tsx)”
- “Updated with 18 additions and 4 removals”
- “Write(apps/web/src/features/workbench/pane-drop.ts)”
- “Wrote 11 lines”
- “Running pnpm check…”
- “lint ✓ types ✓ tests running”
- “git:(feat/sigo-13) git status --short”
- “M”
- “A”
- “git:(feat/sigo-13)”
- “SIGO-13 wrap-up”
- “claude · sigo · feat/sigo-13”
- “zsh · sigo”
- “minmax(0, 1.2fr) minmax(0, 1fr)”
