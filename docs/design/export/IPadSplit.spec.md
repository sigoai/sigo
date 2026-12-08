<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iPad · Split view (IPadSplit)

- Source: [IPadSplit.dc.html](../IPadSplit.dc.html)
- Source hash: `sha256:1ec8e90f35d1af8b`
- Page title: Sigo iPad split view
- Group: iPad / Android
- Preview size: 1180 × 820
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| — | ipad | partial | 11 |

State screenshots (run `pnpm design:render IPadSplit` into `docs/design/export/IPadSplit/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| default | dark | `IPadSplit/default.dark.png` |
| default | light | `IPadSplit/default.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--accent-dim`, `--fg`, `--fg-muted`, `--fg-on-tile-`, `--fg-subtle`, `--fg-terminal`, `--fg-terminal-dim`, `--fill-key`, `--line-glass`, `--line-hair`, `--status-active`, `--status-attention`, `--status-attention-ring`, `--status-done`, `--surface-canvas`, `--surface-card`, `--surface-glass`, `--surface-sidebar`, `--surface-terminal`, `--tile-`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- aside
  - h2 “Projects”
  - button aria-label=“Jump to terminal or Project” type=“button”
    - svg
  - each `{{spaces}}` as `s`
    - a
      - “{{s.letter}}”
      - “{{s.name}}”
      - “{{s.meta}}”
  - h2 “Inbox”
  - each `{{groups}}` as `g`
    - button aria-expanded=“{{g.expanded}}” type=“button”
      - “{{g.label}}”
      - svg
    - each `{{g.items}}` as `a`
      - article aria-label=“{{a.label}}” aria-current=“{{a.current}}”
        - a
          - “{{a.letter}}”
          - “{{a.title}}”
          - “{{a.meta}}”
          - “{{a.elapsed}}”
          - if `{{a.isNeeds}}` “?”
          - “{{a.text}}”
- main
  - header
    - “SIGO-13 wrap-up”
    - “sigo · sigo-13 · MacBook Pro”
    - div role=“tablist” aria-label=“Panes”
      - button role=“tab” aria-selected=“true” type=“button” “claude”
      - button role=“tab” aria-selected=“false” type=“button” “zsh”
      - button role=“tab” aria-selected=“false” type=“button” “dev:web”
    - “MacBook Pro typed recently”
  - pre
    - “SIGO-22 merged into the integration branch”
    - “5a993123”
    - “, Standards and Spec reviews running in parallel.”
    - “●”
    - “pnpm check”
    - “lint ✓ types ✓ boundaries ✓ tests 412 passed · 0 failed”
    - “●”
    - “Sub-ticket status”
    - “SIGO-19 mobile forms done merged 9ff0c9f7 SIGO-20 mobile overlays done merged bdadb3f1 SIGO-21 mobile display done merged abca62a0 SIGO-22 completeness done merged 5d1375e7”
    - “Ready to tick SIGO-13 acceptance in the issue tracker. Android only verified up to the pairing page; observing / take control / input not tested on a real device.”
    - “?”
    - “Record them as "unverified" and move to done?”
    - “❯ 1 Record as unverified, move to done”
    - “2 Wait until I finish testing on Android 3 Other reply…”
  - div role=“toolbar” aria-label=“Terminal keys”
    - each `{{keys}}` as `k`
      - button type=“button” “{{k}}”
  - button aria-label=“Type in terminal” type=“button”
    - svg
  - a aria-label=“Compose” → IOSCompose
    - svg

## Copy

### Template

- “Projects”
- “Jump to terminal or Project”
- “Inbox”
- “?”
- “SIGO-13 wrap-up”
- “sigo · sigo-13 · MacBook Pro”
- “Panes”
- “claude”
- “zsh”
- “dev:web”
- “MacBook Pro typed recently”
- “SIGO-22 merged into the integration branch”
- “5a993123”
- “, Standards and Spec reviews running in parallel.”
- “●”
- “pnpm check”
- “lint ✓ types ✓ boundaries ✓ tests 412 passed · 0 failed”
- “Sub-ticket status”
- “SIGO-19 mobile forms done merged 9ff0c9f7 SIGO-20 mobile overlays done merged bdadb3f1 SIGO-21 mobile display done merged abca62a0 SIGO-22 completeness done merged 5d1375e7”
- “Ready to tick SIGO-13 acceptance in the issue tracker. Android only verified up to the pairing page; observing / take control / input not tested on a real device.”
- “Record them as "unverified" and move to done?”
- “❯ 1 Record as unverified, move to done”
- “2 Wait until I finish testing on Android 3 Other reply…”
- “Terminal keys”
- “Type in terminal”
- “Compose”

### Script (default data and state-switched copy)

- “Needs you”
- “Done”
- “Idle”
- “In progress”
- “Needs you 2”
- “H”
- “SIGO-13 wrap-up”
- “claude · sigo-13 · MacBook Pro”
- “Record Android observing, take control and input as "unverified" and move to done?”
- “Computer lag investigation”
- “claude · sigo · MacBook Pro”
- “Reading powermetrics needs sudo, continue?”
- “Done 1”
- “S”
- “Audit terminal shortcuts”
- “sigo · MacBook Pro”
- “Common shortcuts compiled.”
- “In progress 3”
- “E”
- “Review MR 769”
- “codex · edgex-web · MacBook Pro”
- “Checking expiry logic in src/auth/session.ts, found 2 suspicious spots.”
- “Idle 1”
- “Check GitHub Runner”
- “acme · MacBook Pro”
- “Waiting for the next task.”
- “MacBook Pro · sigo-13, desktop-fix”
- “MacBook Pro · 2 worktrees · ↓4”
- “vps-tokyo · metrics”
