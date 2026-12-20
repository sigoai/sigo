<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Desktop · Workbench · Terminal peek (TerminalPeek)

- Source: [TerminalPeek.dc.html](../TerminalPeek.dc.html)
- Source hash: `sha256:375befb975b9c194`
- Page title: Sigo Workbench · Terminal peek
- Group: Desktop / Web
- Preview size: 1440 × 900
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `peek` | enum | observing / fitted / control / exited / loading / nested / menu | "observing" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| peek=fitted | desktop | implemented | 0 |
| peek=fitted | web | implemented | 0 |
| peek=observing | desktop | implemented | 0 |
| peek=control | desktop | implemented | 0 |
| peek=exited | desktop | implemented | 0 |
| peek=loading | desktop | implemented | 0 |
| peek=nested | desktop | implemented | 0 |
| peek=observing | web | implemented | 0 |
| peek=control | web | implemented | 0 |
| peek=exited | web | implemented | 0 |
| peek=loading | web | implemented | 0 |
| peek=nested | web | implemented | 0 |
| peek=menu | desktop | implemented | 0 |
| peek=menu | web | implemented | 0 |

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
| peek=nested | dark | `TerminalPeek/peek-nested.dark.png` |
| peek=nested | light | `TerminalPeek/peek-nested.light.png` |
| peek=menu | dark | `TerminalPeek/peek-menu.dark.png` |
| peek=menu | light | `TerminalPeek/peek-menu.light.png` |

## Shared components

- **DeskShell** (theme={{theme}}, focus=claude, bots=signedOut, inbox={{inbox}})

## Token

`--accent`, `--elevation-overlay`, `--fg`, `--fg-muted`, `--fg-on-popover`, `--fg-subtle`, `--fill-regular`, `--fill-selected`, `--fill-strong`, `--font-mono`, `--font-sans`, `--line-hair`, `--line-overlay`, `--radius-capsule`, `--radius-card`, `--radius-inner`, `--status-active`, `--status-attention`, `--status-done`, `--surface-card`, `--surface-float`, `--surface-modal`, `--surface-popover`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- component **DeskShell**
- section role=“dialog” aria-label=“{{t.title}} peek” aria-modal=“false”
  - header
    - img
    - h2 “{{t.title}}”
    - span role=“status” “{{t.status}}”
    - a title=“Open the parent agent”
      - “from”
      - “{{t.parent}}”
    - if `{{hasViewer}}` “{{viewer}}”
    - button type=“button” title=“Open as pane ⌘↵”
      - “Open as pane”
      - kbd “⌘↵”
    - button aria-label=“More actions” aria-expanded=“{{menuExpanded}}” type=“button” title=“Copy terminal ID”
      - svg
    - button aria-label=“Close peek” type=“button” title=“{{closeTitle}}”
      - svg
  - if `{{hasMenu}}`
    - div role=“menu” aria-label=“More actions”
      - button role=“menuitem” type=“button”
        - “Copy terminal ID”
        - “t2k”
        - kbd “⌘.”
  - if `{{hasStrip}}`
    - p role=“status”
      - “{{strip.text}}”
      - “{{strip.right}}”
  - if `{{hasScreen}}`
    - div role=“region” aria-label=“Terminal output”
      - each `{{lines}}` as `l`
        - each `{{l}}` as `seg` “{{seg.text}}”
    - if `{{canFit}}`
      - button type=“button” “Fit view”
      - if `{{fitted}}`
        - button type=“button” “Actual size”
  - if `{{isLoading}}`
    - div role=“status” aria-label=“Connecting to the terminal”
      - each `{{bars}}` as `b`
  - footer
    - each `{{hints}}` as `h`
      - kbd “{{h.key}}”
      - “{{h.label}}”
    - “{{t.info}}”

## Copy

### Template

- “{{t.title}} peek”
- “Open the parent agent”
- “from”
- “Open as pane ⌘↵”
- “Open as pane”
- “⌘↵”
- “More actions”
- “Copy terminal ID”
- “Close peek”
- “t2k”
- “⌘.”
- “Terminal output”
- “Fit view”
- “Actual size”
- “Connecting to the terminal”

### Script (default data and state-switched copy)

- “data:image/svg+xml;base64,PHN2ZyBoZWlnaHQ9IjFlbSIgc3R5bGU9ImZsZXg6bm9uZTtsaW5lLWhlaWdodDoxIiB2aWV3Qm94PSIyIDIgMjAgMjAiIHdpZHRoPSIxZW0iIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyI+PHRpdGxlPkNvZGV4PC90aXRsZT48cGF0aCBkPSJNOS4wNjQgMy4zNDRhNC41NzggNC41NzggMCAwMTIuMjg1LS4zMTJjMSAuMTE1IDEuODkxLjU0IDIuNjczIDEuMjc1LjAxLjAxLjAyNC4wMTcuMDM3LjAyMWEuMDkuMDkgMCAwMC4wNDMgMCA0LjU1IDQuNTUgMCAwMTMuMDQ2LjI3NWwuMDQ3LjAyMi4xMTYuMDU3YTQuNTgxIDQuNTgxIDAgMDEyLjE4OCAyLjM5OWMuMjA5LjUxLjMxMyAxLjA0MS4zMTUgMS41OTVhNC4yNCA0LjI0IDAgMDEtLjEzNCAxLjIyMy4xMjMuMTIzIDAgMDAuMDMuMTE1Yy41OTQuNjA3Ljk4OCAxLjMzIDEuMTgzIDIuMTcuMjg5IDEuNDI1LS4wMDcgMi43MS0uODg3IDMuODU0bC0uMTM2LjE2NmE0LjU0OCA0LjU0OCAwIDAxLTIuMjAxIDEuMzg4LjEyMy4xMjMgMCAwMC0uMDgxLjA3NmMtLjE5MS41NTEtLjM4MyAxLjAyMy0uNzQgMS40OTQtLjkgMS4xODctMi4yMjIgMS44NDYtMy43MTEgMS44MzgtMS4xODctLjAwNi0yLjIzOS0uNDQtMy4xNTctMS4zMDJhLjEwNy4xMDcgMCAwMC0uMTA1LS4wMjRjLS4zODguMTI1LS43OC4xNDMtMS4yMDQuMTM4YTQuNDQxIDQuNDQxIDAgMDEtMS45NDUtLjQ2NiA0LjU0NCA0LjU0NCAwIDAxLTEuNjEtMS4zMzVjLS4xNTItLjIwMi0uMzAzLS4zOTItLjQxNC0uNjE3YTUuODEgNS44MSAwIDAxLS4zNy0uOTYxIDQuNTgyIDQuNTgyIDAgMDEtLjAxNC0yLjI5OC4xMjQuMTI0IDAgMDAuMDA2LS4wNTYuMDg1LjA4NSAwIDAwLS4wMjctLjA0OCA0LjQ2NyA0LjQ2NyAwIDAxLTEuMDM0LTEuNjUxIDMuODk2IDMuODk2IDAgMDEtLjI1MS0xLjE5MiA1LjE4OSA1LjE4OSAwIDAxLjE0MS0xLjZjLjMzNy0xLjExMi45ODItMS45ODUgMS45MzMtMi42MTguMjEyLS4xNDEuNDEzLS4yNTEuNjAxLS4zMy4yMTUtLjA4OS40My0uMTY0LjY0Ni0uMjI3YS4wOTguMDk4IDAgMDAuMDY1LS4wNjYgNC41MSA0LjUxIDAgMDEuODI5LTEuNjE1IDQuNTM1IDQuNTM1IDAgMDExLjgzNy0xLjM4OHptMy40ODIgMTAuNTY1YS42MzcuNjM3IDAgMDAwIDEuMjcyaDMuNjM2YS42MzcuNjM3IDAgMTAwLTEuMjcyaC0zLjYzNnpNOC40NjIgOS4yM2EuNjM3LjYzNyAwIDAwLTEuMTA2LjYzMWwxLjI3MiAyLjIyNC0xLjI2NiAyLjEzNmEuNjM2LjYzNiAwIDEwMS4wOTUuNjQ5bDEuNDU0LTIuNDU1YS42MzYuNjM2IDAgMDAuMDA1LS42NEw4LjQ2MiA5LjIzeiIgZmlsbD0idXJsKCNsb2JlLWljb25zLWNvZGV4LV9SXzBfKSI+PC9wYXRoPjxkZWZzPjxsaW5lYXJHcmFkaWVudCBncmFkaWVudFVuaXRzPSJ1c2VyU3BhY2VPblVzZSIgaWQ9ImxvYmUtaWNvbnMtY29kZXgtX1JfMF8iIHgxPSIxMiIgeDI9IjEyIiB5MT0iMyIgeTI9IjIxIj48c3RvcCBzdG9wLWNvbG9yPSIjQjFBN0ZGIj48L3N0b3A+PHN0b3Agb2Zmc2V0PSIuNSIgc3RvcC1jb2xvcj0iIzdBOURGRiI+PC9zdG9wPjxzdG9wIG9mZnNldD0iMSIgc3RvcC1jb2xvcj0iIzM5NDFGRiI+PC9zdG9wPjwvbGluZWFyR3JhZGllbnQ+PC9kZWZzPjwvc3ZnPg==”
- “Done”
- “In progress”
- “e2e shard 2”
- “Compare API docs”
- “Run e2e regression”
- “Review MR 769”
- “OpenAI Codex”
- “(v0.174.0)”
- “~/repos/edgex-web/.worktrees/mr-769”
- “Run the e2e regression for MR 769 and report failures to the parent via hc send.”
- “Ran pnpm exec playwright test --shard 1/2”
- “└ 142 passed, 0 failed (3m 12s)”
- “Started e2e shard 2 as a helper (hc run --bg)”
- “Waiting for shard 2 · 61 of 138 specs”
- “└ checkout.spec.ts ✓ applies coupon ✓ shows totals”
- “└ orders.spec.ts ✓ lists open orders”
- “Compared screenshots against main: no visual diff”
- “Working (4m 07s · esc to interrupt)”
- “pnpm exec playwright test --shard 2/2”
- “Running 138 tests using 4 workers”
- “checkout.spec.ts:14:3 › applies coupon (2.1s)”
- “checkout.spec.ts:38:3 › shows totals (1.4s)”
- “orders.spec.ts:9:3 › lists open orders (3.0s)”
- “orders.spec.ts:51:3 › cancels an order (2.6s)”
- “positions.spec.ts:22:3 › closes a position (1.9s)”
- “positions.spec.ts:64:3 › shows liquidation price”
- “Compare the order API docs with the implementation in MR 769.”
- “Read docs/api/orders.md and src/api/orders.ts”
- “is documented as seconds, sent as milliseconds”
- “is optional in code but required in docs”
- “Sent the summary to the parent with hc send t1xg.”
- “Worked for 5m 14s”
- “also rerun the flaky positions spec”
- “Observing · type to take control”
- “Size kept at 175×54 for MacBook Pro”
- “Finished 3 min ago · exit code 0”
- “Last screen”
- “Open as pane”
- “Click outside”
- “Close”
- “Esc”
- “Browse Inbox”
- “You took control”
- “Close Esc”
