<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Summary cards (MainOverview)

- Source: [MainOverview.dc.html](../MainOverview.dc.html)
- Source hash: `sha256:cb05a69511505dd0`
- Page title: Sigo Workbench · Summary cards
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `mode` | enum | auto / overview | "auto" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| mode=auto / overview | desktop | not-started | 0 |
| mode=auto / overview | web | not-started | 0 |

State screenshots (run `pnpm design:render MainOverview` into `docs/design/export/MainOverview/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| mode=auto | dark | `MainOverview/mode-auto.dark.png` |
| mode=auto | light | `MainOverview/mode-auto.light.png` |
| mode=overview | dark | `MainOverview/mode-overview.dark.png` |
| mode=overview | light | `MainOverview/mode-overview.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=claude, panes={{panes}}, grid={{grid}}, viewer=)

## Token

`--elevation-lift`, `--fg`, `--fg-muted`, `--fill-regular`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--status-attention`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- if `{{isOverview}}`
  - div role=“status”
    - “Overview”
    - “9 terminals ·”
    - “2 need you”
    - kbd “⌘−”
    - “or”
    - kbd “esc”
    - “Back to workbench”

## Copy

### Template

- “Overview”
- “9 terminals ·”
- “2 need you”
- “⌘−”
- “or”
- “esc”
- “Back to workbench”

### Script (default data and state-switched copy)

- “Computer lag investigation”
- “Reading powermetrics needs sudo permission, continue?”
- “Needs you · 12 min”
- “Review MR 769”
- “Checking expiry logic in src/auth/session.ts, found 2 suspicious spots.”
- “In progress · 6 min”
- “Metrics API”
- “go test ./metrics/... passed, adding pagination params to /v1/metrics.”
- “In progress · 23 min”
- “Run e2e regression”
- “In progress · 2 min”
- “pnpm dev:web”
- “hmr update /src/ui/sidebar.tsx”
- “Idle · 1 hr”
- “pnpm test:e2e”
- “Exited · code 1”
- “SIGO-13 wrap-up”
- “Record them as "unverified" and move to done?”
- “Needs you · 4 min”
- “claude · sigo-13 · feat/sigo-13”
- “Waiting for reply · 4 min”
- “Compare API docs”
- “Docs and implementation have 3 mismatched field names, listed in notes/api-diff.md.”
- “Done · 5 min”
- “Review MR 770”
- “Running pnpm typecheck; will check the diff after the result.”
- “In progress · 1 min”
- “repeat(3, minmax(0, 1fr))”
- “minmax(0, 1.3fr) repeat(2, minmax(0, 1fr))”
