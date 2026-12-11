<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Scratch terminal (ScratchTerminal)

- Source: [ScratchTerminal.dc.html](../ScratchTerminal.dc.html)
- Source hash: `sha256:411d9580d429d376`
- Page title: Sigo Workbench · Scratch terminal
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `scratch` | enum | hidden / open / running-dot / zoomed / with-peek / offline / core-lost | "open" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| scratch=hidden / open / running-dot / zoomed / with-peek / offline / core-lost | desktop | implemented | 0 |
| scratch=hidden / open / running-dot / zoomed / with-peek / offline / core-lost | web | implemented | 0 |

State screenshots (run `pnpm design:render ScratchTerminal` into `docs/design/export/ScratchTerminal/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| scratch=hidden | dark | `ScratchTerminal/scratch-hidden.dark.png` |
| scratch=hidden | light | `ScratchTerminal/scratch-hidden.light.png` |
| scratch=open | dark | `ScratchTerminal/scratch-open.dark.png` |
| scratch=open | light | `ScratchTerminal/scratch-open.light.png` |
| scratch=running-dot | dark | `ScratchTerminal/scratch-running-dot.dark.png` |
| scratch=running-dot | light | `ScratchTerminal/scratch-running-dot.light.png` |
| scratch=zoomed | dark | `ScratchTerminal/scratch-zoomed.dark.png` |
| scratch=zoomed | light | `ScratchTerminal/scratch-zoomed.light.png` |
| scratch=with-peek | dark | `ScratchTerminal/scratch-with-peek.dark.png` |
| scratch=with-peek | light | `ScratchTerminal/scratch-with-peek.light.png` |
| scratch=offline | dark | `ScratchTerminal/scratch-offline.dark.png` |
| scratch=offline | light | `ScratchTerminal/scratch-offline.light.png` |
| scratch=core-lost | dark | `ScratchTerminal/scratch-core-lost.dark.png` |
| scratch=core-lost | light | `ScratchTerminal/scratch-core-lost.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=claude, bots={{bots}}, viewer={{ '' }}, dim-main={{dimMain}}, work-notice={{workNotice}})

## Token

`--accent`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--status-active`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-ground`, `--surface-modal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- button aria-label=“{{entry.label}}” aria-pressed=“{{entry.pressed}}” type=“button” title=“{{entry.title}}”
  - svg
  - kbd “⌃`”
- if `{{hasFilePeek}}`
  - section role=“dialog” aria-label=“orders.ts peek” aria-modal=“false”
    - header
      - h2 “orders.ts”
      - “src/api/orders.ts”
      - button type=“button” title=“Open as pane ⌘↵” “Open as pane”
      - button aria-label=“Close peek” type=“button”
        - svg
    - div role=“region” aria-label=“File content”
      - each `{{fileLines}}` as `f`
        - “{{f.n}}”
        - “{{f.text}}”
- if `{{isOpen}}`
  - section role=“dialog” aria-label=“Scratch · {{root}}” aria-modal=“false”
    - if `{{hasHandle}}`
      - div role=“separator” aria-label=“Resize Scratch” title=“Drag to resize”
    - header
      - svg
      - h2
        - “Scratch”
        - “· {{root}}”
      - button type=“button” title=“Open as pane ⌘↵”
        - “Open as pane”
        - kbd “⌘↵”
      - button aria-label=“{{zoomLabel}}” aria-pressed=“{{zoomed}}” type=“button” title=“{{zoomLabel}} ⌘⇧↵”
        - if `{{zoomed}}`
          - svg
        - if `{{notZoomed}}`
          - svg
      - button aria-label=“Hide Scratch” type=“button” title=“Hide ⌃`”
        - svg
    - div role=“region” aria-label=“Terminal output”
      - each `{{lines}}` as `l`
        - each `{{l}}` as `seg` “{{seg.text}}”

## Copy

### Template

- “⌃`”
- “orders.ts peek”
- “orders.ts”
- “src/api/orders.ts”
- “Open as pane ⌘↵”
- “Open as pane”
- “Close peek”
- “File content”
- “Scratch · {{root}}”
- “Resize Scratch”
- “Drag to resize”
- “Scratch”
- “· {{root}}”
- “⌘↵”
- “{{zoomLabel}} ⌘⇧↵”
- “Hide Scratch”
- “Hide ⌃`”
- “Terminal output”

### Script (default data and state-switched copy)

- “Scratch, Computer offline”
- “Scratch”
- “Computer offline”
- “Hide Scratch ⌃`”
- “Scratch ⌃`”
- “Disabled while the computer is offline. The tooltip reads Computer offline; the tab strip shows no text label.”
- “Toggle the Scratch terminal of this Files root”
- “~/repos/”
- “git status -sb”
- “## main...origin/main”
- “M”
- “GLOSSARY.md”
- “docs/design/decisions/README.md”
- “git log --oneline -3”
- “fix(web): prevent cross-client space-order ping-pong”
- “feat(web): add public product and legal pages”
- “pnpm test --filter @sigo/keymap”
- “RUN”
- “v3.2.4 ~/repos/sigo/packages/keymap”
- “(24 tests) 18ms”
- “(11 tests) 9ms”
- “(8 tests) 4ms”
- “(6 tests) 6ms”
- “Test Files”
- “Tests”
- “Duration”
- “export const Order = z.object({”
- “closeTime: z.number().int(),”
- “export async function listOrders(account: string) {”
- “Can’t reach local core”
- “~/.local/state/herdr/core.sock is not responding”
- “Retried 3 times, next in 8 s”
- “Below is the view from before the disconnect; input is disabled.”
- “Reconnect now”
- “Use another socket”
- “Terminals run inside the core. If the core process itself has stopped, first check in a terminal with”
- “hc ls”
- “whether the terminal is still running.”
- “View connection log”
- “Restore Scratch”
- “Zoom Scratch”
