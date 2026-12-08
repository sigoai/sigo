<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · RequestCard request card (RequestCard)

- Source: [RequestCard.dc.html](../RequestCard.dc.html)
- Source hash: `sha256:39ae85cc3b5c64ad`
- Page title: Component · Request card
- Group: Shared components
- Preview size: 560 × 300
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `platform` | enum | desk / ios | "desk" |
| `theme` | enum | dark / light | "dark" |
| `requestMode` | enum | options / terminal | "options" |
| `waited` | data | — | — |
| `question` | data | — | — |
| `more` | data | — | — |
| `options` | data | — | — |
| `onTerminal` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Deviations |
| --- | --- | --- | --- |
| platform=desk, requestMode=options / terminal | desktop | implemented | 1 |
| platform=ios, requestMode=options / terminal | ios | implemented | 1 |

State screenshots (run `pnpm design:render RequestCard` into `docs/design/export/RequestCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, requestMode=options | dark | `RequestCard/platform-desk__requestMode-options.dark.png` |
| platform=desk, requestMode=options | light | `RequestCard/platform-desk__requestMode-options.light.png` |
| platform=desk, requestMode=terminal | dark | `RequestCard/platform-desk__requestMode-terminal.dark.png` |
| platform=desk, requestMode=terminal | light | `RequestCard/platform-desk__requestMode-terminal.light.png` |
| platform=ios, requestMode=options | dark | `RequestCard/platform-ios__requestMode-options.dark.png` |
| platform=ios, requestMode=options | light | `RequestCard/platform-ios__requestMode-options.light.png` |
| platform=ios, requestMode=terminal | dark | `RequestCard/platform-ios__requestMode-terminal.dark.png` |
| platform=ios, requestMode=terminal | light | `RequestCard/platform-ios__requestMode-terminal.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-key`, `--fill-regular`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--status-attention`, `--status-attention-dim`, `--status-attention-ring`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“Waiting for reply”
  - svg
  - “{{waited}}”
  - if `{{isDesk}}`
    - “{{more}}”
    - kbd “⌘J”
  - if `{{isIos}}`
    - a → IOSInbox “{{more}}”
  - p “{{question}}”
  - if `{{isOptions}}`
    - div role=“group” aria-label=“Options”
      - each `{{options}}` as `o`
        - button aria-label=“{{o.label}}” type=“button”
          - “{{o.key}}”
          - “{{o.text}}”
  - if `{{isTerminal}}`
    - p “The options are in the terminal; check them there, then come back”
  - if `{{isDesk}}`
    - button type=“button” “Handle in terminal”
  - if `{{isIos}}`
    - a → IOSTerminal “Handle in terminal”

## Copy

### Template

- “Waiting for reply”
- “⌘J”
- “Options”
- “The options are in the terminal; check them there, then come back”
- “Handle in terminal”

### Script (default data and state-switched copy)

- “Mark as unverified, advance to done”
- “Wait for me to finish testing on Android”
- “Other reply…”
- “Pick”
- “Waiting for reply · 4 min”
- “Mark them as "unverified items" and advance to done?”
