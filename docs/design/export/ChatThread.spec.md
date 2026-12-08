<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · ChatThread desktop chat (ChatThread)

- Source: [ChatThread.dc.html](../ChatThread.dc.html)
- Source hash: `sha256:bd8f0bf8c670d6da`
- Page title: Component · Desk chat view
- Group: Shared components
- Preview size: 640 × 620
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `theme` | enum | dark / light | "dark" |
| `requestMode` | enum | options / terminal | "options" |
| `onTerminal` | data | — | — |
| `bare` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| requestMode=options / terminal | desktop | implemented | 0 |
| requestMode=options / terminal | web | implemented | 0 |

State screenshots (run `pnpm design:render ChatThread` into `docs/design/export/ChatThread/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| requestMode=options | dark | `ChatThread/requestMode-options.dark.png` |
| requestMode=options | light | `ChatThread/requestMode-options.light.png` |
| requestMode=terminal | dark | `ChatThread/requestMode-terminal.dark.png` |
| requestMode=terminal | light | `ChatThread/requestMode-terminal.light.png` |

## Shared components

- **RequestCard** (platform=desk, theme={{theme}}, request-mode={{requestMode}}, on-terminal={{toTerminal}})

## Token

`--accent`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-primary`, `--fill-regular`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-bubble`, `--radius-capsule`, `--radius-inner`, `--radius-row`, `--status-done`, `--surface-card`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- div role=“separator” aria-label=“New conversation” “New conversation · 10:12”
- “Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance in the issue tracker.”
- p
  - “SIGO-22 merged into the integration branch”
  - code “5a993123”
  - “. Standards and Spec reviews are running in parallel.”
- each `{{tools}}` as `t`
  - button aria-expanded=“false” type=“button”
    - svg
    - if `{{t.isCmd}}`
      - svg
    - if `{{t.isFile}}`
      - svg
    - if `{{t.isThink}}`
      - svg
    - “{{t.label}}”
    - “{{t.summary}}”
    - if `{{t.ok}}`
- p “All four sub-tickets are done:”
- ul
  - each `{{tickets}}` as `k`
    - li
      - “{{k.id}}”
      - “{{k.name}}”
- p “Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not yet tested on a real device.”
- component **RequestCard**
- label
  - “Message claude”
  - textarea placeholder=“Message claude; sending takes control”
- button aria-label=“Send” type=“button”
  - svg
- “⏎ Send · ⇧⏎ New line · Input goes to the same terminal”

## Copy

### Template

- “New conversation”
- “New conversation · 10:12”
- “Wrap up SIGO-13: merge the remaining sub-tickets, run check, then tick acceptance in the issue tracker.”
- “SIGO-22 merged into the integration branch”
- “5a993123”
- “. Standards and Spec reviews are running in parallel.”
- “All four sub-tickets are done:”
- “Ready to tick SIGO-13 acceptance in the issue tracker. Android verified only up to the pairing page; observing, take control and input not yet tested on a real device.”
- “Message claude”
- “Message claude; sending takes control”
- “Send”
- “⏎ Send · ⇧⏎ New line · Input goes to the same terminal”

### Script (default data and state-switched copy)

- “pnpm check”
- “lint ✓ · types ✓ · boundaries ✓ · 412 passed”
- “Read”
- “docs/agents/acceptance.md · 128 lines”
- “Thinking · 12 s”
- “SIGO-19”
- “mobile forms”
- “SIGO-20”
- “mobile overlays”
- “SIGO-21”
- “mobile display”
- “SIGO-22”
