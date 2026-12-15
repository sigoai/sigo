<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Pane map (IOSPaneMap)

- Source: [IOSPaneMap.dc.html](../IOSPaneMap.dc.html)
- Source hash: `sha256:10a9581429a93c1c`
- Page title: Sigo iOS pane map
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `names` | enum | auto / named | "auto" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| names=auto / named | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSPaneMap` into `docs/design/export/IOSPaneMap/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| names=auto | dark | `IOSPaneMap/names-auto.dark.png` |
| names=auto | light | `IOSPaneMap/names-auto.light.png` |
| names=named | dark | `IOSPaneMap/names-named.dark.png` |
| names=named | light | `IOSPaneMap/names-named.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fg-terminal`, `--fill-grabber`, `--fill-key`, `--fill-scrim`, `--line-focus`, `--line-hair`, `--status-active`, `--status-attention`, `--surface-card`, `--surface-modal`, `--surface-terminal`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fg-terminal`, `--fill-grabber`, `--fill-key`, `--fill-scrim`, `--line-focus`, `--line-hair`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-modal`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Panes in tab”
  - “SIGO-13 wrap-up”
  - “sigo · sigo-13 · 3 panes”
  - button aria-label=“Close” type=“button”
    - svg
  - a aria-label=“{{n.a}}, waiting for reply, currently viewing” → IOSTerminal
    - “{{n.a}}”
    - “● pnpm check lint ✓ types ✓ boundaries ✓ tests 412 passed · 0 failed ● Sub-ticket status SIGO-19 mobile forms done SIGO-20 mobile overlays done SIGO-21 mobile display done SIGO-22 completeness done Ready to tick SIGO-13 acceptance in the issue tracker. ? Mark them as “unverified” and move to done? ❯ 1 Mark as unverified, move to done 2 Wait until I finish testing on Android”
    - “Waiting for reply · 4m”
  - a aria-label=“{{n.b}}, idle”
    - “{{n.b}}”
    - “➜ sigo git:(feat/sigo-13) gst nothing to commit, working tree clean ➜ sigo git:(feat/sigo-13) █”
  - a aria-label=“{{n.c}}, running, operated from MacBook”
    - “{{n.c}}”
    - “VITE v7.1.3 ready in 412 ms ➜ Local: http://127.0.0.1:5173/ 10:42:30 hmr update /src/terminal-reply”
  - p “Thumbnails update live. Swipe left or right on the title of the terminal page to switch panes too.”
  - “Other tabs in the same Space”
  - each `{{tabs}}` as `t`
    - a
      - each `{{t.cells}}` as `c`
      - “{{t.name}}”
      - “{{t.meta}}”
      - svg
  - button type=“button”
    - svg
    - “New terminal in this tab”

## Copy

### Template

- “Panes in tab”
- “SIGO-13 wrap-up”
- “sigo · sigo-13 · 3 panes”
- “Close”
- “{{n.a}}, waiting for reply, currently viewing”
- “● pnpm check lint ✓ types ✓ boundaries ✓ tests 412 passed · 0 failed ● Sub-ticket status SIGO-19 mobile forms done SIGO-20 mobile overlays done SIGO-21 mobile display done SIGO-22 completeness done Ready to tick SIGO-13 acceptance in the issue tracker. ? Mark them as “unverified” and move to done? ❯ 1 Mark as unverified, move to done 2 Wait until I finish testing on Android”
- “Waiting for reply · 4m”
- “{{n.b}}, idle”
- “➜ sigo git:(feat/sigo-13) gst nothing to commit, working tree clean ➜ sigo git:(feat/sigo-13) █”
- “{{n.c}}, running, operated from MacBook”
- “VITE v7.1.3 ready in 412 ms ➜ Local: http://127.0.0.1:5173/ 10:42:30 hmr update /src/terminal-reply”
- “Thumbnails update live. Swipe left or right on the title of the terminal page to switch panes too.”
- “Other tabs in the same Space”
- “New terminal in this tab”

### Script (default data and state-switched copy)

- “Desktop blank-screen triage”
- “desktop-fix · needs you · 2 panes”
- “1fr 1fr”
- “Review MR 769”
- “sigo-13 · in progress · 1 pane”
- “Release checklist”
- “Web preview for design review”
- “dev:web”
