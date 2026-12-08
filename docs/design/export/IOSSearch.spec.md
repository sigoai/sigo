<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Jump search (IOSSearch)

- Source: [IOSSearch.dc.html](../IOSSearch.dc.html)
- Source hash: `sha256:167c71f9569d5332`
- Page title: Sigo iOS Jump search
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| — | ios | not-started | 0 |
| — | ipad | partial | 0 |

State screenshots (run `pnpm design:render IOSSearch` into `docs/design/export/IOSSearch/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IOSSearch/default.dark.png` |
| default | light | `IOSSearch/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-tile-`, `--fg-subtle`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-active`, `--status-attention`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--tile-`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-on-tile-1`, `--fg-on-tile-2`, `--fg-subtle`, `--fill-key`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--tile-1`, `--tile-2`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- each `{{sections}}` as `sec`
  - section
    - “{{sec.label}}”
    - each `{{sec.rows}}` as `r`
      - a
        - “{{r.lead}}”
        - “{{r.pre}}”
        - mark “{{r.hit}}”
        - “{{r.post}}”
        - “{{r.meta}}”
- svg
- label “Jump to terminal, Project or action”
- input type=“search”
- button aria-label=“Clear” type=“button”
  - svg
- button aria-label=“Close search” type=“button”
  - svg

## Copy

### Template

- “Jump to terminal, Project or action”
- “Clear”
- “Close search”

### Script (default data and state-switched copy)

- “Terminals”
- “H”
- “SIGO”
- “-13 wrap-up”
- “waiting for reply · sigo / sigo-13 · MacBook Pro”
- “zsh —”
- “idle · sigo / sigo-13”
- “E”
- “pnpm dev —”
- “running · edgex-web / security hardening”
- “Projects and worktrees”
- “MacBook Pro · 2 worktrees”
- “Actions”
- “New terminal in”
- “opens in sigo-13 worktree by default”
- “Next needs you”
- “computer slowdown check · 12 min”
