<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · RequestCard request card (RequestCard)

- Source: [RequestCard.dc.html](../RequestCard.dc.html)
- Source hash: `sha256:fe431258d47aea5d`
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
| `settled` | boolean | true / false | false |
| `waited` | data | — | — |
| `question` | data | — | — |
| `more` | data | — | — |
| `options` | data | — | — |
| `onTerminal` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, requestMode=options / terminal, settled=false | desktop | implemented | 0 |
| platform=ios, requestMode=options / terminal, settled=false | ios | implemented | 0 |
| platform=desk, requestMode=options, settled=true | desktop | implemented | 0 |
| platform=ios, settled=true, requestMode=options | ios | not-started | 0 |

State screenshots (run `pnpm design:render RequestCard` into `docs/design/export/RequestCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, requestMode=options, settled=false | dark | `RequestCard/platform-desk__requestMode-options__settled-false.dark.png` |
| platform=desk, requestMode=options, settled=false | light | `RequestCard/platform-desk__requestMode-options__settled-false.light.png` |
| platform=desk, requestMode=terminal, settled=false | dark | `RequestCard/platform-desk__requestMode-terminal__settled-false.dark.png` |
| platform=desk, requestMode=terminal, settled=false | light | `RequestCard/platform-desk__requestMode-terminal__settled-false.light.png` |
| platform=ios, requestMode=options, settled=false | dark | `RequestCard/platform-ios__requestMode-options__settled-false.dark.png` |
| platform=ios, requestMode=options, settled=false | light | `RequestCard/platform-ios__requestMode-options__settled-false.light.png` |
| platform=ios, requestMode=terminal, settled=false | dark | `RequestCard/platform-ios__requestMode-terminal__settled-false.dark.png` |
| platform=ios, requestMode=terminal, settled=false | light | `RequestCard/platform-ios__requestMode-terminal__settled-false.light.png` |
| platform=desk, requestMode=options, settled=true | dark | `RequestCard/platform-desk__requestMode-options__settled-true.dark.png` |
| platform=desk, requestMode=options, settled=true | light | `RequestCard/platform-desk__requestMode-options__settled-true.light.png` |
| platform=ios, requestMode=options, settled=true | dark | `RequestCard/platform-ios__requestMode-options__settled-true.dark.png` |
| platform=ios, requestMode=options, settled=true | light | `RequestCard/platform-ios__requestMode-options__settled-true.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--elevation-rest`, `--fg`, `--fg-muted`, `--fg-subtle`, `--fill-faint`, `--fill-key`, `--fill-regular`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-card`, `--status-attention`, `--status-attention-dim`, `--status-attention-ring`, `--status-done`, `--surface-float`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{label}}”
  - if `{{settled}}`
    - div role=“status”
      - svg
      - “Answered on iPhone · just now”
    - p “{{question}}”
    - p
      - “{{answer.key}}”
      - “{{answer.text}}”
  - if `{{open}}`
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

- “Answered on iPhone · just now”
- “⌘J”
- “Options”
- “The options are in the terminal; check them there, then come back”
- “Handle in terminal”

### Script (default data and state-switched copy)

- “Mark as unverified, advance to done”
- “Wait for me to finish testing on Android”
- “Other reply…”
- “Pick”
- “Answered”
- “Waiting for reply”
- “Waiting for reply · 4 min”
- “Mark them as "unverified items" and advance to done?”
