<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Projects (IOSSpaces)

- Source: [IOSSpaces.dc.html](../IOSSpaces.dc.html)
- Source hash: `sha256:2c32ad552f3dd1bd`
- Page title: Sigo iOS Projects
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| — | ios | partial | 0 |

State screenshots (run `pnpm design:render IOSSpaces` into `docs/design/export/IOSSpaces/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IOSSpaces/default.dark.png` |
| default | light | `IOSSpaces/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-tile-`, `--fg-subtle`, `--fill-badge`, `--fill-map-cell`, `--fill-selected`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--tile-`

Variables defined in the board itself (should move into design-tokens): `--accent`, `--fg`, `--fg-muted`, `--fg-on-tile-1`, `--fg-on-tile-2`, `--fg-on-tile-3`, `--fg-on-tile-4`, `--fg-subtle`, `--fill-badge`, `--fill-map-cell`, `--fill-selected`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-active`, `--status-attention`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--tile-1`, `--tile-2`, `--tile-3`, `--tile-4`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- button aria-label=“Settings” type=“button”
  - svg
- h1 “Projects”
- each `{{machines}}` as `m`
  - section
    - svg
    - “{{m.name}}”
    - “{{m.via}}”
    - each `{{m.spaces}}` as `s`
      - a
        - “{{s.letter}}”
        - “{{s.name}}”
        - “{{s.branch}}”
        - if `{{s.hasSync}}` “{{s.sync}}”
      - each `{{s.worktrees}}` as `w`
        - a
          - svg
          - “{{w.name}}”
          - “{{w.branch}}”
          - span role=“img” aria-label=“{{w.tabsLabel}}”
            - each `{{w.tabs}}` as `t`
              - each `{{t.cells}}` as `c`
- nav aria-label=“Main navigation”
  - a → IOSInbox
    - svg
    - “Inbox”
    - span aria-label=“2 needs you” “2”
  - a aria-current=“page”
    - svg
    - “Projects”
  - button aria-label=“Jump to terminal” type=“button”
    - svg

## Copy

### Template

- “Settings”
- “Projects”
- “Main navigation”
- “Inbox”
- “2 needs you”
- “2”
- “Jump to terminal”

### Script (default data and state-switched copy)

- “MacBook Pro”
- “local direct”
- “H”
- “1fr 1fr”
- “E”
- “cross-network relay”
- “S”
