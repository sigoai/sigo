<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Terminal peek (TerminalPeek)

- Source: [TerminalPeek.dc.html](../TerminalPeek.dc.html)
- Source hash: `sha256:3623565bf8fd5f04`
- Page title: Desktop · Terminal preview
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `peek` | enum | observing / fitted / control / exited / loading / failed | "observing" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| peek=fitted | desktop | partial | 1 |
| peek=observing | desktop | partial | 1 |
| peek=control | desktop | partial | 1 |
| peek=exited | desktop | partial | 0 |
| peek=loading | desktop | partial | 0 |
| peek=failed | desktop | not-started | 0 |
| peek=observing / control / exited / loading / failed | web | partial | 4 |
| peek=fitted | web | not-started | 0 |

State screenshots (run `pnpm design:render TerminalPeek` into `docs/design/export/TerminalPeek/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| peek=fitted | dark | `TerminalPeek/peek-fitted.dark.png` |
| peek=fitted | light | `TerminalPeek/peek-fitted.light.png` |
| peek=observing | dark | `TerminalPeek/peek-observing.dark.png` |
| peek=observing | light | `TerminalPeek/peek-observing.light.png` |
| peek=control | dark | `TerminalPeek/peek-control.dark.png` |
| peek=control | light | `TerminalPeek/peek-control.light.png` |
| peek=exited | dark | `TerminalPeek/peek-exited.dark.png` |
| peek=exited | light | `TerminalPeek/peek-exited.light.png` |
| peek=loading | dark | `TerminalPeek/peek-loading.dark.png` |
| peek=loading | light | `TerminalPeek/peek-loading.light.png` |
| peek=failed | dark | `TerminalPeek/peek-failed.dark.png` |
| peek=failed | light | `TerminalPeek/peek-failed.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=claude, inbox={{inbox}})
- **MarkIcon** (theme={{theme}}, platform=desk, who=codex, size=16)

## Token

`--accent`, `--danger`, `--elevation-overlay`, `--elevation-rest`, `--fg`, `--fg-disabled`, `--fg-muted`, `--fg-on-danger`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--font-mono`, `--font-sans`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-row`, `--status-active`, `--status-done`, `--surface-float`, `--surface-ground`, `--surface-pane`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“{{title}}” aria-modal=“false”
  - header
    - component **MarkIcon**
    - h2 “{{title}}”
    - a title=“Open Review MR 769” “for Review MR 769”
    - span role=“status” “{{status}}”
    - button type=“button”
      - “Open as pane”
      - “⌘⏎”
    - button aria-label=“Close” type=“button” title=“Close”
      - svg
  - if `{{lines}}`
    - div role=“region” aria-label=“Terminal output”
      - each `{{lines}}` as `l`
        - each `{{l}}` as `s` “{{s.text}}”
  - if `{{bars}}`
    - div role=“status” aria-label=“Loading”
      - each `{{bars}}` as `b`
  - if `{{size}}`
    - button type=“button” title=“Changes only how it looks here” “{{size}}”
  - if `{{message}}`
    - div role=“status”
      - “{{message.title}}”
      - “{{message.text}}”
      - button type=“button” “Try again”

## Copy

### Template

- “Open Review MR 769”
- “for Review MR 769”
- “Open as pane”
- “⌘⏎”
- “Close”
- “Terminal output”
- “Loading”
- “Changes only how it looks here”
- “Try again”

### Script (default data and state-switched copy)

- “Compare API docs”
- “Run e2e regression”
- “OpenAI Codex”
- “~/Code/edgex-web”
- “Run the e2e regression for MR 769 and tell me what fails.”
- “Ran pnpm exec playwright test --shard 1/2”
- “└ 142 passed, 0 failed (3m 12s)”
- “Started e2e shard 2”
- “Waiting for shard 2: 61 of 138 specs”
- “└ checkout.spec.ts ✓ applies coupon ✓ shows totals”
- “└ orders.spec.ts ✓ lists open orders”
- “Compared the screenshots with main: no difference”
- “Compare the order API docs with the code of MR 769.”
- “Read docs/api/orders.md and src/api/orders.ts”
- “Two fields differ”
- “└ closeTime is documented in seconds and sent in milliseconds”
- “└ fee is optional in the code and required in the docs”
- “Told Review MR 769”
- “Worked for 5m 14s”
- “also run the flaky positions spec again”
- “Working (4m 07s)”
- “Observing. Type to take over.”
- “Finished 3 minutes ago”
- “Fit to window”
- “Actual size”
- “This terminal does not answer”
- “Run e2e regression may still be running.”
