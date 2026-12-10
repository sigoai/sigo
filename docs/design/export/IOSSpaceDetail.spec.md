<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# iOS · Project detail (IOSSpaceDetail)

- Source: [IOSSpaceDetail.dc.html](../IOSSpaceDetail.dc.html)
- Source hash: `sha256:6117cd8acb599d55`
- Page title: Sigo iOS Project detail
- Group: iOS
- Preview size: 390 × 844
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `tab` | enum | split / single | "split" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| tab=split / single | ios | not-started | 0 |

State screenshots (run `pnpm design:render IOSSpaceDetail` into `docs/design/export/IOSSpaceDetail/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| tab=split | dark | `IOSSpaceDetail/tab-split.dark.png` |
| tab=split | light | `IOSSpaceDetail/tab-split.light.png` |
| tab=single | dark | `IOSSpaceDetail/tab-single.dark.png` |
| tab=single | light | `IOSSpaceDetail/tab-single.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-floating`, `--fg`, `--fg-on-danger`, `--fg-subtle`, `--fg-terminal`, `--fill-badge`, `--fill-key`, `--fill-selected`, `--line`, `--line-glass`, `--line-glass-highlight`, `--line-hair`, `--status-active`, `--status-attention`, `--status-attention-ring`, `--status-done`, `--surface-card`, `--surface-glass`, `--surface-grouped`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- a aria-label=“Back to Projects” → IOSSpaces
  - svg
- h1 “sigo-13”
- “feat/sigo-13-component-library · MacBook Pro”
- button aria-label=“More” type=“button”
  - svg
- div role=“tablist” aria-label=“Tabs in sigo-13”
  - each `{{tabs}}` as `t`
    - button role=“tab” aria-selected=“{{t.selected}}” type=“button”
      - “{{t.name}}”
      - “{{t.count}}”
- div role=“group” aria-label=“{{mapLabel}}”
  - each `{{panes}}` as `p`
    - a aria-label=“{{p.label}}” → IOSTerminal
      - “{{p.name}}”
      - “{{p.body}}”
      - if `{{p.hasFoot}}` “{{p.foot}}”
- button type=“button”
  - svg
  - “Terminal”
- p “Adds a pane to this tab on every device. Thumbnails update while this page is open.”
- nav aria-label=“Main navigation”
  - a → IOSInbox
    - svg
    - “Inbox”
    - span aria-label=“2 items need you” “2”
  - a aria-current=“page” → IOSSpaces
    - svg
    - “Projects”
  - button aria-label=“Go to terminal” type=“button”
    - svg

## Copy

### Template

- “Back to Projects”
- “sigo-13”
- “feat/sigo-13-component-library · MacBook Pro”
- “More”
- “Tabs in sigo-13”
- “Terminal”
- “Adds a pane to this tab on every device. Thumbnails update while this page is open.”
- “Main navigation”
- “Inbox”
- “2 items need you”
- “2”
- “Projects”
- “Go to terminal”

### Script (default data and state-switched copy)

- “SIGO-13 wrap-up”
- “Review MR 769”
- “claude, waiting for reply”
- “Waiting for reply · 4m”
- “● pnpm check lint ✓ types ✓ boundaries ✓ tests 412 passed · 0 failed ● Sub-ticket status SIGO-19 mobile forms done SIGO-20 mobile overlays done SIGO-21 mobile display done SIGO-22 completeness done Ready to tick SIGO-13 acceptance. ? Mark them as “unverified” and move to done? ❯ 1 Mark as unverified 2 Wait for Android testing”
- “zsh, idle”
- “➜ sigo git:(feat/sigo-13) gst nothing to commit, working tree clean ➜ sigo git:(feat/sigo-13) █”
- “dev:web”
- “dev:web, in progress”
- “VITE v7.1.3 ready in 412 ms ➜ Local: http://127.0.0.1:5173/ 10:42:30 hmr update /src/terminal-reply”
- “codex, in progress”
- “In progress · 6m”
- “• Reading src/auth/session.ts • Reading src/auth/refresh.ts Reviewing expiry checks: 1. refreshAt compares with < not <= 2. clock skew not applied on resume • Running pnpm test auth ✓ 38 passed”
- “Review MR 769, 1 pane”
- “SIGO-13 wrap-up, 3 panes”
