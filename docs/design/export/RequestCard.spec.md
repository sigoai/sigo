<!-- Generated, do not edit by hand: after changing the board or the manifest, run pnpm design:generate -->

# Component · RequestCard request card (RequestCard)

- Source: [RequestCard.dc.html](../RequestCard.dc.html)
- Source hash: `sha256:9e343ec14dc0cf71`
- Page title: Component · Request card
- Group: Shared components
- Preview size: 560 × 300
- Theme: dark / light

## State table

Board attributes (`data-props` in the canvas attribute editor):

| Attribute | Type | Values | Default |
| --- | --- | --- | --- |
| `platform` | enum | desk / ios / android | "desk" |
| `theme` | enum | dark / light | "dark" |
| `requestMode` | enum | options / longOptions / question / terminal / notSent / approval / approval-expired / approval-unavailable | "options" |
| `settled` | boolean | true / false | false |
| `waited` | data | — | — |
| `question` | data | — | — |
| `options` | data | — | — |
| `textScale` | data | — | — |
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
| platform=android, requestMode=approval / approval-expired / approval-unavailable, settled=false | android | partial | 0 |
| platform=android, requestMode=approval, settled=true | android | partial | 0 |
| platform=desk, requestMode=longOptions / notSent, settled=false | desktop | not-started | 0 |
| platform=ios, requestMode=longOptions / notSent / question, settled=false | ios | not-started | 0 |
| platform=android, requestMode=options / terminal, settled=false | android | not-started | 0 |
| platform=android, requestMode=longOptions / question / notSent, settled=false | android | not-started | 0 |
| platform=android, requestMode=options, settled=true | android | not-started | 0 |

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
| platform=android, requestMode=approval, settled=false | dark | `RequestCard/platform-android__requestMode-approval__settled-false.dark.png` |
| platform=android, requestMode=approval, settled=false | light | `RequestCard/platform-android__requestMode-approval__settled-false.light.png` |
| platform=android, requestMode=approval-expired, settled=false | dark | `RequestCard/platform-android__requestMode-approval-expired__settled-false.dark.png` |
| platform=android, requestMode=approval-expired, settled=false | light | `RequestCard/platform-android__requestMode-approval-expired__settled-false.light.png` |
| platform=android, requestMode=approval-unavailable, settled=false | dark | `RequestCard/platform-android__requestMode-approval-unavailable__settled-false.dark.png` |
| platform=android, requestMode=approval-unavailable, settled=false | light | `RequestCard/platform-android__requestMode-approval-unavailable__settled-false.light.png` |
| platform=android, requestMode=approval, settled=true | dark | `RequestCard/platform-android__requestMode-approval__settled-true.dark.png` |
| platform=android, requestMode=approval, settled=true | light | `RequestCard/platform-android__requestMode-approval__settled-true.light.png` |
| platform=desk, requestMode=longOptions, settled=false | dark | `RequestCard/platform-desk__requestMode-longOptions__settled-false.dark.png` |
| platform=desk, requestMode=longOptions, settled=false | light | `RequestCard/platform-desk__requestMode-longOptions__settled-false.light.png` |
| platform=desk, requestMode=notSent, settled=false | dark | `RequestCard/platform-desk__requestMode-notSent__settled-false.dark.png` |
| platform=desk, requestMode=notSent, settled=false | light | `RequestCard/platform-desk__requestMode-notSent__settled-false.light.png` |
| platform=ios, requestMode=longOptions, settled=false | dark | `RequestCard/platform-ios__requestMode-longOptions__settled-false.dark.png` |
| platform=ios, requestMode=longOptions, settled=false | light | `RequestCard/platform-ios__requestMode-longOptions__settled-false.light.png` |
| platform=ios, requestMode=notSent, settled=false | dark | `RequestCard/platform-ios__requestMode-notSent__settled-false.dark.png` |
| platform=ios, requestMode=notSent, settled=false | light | `RequestCard/platform-ios__requestMode-notSent__settled-false.light.png` |
| platform=ios, requestMode=question, settled=false | dark | `RequestCard/platform-ios__requestMode-question__settled-false.dark.png` |
| platform=ios, requestMode=question, settled=false | light | `RequestCard/platform-ios__requestMode-question__settled-false.light.png` |
| platform=android, requestMode=options, settled=false | dark | `RequestCard/platform-android__requestMode-options__settled-false.dark.png` |
| platform=android, requestMode=options, settled=false | light | `RequestCard/platform-android__requestMode-options__settled-false.light.png` |
| platform=android, requestMode=terminal, settled=false | dark | `RequestCard/platform-android__requestMode-terminal__settled-false.dark.png` |
| platform=android, requestMode=terminal, settled=false | light | `RequestCard/platform-android__requestMode-terminal__settled-false.light.png` |
| platform=android, requestMode=longOptions, settled=false | dark | `RequestCard/platform-android__requestMode-longOptions__settled-false.dark.png` |
| platform=android, requestMode=longOptions, settled=false | light | `RequestCard/platform-android__requestMode-longOptions__settled-false.light.png` |
| platform=android, requestMode=question, settled=false | dark | `RequestCard/platform-android__requestMode-question__settled-false.dark.png` |
| platform=android, requestMode=question, settled=false | light | `RequestCard/platform-android__requestMode-question__settled-false.light.png` |
| platform=android, requestMode=notSent, settled=false | dark | `RequestCard/platform-android__requestMode-notSent__settled-false.dark.png` |
| platform=android, requestMode=notSent, settled=false | light | `RequestCard/platform-android__requestMode-notSent__settled-false.light.png` |
| platform=android, requestMode=options, settled=true | dark | `RequestCard/platform-android__requestMode-options__settled-true.dark.png` |
| platform=android, requestMode=options, settled=true | light | `RequestCard/platform-android__requestMode-options__settled-true.light.png` |

## Shared components

Does not reference shared components.

## Token

`--danger`, `--fg`, `--fg-muted`, `--fg-on-primary`, `--fg-subtle`, `--fill-faint`, `--fill-primary`, `--fill-regular`, `--fill-strong`, `--font-sans`, `--line`, `--radius-capsule`, `--radius-inner`, `--radius-row`, `--surface-card`

## Structure

Only semantic elements, control flow (if / each) and component references are kept; pure layout div and span are omitted, and icons only record svg.

- section aria-label=“{{label}}”
  - if `{{approval}}`
    - p “Restart Sigo on Mac mini?”
    - p “Claude Code asks for this in SIGO-13 wrap-up on MacBook Pro.”
    - if `{{approvalOpen}}`
      - div role=“group” aria-label=“Approval”
        - button type=“button” “Approve”
        - button type=“button” “Decline”
    - if `{{approvalNote}}`
      - p role=“status” “{{approvalNote}}”
  - if `{{answered}}`
    - p “{{question}}”
    - p role=“status”
      - “{{answeredOn}}”
      - “{{answer}}”
  - if `{{open}}`
    - if `{{hasWait}}`
      - p “{{waited}}”
    - p “{{question}}”
    - if `{{about}}`
      - p “{{about}}”
    - if `{{problem}}`
      - p role=“status” “{{problem}}”
    - if `{{isOptions}}`
      - div role=“group” aria-label=“Options”
        - each `{{pills}}` as `o`
          - button aria-label=“{{o.label}}” type=“button”
            - “{{o.text}}”
            - “{{o.key}}”
        - each `{{rows}}` as `o`
          - button aria-label=“{{o.label}}” type=“button”
            - if `{{isDesk}}` “{{o.key}}”
            - “{{o.text}}”
            - if `{{o.description}}` “{{o.description}}”
    - if `{{isTerminal}}`
      - button type=“button” “{{terminalLabel}}”
    - if `{{quietTerminal}}`
      - a → IOSTerminal “Open terminal”

## Copy

### Template

- “Restart Sigo on Mac mini?”
- “Claude Code asks for this in SIGO-13 wrap-up on MacBook Pro.”
- “Approval”
- “Approve”
- “Decline”
- “Options”
- “Open terminal”

### Script (default data and state-switched copy)

- “Change the app to match the keymap, as the docs say”
- “Change the keymap to match the app, because people already use it”
- “Mark as unverified”
- “Wait for Android”
- “The Android checks stay open. The ticket moves to done now.”
- “The ticket stays in review until Android is tested on a device.”
- “Other reply…”
- “, key”
- “This request is too old now. Nothing was restarted. The agent can ask again.”
- “Mac mini no longer has this request. Nothing was restarted. The agent can ask again.”
- “Approved on”
- “MacBook Pro”
- “Waiting for reply · 12 min”
- “Waiting for an answer in the terminal”
- “Two shortcuts differ from the keymap. Which one is right?”
- “Mark the Android items as unverified and move on to done?”
- “Reading powermetrics needs sudo.”
- “Not sent. MacBook Pro did not reply.”
- “Open terminal”
- “Answered on”
- “Approval”
- “Answered”
- “Waiting for reply”
