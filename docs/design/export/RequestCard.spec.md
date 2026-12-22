<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · RequestCard request card (RequestCard)

- Source: [RequestCard.dc.html](../RequestCard.dc.html)
- Source hash: `sha256:eb1ee45e5b1560f8`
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
| `requestMode` | enum | options / question / terminal / approval / approval-expired / approval-unavailable | "options" |
| `settled` | boolean | true / false | false |
| `waited` | data | — | — |
| `question` | data | — | — |
| `more` | data | — | — |
| `options` | data | — | — |
| `onTerminal` | data | — | — |

Manifest records (`docs/design/manifest.json`):

| State | Platform | Implementation | Exceptions |
| --- | --- | --- | --- |
| platform=desk, requestMode=options / question / terminal, settled=false | desktop | partial | 0 |
| platform=ios, requestMode=options / terminal, settled=false | ios | implemented | 0 |
| platform=desk, requestMode=options, settled=true | desktop | partial | 0 |
| platform=ios, settled=true, requestMode=options | ios | not-started | 0 |
| platform=desk, requestMode=question, settled=false | desktop | partial | 0 |
| platform=desk, requestMode=approval / approval-expired / approval-unavailable, settled=false | desktop | partial | 1 |
| platform=desk, requestMode=approval, settled=true | desktop | partial | 1 |
| platform=ios, requestMode=approval / approval-expired / approval-unavailable, settled=false | ios | partial | 1 |
| platform=ios, requestMode=approval, settled=true | ios | partial | 1 |
| platform=ios, requestMode=approval / approval-expired / approval-unavailable, settled=false | android | partial | 0 |
| platform=ios, requestMode=approval, settled=true | android | partial | 0 |

State screenshots (run `pnpm design:render RequestCard` into `docs/design/export/RequestCard/`, 2×, not committed):

| State | Theme | File |
| --- | --- | --- |
| platform=desk, requestMode=options, settled=false | dark | `RequestCard/platform-desk__requestMode-options__settled-false.dark.png` |
| platform=desk, requestMode=options, settled=false | light | `RequestCard/platform-desk__requestMode-options__settled-false.light.png` |
| platform=desk, requestMode=question, settled=false | dark | `RequestCard/platform-desk__requestMode-question__settled-false.dark.png` |
| platform=desk, requestMode=question, settled=false | light | `RequestCard/platform-desk__requestMode-question__settled-false.light.png` |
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
| platform=desk, requestMode=approval, settled=false | dark | `RequestCard/platform-desk__requestMode-approval__settled-false.dark.png` |
| platform=desk, requestMode=approval, settled=false | light | `RequestCard/platform-desk__requestMode-approval__settled-false.light.png` |
| platform=desk, requestMode=approval-expired, settled=false | dark | `RequestCard/platform-desk__requestMode-approval-expired__settled-false.dark.png` |
| platform=desk, requestMode=approval-expired, settled=false | light | `RequestCard/platform-desk__requestMode-approval-expired__settled-false.light.png` |
| platform=desk, requestMode=approval-unavailable, settled=false | dark | `RequestCard/platform-desk__requestMode-approval-unavailable__settled-false.dark.png` |
| platform=desk, requestMode=approval-unavailable, settled=false | light | `RequestCard/platform-desk__requestMode-approval-unavailable__settled-false.light.png` |
| platform=desk, requestMode=approval, settled=true | dark | `RequestCard/platform-desk__requestMode-approval__settled-true.dark.png` |
| platform=desk, requestMode=approval, settled=true | light | `RequestCard/platform-desk__requestMode-approval__settled-true.light.png` |
| platform=ios, requestMode=approval, settled=false | dark | `RequestCard/platform-ios__requestMode-approval__settled-false.dark.png` |
| platform=ios, requestMode=approval, settled=false | light | `RequestCard/platform-ios__requestMode-approval__settled-false.light.png` |
| platform=ios, requestMode=approval-expired, settled=false | dark | `RequestCard/platform-ios__requestMode-approval-expired__settled-false.dark.png` |
| platform=ios, requestMode=approval-expired, settled=false | light | `RequestCard/platform-ios__requestMode-approval-expired__settled-false.light.png` |
| platform=ios, requestMode=approval-unavailable, settled=false | dark | `RequestCard/platform-ios__requestMode-approval-unavailable__settled-false.dark.png` |
| platform=ios, requestMode=approval-unavailable, settled=false | light | `RequestCard/platform-ios__requestMode-approval-unavailable__settled-false.light.png` |
| platform=ios, requestMode=approval, settled=true | dark | `RequestCard/platform-ios__requestMode-approval__settled-true.dark.png` |
| platform=ios, requestMode=approval, settled=true | light | `RequestCard/platform-ios__requestMode-approval__settled-true.light.png` |

## Shared components

Does not reference shared components.

## Token

`--accent`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-hover`, `--fill-primary`, `--fill-regular`, `--font-mono`, `--font-sans`, `--line-hair`, `--radius-capsule`, `--radius-inner`, `--radius-row`, `--status-done`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{label}}”
  - if `{{approval}}`
    - div role=“status” “{{approvalHead}}”
    - p “Restart Computer service”
    - “Agent”
    - “Claude Code”
    - “From”
    - “MacBook Pro”
    - “Target”
    - “Build Server”
    - if `{{approvalOpen}}`
      - div role=“group” aria-label=“Approval decision”
        - button type=“button” “Decline”
        - button type=“button” “Approve”
    - if `{{approvalUnavailable}}`
      - p “Ask the agent to submit another Request.”
  - if `{{answered}}`
    - div role=“status”
      - svg
      - “Answered on iPhone · just now”
    - p “{{question}}”
    - p
      - “{{answer.key}}”
      - “{{answer.text}}”
  - if `{{open}}`
    - if `{{hasWait}}`
      - if `{{isIos}}`
        - svg
      - “{{waited}}”
      - if `{{isIos}}`
        - a → IOSInbox “{{more}}”
    - p “{{question}}”
    - if `{{isOptions}}`
      - div role=“group” aria-label=“Options”
        - each `{{pills}}` as `o`
          - button aria-label=“{{o.label}}” type=“button”
            - “{{o.text}}”
            - “{{o.key}}”
        - each `{{rows}}` as `o`
          - button aria-label=“{{o.label}}” type=“button”
            - “{{o.pointer}}”
            - “{{o.key}}”
            - “{{o.text}}”
            - if `{{o.hasDescription}}` “{{o.description}}”
    - if `{{isTerminal}}`
      - p “{{terminalHint}}”
    - if `{{deskTerminal}}`
      - button type=“button” “Open in terminal”
    - if `{{isIos}}`
      - a → IOSTerminal “Handle in terminal”

## Copy

### Template

- “Restart Computer service”
- “Agent”
- “Claude Code”
- “From”
- “MacBook Pro”
- “Target”
- “Build Server”
- “Approval decision”
- “Decline”
- “Approve”
- “Ask the agent to submit another Request.”
- “Answered on iPhone · just now”
- “Options”
- “Open in terminal”
- “Handle in terminal”

### Script (default data and state-switched copy)

- “Expired”
- “Unavailable”
- “Approved on iPhone”
- “Approval required”
- “Mark as unverified, advance to done”
- “Android checks stay open as unverified items; the ticket moves to done now.”
- “Wait for Android testing”
- “Keep the ticket in review until observing, take control and input are tested on a device.”
- “Other reply…”
- “Mark as unverified”
- “Wait for Android”
- “Wait for me to finish testing on Android”
- “Pick”
- “Operation approval”
- “Answered”
- “Waiting for reply”
- “The options are in the terminal; check them there, then come back”
- “This one can only be answered in the terminal”
- “Acceptance · Waiting for reply · 4 min”
- “Waiting for reply · 4 min”
- “Mark them as "unverified items" and advance to done?”
