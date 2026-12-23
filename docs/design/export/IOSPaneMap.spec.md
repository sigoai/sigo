<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Pane map (IOSPaneMap)

- Source: [IOSPaneMap.dc.html](../IOSPaneMap.dc.html)
- Source hash: `sha256:e4d5ba58b5dcb8ba`
- Page title: Phone · Split
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | split / many / offline | "split" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=split / many / offline | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSPaneMap` into `docs/design/export/IOSPaneMap/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=split | dark | `IOSPaneMap/state-split.dark.png` |
| state=split | light | `IOSPaneMap/state-split.light.png` |
| state=many | dark | `IOSPaneMap/state-many.dark.png` |
| state=many | light | `IOSPaneMap/state-many.light.png` |
| state=offline | dark | `IOSPaneMap/state-offline.dark.png` |
| state=offline | light | `IOSPaneMap/state-offline.light.png` |

## Shared components

- **MarkIcon** (theme={{theme}}, platform=ios, who={{p.who}}, letter=, quiet={{p.off}}, size=18)
- **StateMark** (theme={{theme}}, platform=ios, size=16, state=working)

## Token

`--fg`, `--fg-muted`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-key-active`, `--fill-scrim`, `--fill-strong`, `--line`, `--line-focus`, `--status-attention`, `--surface-modal`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section role=“dialog” aria-label=“Panes of SIGO-13 wrap-up” aria-modal=“true”
  - header
    - h1 “SIGO-13 wrap-up”
    - “{{place}}”
    - button aria-label=“Close” type=“button”
      - svg
  - if `{{note}}`
    - p role=“status” “{{note}}”
  - div role=“group” aria-label=“Panes”
    - each `{{panes}}` as `p`
      - button aria-label=“{{p.label}}” aria-current=“{{p.here}}” type=“button”
        - component **MarkIcon**
        - “{{p.name}}”
        - if `{{p.needs}}`
          - span role=“img” aria-label=“Needs you”
        - if `{{p.runs}}`
          - component **StateMark**
        - each `{{p.lines}}` as `l` “{{l}}”
  - if `{{canAdd}}`
    - button type=“button” “New terminal here”

## Copy

### Template

- “Panes of SIGO-13 wrap-up”
- “SIGO-13 wrap-up”
- “Close”
- “Panes”
- “Needs you”
- “New terminal here”

### Script (default data and state-switched copy)

- “SIGO-13 wrap-up”
- “● pnpm check”
- “lint ✓ types ✓ tests ✓”
- “● Sub-tickets”
- “SIGO-19 merged”
- “SIGO-20 merged”
- “SIGO-21 merged”
- “SIGO-22 merged”
- “? Mark the Android items”
- “as unverified and move”
- “on to done?”
- “❯ 1 Mark as unverified”
- “➜ sigo git status”
- “On branch feat/sigo-13”
- “➜ sigo”
- “pnpm dev:web”
- “VITE ready in 412 ms”
- “➜ localhost:5173”
- “Check the keymap”
- “Reading keymap.ts”
- “• Comparing the docs”
- “Tests”
- “Read the crash report from the last release”
- “No crash in 0.2.0”
- “Waiting for the next task”
- “sigo · MacBook Pro”
- “Offline. This is from 12 minutes ago.”
- “Needs you”
- “Working”
- “Open now”
