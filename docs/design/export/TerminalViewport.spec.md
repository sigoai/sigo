<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · Terminal viewport (TerminalViewport)

- Source: [TerminalViewport.dc.html](../TerminalViewport.dc.html)
- Source hash: `sha256:f807fa94514cc780`
- Page title: Component · Terminal viewport
- Group: Shared components
- Preview size: 720 × 360
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `state` | enum | latest / history / earliest / trimmed / fit / original / fullscreen | "latest" |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| state=latest / history / earliest / trimmed | web | partial | 0 |
| state=fit / original / fullscreen | web | not-started | 0 |
| state=latest / history / earliest / trimmed / fit / original / fullscreen | desktop | partial | 1 |

State screenshots (run `pnpm design:render TerminalViewport` into `docs/design/export/TerminalViewport/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| state=latest | dark | `TerminalViewport/state-latest.dark.png` |
| state=latest | light | `TerminalViewport/state-latest.light.png` |
| state=history | dark | `TerminalViewport/state-history.dark.png` |
| state=history | light | `TerminalViewport/state-history.light.png` |
| state=earliest | dark | `TerminalViewport/state-earliest.dark.png` |
| state=earliest | light | `TerminalViewport/state-earliest.light.png` |
| state=trimmed | dark | `TerminalViewport/state-trimmed.dark.png` |
| state=trimmed | light | `TerminalViewport/state-trimmed.light.png` |
| state=fit | dark | `TerminalViewport/state-fit.dark.png` |
| state=fit | light | `TerminalViewport/state-fit.light.png` |
| state=original | dark | `TerminalViewport/state-original.dark.png` |
| state=original | light | `TerminalViewport/state-original.light.png` |
| state=fullscreen | dark | `TerminalViewport/state-fullscreen.dark.png` |
| state=fullscreen | light | `TerminalViewport/state-fullscreen.light.png` |

## Shared components

Does not reference shared components.

## Token

`--elevation-rest`, `--fg`, `--fg-terminal`, `--fill-scrollbar`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--surface-float`, `--surface-terminal`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Terminal viewport”
  - div role=“region” aria-label=“Terminal screen”
    - pre “{{screen}}”
  - if `{{boundary}}`
    - div role=“status” “{{boundary}}”
  - if `{{action}}`
    - button type=“button” “{{action}}”

## Copy

### Template

- “Terminal viewport”
- “Terminal screen”

### Script (default data and state-switched copy)

- “➜ sigo git:(feat/sigo-13) pnpm check”
- “lint passed 2.1 s”
- “types passed 6.8 s”
- “boundaries passed 0.4 s”
- “tests/chords.test.ts 11 passed”
- “tests/bindings.test.ts 24 passed”
- “tests/platform.test.ts 8 passed”
- “tests/conflicts.test.ts 6 passed”
- “➜ sigo git:(feat/sigo-13)”
- “➜ sigo git:(feat/sigo-13) git log --oneline”
- “Merge SIGO-22”
- “feat(ui): mobile overlays”
- “Merge SIGO-19 mobile forms”
- “fix(web): keep the order of Spaces”
- “feat(web): product and legal pages”
- “fix(chat): show the last answer once”
- “feat(files): changes since the last commit”
- “test(keymap): two keys for one action”
- “fix(sidebar): scroll to the open agent”
- “Sidebar.tsx 5,9 All”
- “Earliest available output”
- “Earlier output exceeded retention limit”
- “Back to latest”
- “Actual size”
- “Fit to window”
